-- =====================================================================
--  Docka – migração 025: perfis externos (fase 0)
--  Aplica-se sobre 001 a 024. Rodar como postgres (superusuário).
--
--  Quem acessa de fora, além da transportadora:
--    cargo_owner        importador / exportador (dono da carga)
--    customs_broker     despachante aduaneiro
--    shipping_line      armador
--    freight_forwarder  agente de carga / NVOCC
--    logistics_operator operador logístico            (novo)
--    bonded_terminal    TRA – terminal retroalfandegado (novo)
--    authority          Receita Federal / órgão público (novo)
--
--  company_links       vínculos com validade entre empresas (o cliente autoriza o despachante;
--                      o armador define a transportadora de vazios; o TRA define transportadoras)
--  customs_documents   documentos aduaneiros e de transporte (BL, CE, DI, DUIMP, DTA, PCI, DU-E…),
--                      ligados a contêineres e lotes, com as etapas (presença de carga, registro,
--                      averbação, desembaraço, entrega) confirmadas pelo terminal
--  fiscal_invoices     notas fiscais (exportação, cabotagem, transporte) com itens por NCM
-- =====================================================================
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.customs_documents') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 025 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.ncm_codes') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 024.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Tipos de empresa e de usuário
-- ---------------------------------------------------------------------
ALTER TABLE companies DROP CONSTRAINT companies_company_type_check;
ALTER TABLE companies ADD CONSTRAINT companies_company_type_check CHECK (company_type IN
    ('trucking','customs_broker','shipping_line','cargo_owner','freight_forwarder','rail_operator',
     'logistics_operator','bonded_terminal','authority'));

ALTER TABLE users DROP CONSTRAINT users_user_type_check;
ALTER TABLE users ADD CONSTRAINT users_user_type_check CHECK (user_type IN ('staff','carrier','driver','customer','authority','api'));

-- Regime de movimentação do contêiner (HH: descarga e entrega diretas … PP: pátio-pátio)
ALTER TABLE yard_inventory ADD COLUMN handling_regime text CHECK (handling_regime IN ('HH','HP','PP','PH'));

-- ---------------------------------------------------------------------
-- 2. Vínculos entre empresas
-- ---------------------------------------------------------------------
CREATE TABLE company_links (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants(id),
    kind                text NOT NULL CHECK (kind IN ('customs_broker','empty_carrier','tra_carrier')),
    grantor_company_id  uuid NOT NULL REFERENCES companies(id),   -- quem autoriza (cliente, armador, TRA)
    grantee_company_id  uuid NOT NULL REFERENCES companies(id),   -- quem recebe (despachante, transportadora)
    valid_from          date NOT NULL DEFAULT current_date,
    valid_until         date,                                     -- vazio = sem prazo
    notes               text,
    created_by          uuid REFERENCES users(id),
    created_at          timestamptz NOT NULL DEFAULT now(),
    revoked_at          timestamptz,
    revoked_by          uuid REFERENCES users(id),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CHECK (grantor_company_id <> grantee_company_id),
    CHECK (valid_until IS NULL OR valid_until >= valid_from)
);
-- um vínculo vivo por par e tipo
CREATE UNIQUE INDEX company_links_alive ON company_links (tenant_id, kind, grantor_company_id, grantee_company_id) WHERE revoked_at IS NULL;
CREATE INDEX company_links_grantee ON company_links (grantee_company_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------
-- 3. Documentos aduaneiros e de transporte
-- ---------------------------------------------------------------------
CREATE TABLE customs_documents (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL REFERENCES tenants(id),
    facility_id           uuid NOT NULL REFERENCES facilities(id),
    doc_type              text NOT NULL CHECK (doc_type IN ('BL','HBL','CE','DI','DUIMP','DSI','DA','DTA','PCI','DUE','CTAC')),
    number                text NOT NULL CHECK (number ~ '^[A-Za-z0-9./-]{3,40}$'),
    direction             text NOT NULL CHECK (direction IN ('import','export','transit','cabotage')),
    parent_id             uuid REFERENCES customs_documents(id),  -- HBL → BL master; DI → BL; CE filhote → CE master
    consignee_company_id  uuid REFERENCES companies(id),          -- importador / exportador
    consignee_cnpj        varchar(14),                            -- quando o dono ainda não é cadastrado
    consignee_name        text,
    broker_company_id     uuid REFERENCES companies(id),          -- despachante que consta no documento
    shipping_line_id      uuid REFERENCES companies(id),
    vessel_visit_id       uuid REFERENCES vessel_visits(id),
    regime                text CHECK (regime IN ('FCL','LCL')),
    channel               text CHECK (channel IN ('green','yellow','red','grey')),   -- parametrização
    cif_value_usd         numeric(14,2) CHECK (cif_value_usd >= 0),
    presence_ref          text,                                   -- NIC / presença de carga
    issued_at             date,
    presence_at           timestamptz,                            -- presença de carga
    registered_at         timestamptz,                            -- registro da declaração
    averbacao_at          timestamptz,
    cleared_at            timestamptz,                            -- desembaraço
    delivered_at          timestamptz,                            -- entrega / saída do recinto
    cancelled_at          timestamptz,
    notes                 text,
    created_by            uuid REFERENCES users(id),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, doc_type, number)
);
CREATE INDEX customs_documents_consignee ON customs_documents (consignee_company_id);
CREATE INDEX customs_documents_broker ON customs_documents (broker_company_id);
CREATE INDEX customs_documents_visit ON customs_documents (vessel_visit_id);

