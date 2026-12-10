-- =====================================================================
--  Docka – migração 028: financeiro (fase 4)
--  Aplica-se sobre 001 a 027. Rodar como postgres (superusuário).
--
--  As notas e faturas são emitidas pelo sistema de billing. O Docka guarda uma base de CONSULTA:
--  - billing_documents: notas, faturas e pré-faturas, com sacado, vencimento, pagamento e as
--    referências da carga (documento aduaneiro, BL, booking, navio, draft, OS…)
--  - billing_files: os arquivos de cada lançamento (boleto, demonstrativo, NF em PDF, XML…)
--  - billing_imports: cada carga recebida do billing (envio na tela ou pasta no servidor)
--  O cliente aprova ou contesta pré-faturas; o billing lê essas respostas.
--  - storage_tariffs / storage_simulations: tabela de armazenagem do terminal e as simulações
--    feitas pelos clientes (estimativa; o valor oficial é o da nota).
-- =====================================================================
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.billing_documents') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 028 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.service_requests') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 027.';
    END IF;
END $$;

CREATE TABLE billing_imports (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    source      text NOT NULL CHECK (source IN ('upload', 'folder')),
    file_name   text NOT NULL,
    rows_total  integer NOT NULL DEFAULT 0,
    rows_ok     integer NOT NULL DEFAULT 0,
    files_ok    integer NOT NULL DEFAULT 0,
    errors      jsonb NOT NULL DEFAULT '[]',
    created_by  uuid REFERENCES users(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_billing_imports ON billing_imports (tenant_id, created_at DESC);

CREATE TABLE billing_documents (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenants(id),
    facility_id        uuid REFERENCES facilities(id),
    external_id        text NOT NULL,                       -- id no sistema de billing
    area               text NOT NULL CHECK (area IN ('import', 'export', 'shipping_line', 'other')),
    status             text NOT NULL CHECK (status IN ('pre_invoice', 'issued', 'approved', 'paid', 'cancelled')),
    number             text,                                -- número da NF / fatura
    series             text,
    nfe                text,                                -- número da NFS-e/NF-e (prefeitura/SEFAZ)
    issued_on          date,
    due_on             date,
    paid_on            date,
    amount             numeric(14,2) NOT NULL DEFAULT 0,
    currency           char(3) NOT NULL DEFAULT 'BRL',
    payer_cnpj         text NOT NULL CHECK (payer_cnpj ~ '^[0-9]{11}$|^[0-9]{14}$'),
    payer_name         text,
    payer_company_id   uuid REFERENCES companies(id),
    customs_doc_type   text,
    customs_doc_number text,
    bl                 text,
    booking            text,
    vessel_name        text,
    voyage             text,
    draft              text,
    service_order      text,
    po                 text,
    service            text,
    reference          text,
    container_numbers  text[] NOT NULL DEFAULT '{}',
    import_id          uuid REFERENCES billing_imports(id) ON DELETE SET NULL,
    approval_status    text CHECK (approval_status IN ('approved', 'contested')),
    approval_notes     text,
    approved_by        uuid REFERENCES users(id),
    approved_at        timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, external_id)
);
CREATE INDEX ix_billing_docs_payer ON billing_documents (tenant_id, payer_cnpj, issued_on DESC);
CREATE INDEX ix_billing_docs_root ON billing_documents (tenant_id, left(payer_cnpj, 8));
CREATE INDEX ix_billing_docs_doc ON billing_documents (tenant_id, customs_doc_number) WHERE customs_doc_number IS NOT NULL;
CREATE INDEX ix_billing_docs_containers ON billing_documents USING gin (container_numbers);

CREATE TABLE billing_files (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    document_id  uuid NOT NULL REFERENCES billing_documents(id) ON DELETE CASCADE,
    kind         text NOT NULL CHECK (kind ~ '^[a-z_]{2,40}$'),
    file_key     text NOT NULL,
    file_name    text NOT NULL,
    content_type text NOT NULL,
    size_bytes   integer NOT NULL,
    sha256       text NOT NULL,
    import_id    uuid REFERENCES billing_imports(id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (document_id, kind, sha256)
);
CREATE INDEX ix_billing_files ON billing_files (document_id);

CREATE TABLE storage_tariffs (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    facility_id uuid NOT NULL REFERENCES facilities(id),
    regime      text NOT NULL CHECK (regime IN ('import', 'export')),
    name        text NOT NULL,
    valid_from  date NOT NULL,
    valid_to    date,
    currency    char(3) NOT NULL DEFAULT 'BRL',
    -- [{days, percentCif, min20, min40}]: cada período; depois do último, ele se repete
    periods     jsonb NOT NULL,
    -- [{label, per: 'container'|'document', amount}]: serviços cobrados uma vez
    extras      jsonb NOT NULL DEFAULT '[]',
    notes       text,
    active      boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX ix_storage_tariffs ON storage_tariffs (tenant_id, facility_id, regime, valid_from DESC);

CREATE TABLE storage_simulations (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    facility_id uuid NOT NULL REFERENCES facilities(id),
    tariff_id   uuid REFERENCES storage_tariffs(id) ON DELETE SET NULL,
    company_id  uuid REFERENCES companies(id),               -- empresa de quem simulou (null = equipe)
    created_by  uuid REFERENCES users(id),
    input       jsonb NOT NULL,
    result      jsonb NOT NULL,
    total       numeric(14,2) NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_storage_simulations ON storage_simulations (tenant_id, company_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['billing_imports','billing_documents','billing_files','storage_tariffs','storage_simulations'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
GRANT DELETE ON billing_files TO app_runtime;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON billing_documents FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON storage_tariffs FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON storage_tariffs FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('finance.portal', 'portal', 'Consultar notas, boletos e documentos financeiros e simular armazenagem',
  '{"pt-BR":"Consultar notas, boletos e documentos financeiros e simular armazenagem","es":"Consultar notas, boletos y documentos financieros y simular almacenaje","en":"View invoices, payment slips and billing documents and simulate storage"}'),
 ('finance.manage', 'administracao', 'Manter a base financeira (cargas do billing, anexos) e a tabela de armazenagem',
  '{"pt-BR":"Manter a base financeira (cargas do billing, anexos) e a tabela de armazenagem","es":"Mantener la base financiera (cargas del billing, adjuntos) y la tabla de almacenaje","en":"Maintain the billing base (billing loads, files) and the storage tariff"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('cargo_owner_user', 'finance.portal'), ('customs_broker_user', 'finance.portal'), ('shipping_line_user', 'finance.portal'),
    ('logistics_operator_user', 'finance.portal'), ('bonded_terminal_user', 'finance.portal'),
    ('admin', 'finance.manage'), ('supervisor', 'finance.manage')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL;

COMMIT;