-- contêineres e lotes do documento (um contêiner pode estar em BL, CE e DI ao mesmo tempo)
CREATE TABLE customs_document_units (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES tenants(id),
    document_id       uuid NOT NULL REFERENCES customs_documents(id) ON DELETE CASCADE,
    container_number  varchar(11) CHECK (container_number ~ '^[A-Z]{4}[0-9]{7}$'),
    cargo_lot_id      uuid REFERENCES cargo_lots(id),
    packages          integer CHECK (packages > 0),
    gross_weight_kg   numeric(12,2) CHECK (gross_weight_kg > 0),
    created_at        timestamptz NOT NULL DEFAULT now(),
    CHECK ((container_number IS NOT NULL) <> (cargo_lot_id IS NOT NULL))
);
CREATE UNIQUE INDEX customs_document_units_ctr ON customs_document_units (document_id, container_number) WHERE container_number IS NOT NULL;
CREATE UNIQUE INDEX customs_document_units_lot ON customs_document_units (document_id, cargo_lot_id) WHERE cargo_lot_id IS NOT NULL;
CREATE INDEX customs_document_units_container ON customs_document_units (tenant_id, container_number);

-- histórico das etapas (quem confirmou, quando, com que observação)
CREATE TABLE customs_document_events (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    document_id  uuid NOT NULL REFERENCES customs_documents(id) ON DELETE CASCADE,
    event        text NOT NULL CHECK (event IN ('created','presence','registered','averbacao','cleared','delivered','cancelled','reopened','channel')),
    at           timestamptz NOT NULL,
    notes        text,
    user_id      uuid REFERENCES users(id),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customs_document_events_doc ON customs_document_events (document_id, at);

-- ---------------------------------------------------------------------
-- 4. Notas fiscais com itens por NCM
-- ---------------------------------------------------------------------
-- chave de acesso da NF-e: 44 dígitos, o último é o dígito verificador (módulo 11, pesos 2 a 9)
CREATE FUNCTION nfe_key_valid(k text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT k ~ '^[0-9]{44}$' AND (
        SELECT CASE WHEN 11 - (s % 11) >= 10 THEN 0 ELSE 11 - (s % 11) END
          FROM (SELECT sum(substr(k, 44 - i, 1)::int * (2 + ((i - 1) % 8))) AS s FROM generate_series(1, 43) i) x
    ) = substr(k, 44, 1)::int
$$;

CREATE TABLE fiscal_invoices (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenants(id),
    facility_id        uuid NOT NULL REFERENCES facilities(id),
    purpose            text NOT NULL CHECK (purpose IN ('export_container','export_breakbulk','cabotage','transport')),
    access_key         char(44) CHECK (access_key IS NULL OR nfe_key_valid(access_key)),
    number             integer NOT NULL CHECK (number > 0),
    series             smallint NOT NULL DEFAULT 1 CHECK (series >= 0),
    issued_on          date NOT NULL,
    cfop               char(4) CHECK (cfop ~ '^[1-7][0-9]{3}$'),
    issuer_cnpj        varchar(14) NOT NULL,                   -- CNPJ ou CPF de quem emitiu
    issuer_name        text NOT NULL,
    company_id         uuid REFERENCES companies(id),          -- dono no Docka (exportador)
    booking_number     text,
    container_number   varchar(11),
    vessel_visit_id    uuid REFERENCES vessel_visits(id),
    ipi_value          numeric(14,2) NOT NULL DEFAULT 0 CHECK (ipi_value >= 0),
    icms_value         numeric(14,2) NOT NULL DEFAULT 0 CHECK (icms_value >= 0),
    total_value        numeric(14,2) NOT NULL CHECK (total_value >= 0),
    billing_code       text,
    simplified_transit boolean NOT NULL DEFAULT false,
    re_export          boolean NOT NULL DEFAULT false,
    cleared            boolean,                                 -- carga já desembaraçada (carga solta)
    status             text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','received','cancelled')),
    created_by         uuid REFERENCES users(id),
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX fiscal_invoices_key ON fiscal_invoices (tenant_id, access_key) WHERE access_key IS NOT NULL AND status <> 'cancelled';
CREATE INDEX fiscal_invoices_booking ON fiscal_invoices (tenant_id, booking_number);

CREATE TABLE fiscal_invoice_items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL REFERENCES tenants(id),
    invoice_id       uuid NOT NULL REFERENCES fiscal_invoices(id) ON DELETE CASCADE,
    line             smallint NOT NULL CHECK (line > 0),
    ncm              varchar(8) NOT NULL CHECK (ncm ~ '^[0-9]{8}$'),
    product_id       uuid REFERENCES products(id),
    description      text NOT NULL,
    quantity         numeric(14,3) NOT NULL CHECK (quantity > 0),
    packaging        text,
    marks            text,
    stackable        smallint CHECK (stackable BETWEEN 0 AND 20),  -- remonte
    fumigation_stamp boolean NOT NULL DEFAULT false,
    fragile          boolean NOT NULL DEFAULT false,
    gross_weight_kg  numeric(12,3) CHECK (gross_weight_kg > 0),
    net_weight_kg    numeric(12,3) CHECK (net_weight_kg > 0),
    length_m         numeric(6,2), width_m numeric(6,2), height_m numeric(6,2),
    volume_m3        numeric(10,3),
    UNIQUE (invoice_id, line),
    CHECK (net_weight_kg IS NULL OR gross_weight_kg IS NULL OR net_weight_kg <= gross_weight_kg)
);

-- ---------------------------------------------------------------------
-- 5. Segurança por cliente (RLS), gatilhos e permissões de banco
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['company_links','customs_documents','customs_document_units','customs_document_events','fiscal_invoices','fiscal_invoice_items'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['company_links','customs_documents','fiscal_invoices'] LOOP
        EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at()', t);
        EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
    END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 6. Permissões e perfis
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('partner.portal', 'portal', 'Consultas do portal externo (importador, exportador, despachante, armador, Receita…)',
  '{"pt-BR":"Consultas do portal externo (importador, exportador, despachante, armador, Receita…)","es":"Consultas del portal externo (importador, exportador, despachante, naviera, Aduana…)","en":"External portal queries (importer, exporter, broker, shipping line, Customs…)"}'),
 ('partner.links', 'portal', 'Autorizar e revogar despachantes e transportadoras da própria empresa',
  '{"pt-BR":"Autorizar e revogar despachantes e transportadoras da própria empresa","es":"Autorizar y revocar despachantes y transportistas de la propia empresa","en":"Authorize and revoke brokers and carriers for their own company"}'),
 ('customs.docs', 'cadastros', 'Cadastrar documentos aduaneiros e confirmar as etapas (presença, registro, averbação, desembaraço, entrega)',
  '{"pt-BR":"Cadastrar documentos aduaneiros e confirmar as etapas (presença, registro, averbação, desembaraço, entrega)","es":"Registrar documentos aduaneros y confirmar las etapas (presencia, registro, averbación, despacho, entrega)","en":"Register customs documents and confirm milestones (presence, registration, endorsement, clearance, delivery)"}'),
 ('partner.manage', 'cadastros', 'Gerenciar vínculos entre empresas (despachantes, transportadoras de vazios, TRAs)',
  '{"pt-BR":"Gerenciar vínculos entre empresas (despachantes, transportadoras de vazios, TRAs)","es":"Gestionar vínculos entre empresas (despachantes, transportistas de vacíos, TRAs)","en":"Manage links between companies (brokers, empty carriers, bonded terminals)"}');

INSERT INTO roles (tenant_id, code, name, description, is_system, home_screen, name_i18n, description_i18n) VALUES
 (NULL, 'cargo_owner_user', 'Importador / exportador', 'Consultas da própria carga e autorização de despachantes', true, 'Consultas',
  '{"pt-BR":"Importador / exportador","es":"Importador / exportador","en":"Importer / exporter"}',
  '{"pt-BR":"Consultas da própria carga e autorização de despachantes","es":"Consultas de la propia carga y autorización de despachantes","en":"Own cargo queries and broker authorization"}'),
 (NULL, 'customs_broker_user', 'Despachante', 'Consultas da carga dos clientes que o autorizaram', true, 'Consultas',
  '{"pt-BR":"Despachante","es":"Despachante de aduana","en":"Customs broker"}',
  '{"pt-BR":"Consultas da carga dos clientes que o autorizaram","es":"Consultas de la carga de los clientes que lo autorizaron","en":"Queries on cargo of clients who authorized them"}'),
 (NULL, 'shipping_line_user', 'Armador', 'Consultas dos contêineres e navios do armador', true, 'Consultas',
  '{"pt-BR":"Armador","es":"Naviera","en":"Shipping line"}',
  '{"pt-BR":"Consultas dos contêineres e navios do armador","es":"Consultas de los contenedores y buques de la naviera","en":"Queries on the line''s containers and vessels"}'),
 (NULL, 'logistics_operator_user', 'Operador logístico', 'Consultas de navios e da carga em que atua', true, 'Consultas',
  '{"pt-BR":"Operador logístico","es":"Operador logístico","en":"Logistics operator"}',
  '{"pt-BR":"Consultas de navios e da carga em que atua","es":"Consultas de buques y de la carga en que actúa","en":"Queries on vessels and the cargo they handle"}'),
 (NULL, 'bonded_terminal_user', 'TRA – terminal retroalfandegado', 'Consultas do TRA', true, 'Consultas',
  '{"pt-BR":"TRA – terminal retroalfandegado","es":"TRA – terminal retroaduanero","en":"Bonded terminal (TRA)"}',
  '{"pt-BR":"Consultas do TRA","es":"Consultas del TRA","en":"Bonded terminal queries"}'),
 (NULL, 'customs_authority', 'Receita Federal', 'Consulta de toda a carga, agendamentos e ocupação do recinto', true, 'Consultas',
  '{"pt-BR":"Receita Federal","es":"Aduana (Receita Federal)","en":"Customs (Receita Federal)"}',
  '{"pt-BR":"Consulta de toda a carga, agendamentos e ocupação do recinto","es":"Consulta de toda la carga, citas y ocupación del recinto","en":"Queries on all cargo, appointments and terminal occupancy"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r CROSS JOIN (VALUES ('partner.portal')) p(code)
 WHERE r.tenant_id IS NULL AND r.code IN ('cargo_owner_user','customs_broker_user','shipping_line_user','logistics_operator_user','bonded_terminal_user','customs_authority','admin','supervisor');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'partner.links' FROM roles r WHERE r.tenant_id IS NULL AND r.code IN ('cargo_owner_user','shipping_line_user','bonded_terminal_user');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r CROSS JOIN (VALUES ('customs.docs'), ('partner.manage')) p(code)
 WHERE r.tenant_id IS NULL AND r.code IN ('admin','supervisor');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'customs.docs' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'warehouse_operator';

COMMIT;
