-- =====================================================================
--  Docka – migração 026: SAV completo (fase 2)
--  Aplica-se sobre 001 a 025. Rodar como postgres (superusuário).
--
--  - 3 tipos de operação novos (contêiner cheio – entrega, pesagem/scanner, vazio sem booking)
--    para caberem as 26 operações do SAV; o agendamento guarda qual delas é (sav_operation)
--  - booking de carga solta (finalidade, categoria master/filhote, previsão de estufagem, FND…)
--  - registro eletrônico da transportadora (veículo, motorista, CTRC, NF de transporte, lacres)
--    com a liberação documental OK/NOK feita pelo terminal
--  - solicitações de averbação (DI/DA/DSI/DUIMP, cabotagem, PCI) com fila no terminal
-- =====================================================================
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.electronic_registrations') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 026 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.customs_documents') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 025.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Tipos de operação novos (em todos os clientes do Docka)
-- ---------------------------------------------------------------------
-- (os clientes novos recebem pela carga padrão; os que já existem, logo abaixo)
CREATE FUNCTION seed_sav_operation_types(p_tenant uuid) RETURNS void LANGUAGE sql AS $f$
INSERT INTO operation_types (tenant_id, code, name, direction, cargo_kind, requires_release, avg_service_min, name_i18n)
SELECT p_tenant, x.code, x.name, x.direction, 'container', x.rel, x.svc, x.i18n::jsonb
  FROM (VALUES
    ('IMP_FULL_IN', 'Contêiner cheio – entrega (DTA, retorno)', 'in', false, 25,
     '{"pt-BR":"Contêiner cheio – entrega (DTA, retorno)","es":"Contenedor lleno – entrega (DTA, retorno)","en":"Full container – delivery (DTA, return)"}'),
    ('SCAN_WEIGH', 'Pesagem e scanner', 'in_out', false, 20,
     '{"pt-BR":"Pesagem e scanner","es":"Pesaje y escáner","en":"Weighing and scanner"}'),
    ('EMPTY_RELEASE', 'Vazio – retirada sem booking', 'out', false, 20,
     '{"pt-BR":"Vazio – retirada sem booking","es":"Vacío – retiro sin booking","en":"Empty – pick-up without booking"}')
  ) x(code, name, direction, rel, svc, i18n)
 WHERE NOT EXISTS (SELECT 1 FROM operation_types o WHERE o.tenant_id = p_tenant AND o.code = x.code);
$f$;
ALTER FUNCTION seed_tenant_defaults(uuid) RENAME TO seed_tenant_defaults_pre026;
CREATE FUNCTION seed_tenant_defaults(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM seed_tenant_defaults_pre026(p_tenant);
    PERFORM seed_sav_operation_types(p_tenant);
END $f$;
SELECT seed_sav_operation_types(id) FROM tenants;

ALTER TABLE appointments ADD COLUMN sav_operation text CHECK (sav_operation ~ '^[DP][0-9]{2}$');
ALTER TABLE appointment_items DROP CONSTRAINT appointment_items_customs_doc_type_check;
ALTER TABLE appointment_items ADD CONSTRAINT appointment_items_customs_doc_type_check CHECK (customs_doc_type IN
    ('DI','DUIMP','DUE','DTA','DTC','NF','DSI','DA','PCI','CTAC','GRCI','GRVI','MINUTA','GMCI','DT','none'));

-- ---------------------------------------------------------------------
-- 2. Booking de carga solta (no mesmo cadastro de bookings)
-- ---------------------------------------------------------------------
ALTER TABLE bookings DROP CONSTRAINT bookings_source_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_source_check CHECK (source IN ('edi','api','manual','portal'));
ALTER TABLE bookings
    ADD COLUMN purpose text CHECK (purpose IN ('direct_container','via_warehouse','break_bulk','rail','direct_rolltrailer','at_exporter')),
    ADD COLUMN category text NOT NULL DEFAULT 'normal' CHECK (category IN ('normal','master','child')),
    ADD COLUMN master_booking_number text,
    ADD COLUMN reference text,
    ADD COLUMN stuffing_planned_at timestamptz,
    ADD COLUMN pod_unlocode varchar(5),
    ADD COLUMN fnd_unlocode varchar(5),
    ADD COLUMN billing_cnpj varchar(14),
    ADD COLUMN billing_name text,
    ADD COLUMN created_by_company_id uuid REFERENCES companies(id),
    ADD COLUMN created_by uuid REFERENCES users(id);
ALTER TABLE booking_lines ADD COLUMN un_number varchar(4) CHECK (un_number ~ '^[0-9]{4}$');

ALTER TABLE fiscal_invoices
    ADD COLUMN reference text,
    ADD COLUMN acknowledged_at timestamptz,
    ADD COLUMN created_by_company_id uuid REFERENCES companies(id);

-- ---------------------------------------------------------------------
-- 3. Registro eletrônico da transportadora
-- ---------------------------------------------------------------------
CREATE TABLE electronic_registrations (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES tenants(id),
    facility_id          uuid NOT NULL REFERENCES facilities(id),
    number               text NOT NULL,
    kind                 text NOT NULL CHECK (kind IN ('import_container','cabotage','dta','ddc','breakbulk_import')),
    status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','released','scheduled','in_gate','done','cancelled')),
    carrier_company_id   uuid NOT NULL REFERENCES companies(id),
    customs_document_id  uuid REFERENCES customs_documents(id),
    doc_type             text NOT NULL,
    doc_number           text NOT NULL,
    vehicle_id           uuid REFERENCES vehicles(id),
    trailer_id           uuid REFERENCES trailers(id),
    truck_config         text NOT NULL DEFAULT 'bug1' CHECK (truck_config IN ('truck','bug1','bug2')),
    driver_id            uuid REFERENCES drivers(id),
    ctrc_number          text,
    ctrc_date            date,
    ctrc_series          text,
    ctrc_type            text,
    transport_nf         jsonb,
    containers           jsonb NOT NULL DEFAULT '[]',             -- [{number, seals: [{code, type}]}]
    container_numbers    text[] NOT NULL DEFAULT '{}',
    lot_ids              uuid[] NOT NULL DEFAULT '{}',
    express_loading      boolean NOT NULL DEFAULT false,
    notes                text CHECK (length(notes) <= 200),
    extra                jsonb NOT NULL DEFAULT '{}',
    flags                jsonb NOT NULL DEFAULT '{}',               -- {nf: "ok"|"nok", bl: …}
    flag_notes           text,
    released_at          timestamptz,
    released_by          uuid REFERENCES users(id),
    appointment_id       uuid REFERENCES appointments(id),
    created_by           uuid REFERENCES users(id),
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, number),
    CHECK (cardinality(container_numbers) <= 2)
);
CREATE INDEX electronic_registrations_carrier ON electronic_registrations (carrier_company_id, status);
CREATE INDEX electronic_registrations_containers ON electronic_registrations USING gin (container_numbers);
CREATE INDEX electronic_registrations_doc ON electronic_registrations (tenant_id, doc_type, doc_number);
ALTER TABLE appointment_items ADD COLUMN registration_id uuid REFERENCES electronic_registrations(id);

-- ---------------------------------------------------------------------
-- 4. Solicitações de averbação
-- ---------------------------------------------------------------------
CREATE TABLE averbacao_requests (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid NOT NULL REFERENCES tenants(id),
    facility_id           uuid NOT NULL REFERENCES facilities(id),
    number                text NOT NULL,
    kind                  text NOT NULL CHECK (kind IN ('declaration','cabotage','pci')),
    status                text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','divergent','approved','denied','cancelled')),
    requester_company_id  uuid NOT NULL REFERENCES companies(id),
    requester_user_id     uuid REFERENCES users(id),
    presence_ref          text,
    vessel_visit_id       uuid REFERENCES vessel_visits(id),
    importer_cnpj         varchar(14) NOT NULL,
    importer_name         text NOT NULL,
    doc_type              text NOT NULL,
    doc_number            text NOT NULL,
    trading               boolean NOT NULL DEFAULT false,
    agent_cnpj            varchar(14),
    reference             text,
    cleared_on            date,
    icms_linked           boolean NOT NULL DEFAULT false,
    mode                  text NOT NULL DEFAULT 'road' CHECK (mode IN ('road','rail')),
    carrier_cnpj          varchar(14),
    ce_numbers            text[] NOT NULL DEFAULT '{}',
    containers            text[] NOT NULL DEFAULT '{}',
    notes                 text,
    decision_notes        text,
    decided_at            timestamptz,
    decided_by            uuid REFERENCES users(id),
    transport_released    boolean NOT NULL DEFAULT false,
    customs_document_id   uuid REFERENCES customs_documents(id),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, number)
);
CREATE INDEX averbacao_requests_status ON averbacao_requests (tenant_id, status);
CREATE INDEX averbacao_requests_requester ON averbacao_requests (requester_company_id);
-- uma solicitação viva por documento
CREATE UNIQUE INDEX averbacao_requests_alive ON averbacao_requests (tenant_id, doc_type, doc_number) WHERE status IN ('requested','divergent','approved');

-- números legíveis: RE-000123 e AV-000123, por cliente do Docka
CREATE TABLE sav_counters (tenant_id uuid NOT NULL REFERENCES tenants(id), kind text NOT NULL, last bigint NOT NULL DEFAULT 0, PRIMARY KEY (tenant_id, kind));
CREATE FUNCTION next_sav_number(p_kind text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint; t uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
    INSERT INTO sav_counters (tenant_id, kind, last) VALUES (t, p_kind, 1)
    ON CONFLICT (tenant_id, kind) DO UPDATE SET last = sav_counters.last + 1 RETURNING last INTO n;
    RETURN p_kind || '-' || lpad(n::text, 6, '0');
END $$;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['electronic_registrations','averbacao_requests','sav_counters'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['electronic_registrations','averbacao_requests'] LOOP
        EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at()', t);
        EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
    END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION next_sav_number(text) TO app_runtime;

-- dígito verificador ISO 6346 (o mesmo do formulário de agendamento)
CREATE FUNCTION container_number_ok(c text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s int := 0; v int; ch text; n int := 10; vals int[] := '{}';
BEGIN
    IF c !~ '^[A-Z]{4}[0-9]{7}$' THEN RETURN false; END IF;
    FOR i IN 0..25 LOOP
        IF n % 11 = 0 THEN n := n + 1; END IF;
        vals := vals || n; n := n + 1;
    END LOOP;
    FOR i IN 0..9 LOOP
        ch := substr(c, i + 1, 1);
        v := CASE WHEN i < 4 THEN vals[ascii(ch) - 64] ELSE ch::int END;
        s := s + v * (2 ^ i)::int;
    END LOOP;
    RETURN (s % 11) % 10 = substr(c, 11, 1)::int;
END $$;

-- ---------------------------------------------------------------------
-- 5. Permissões
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('sav.registration', 'portal', 'Registro eletrônico de veículo, motorista e documentos antes de agendar',
  '{"pt-BR":"Registro eletrônico de veículo, motorista e documentos antes de agendar","es":"Registro electrónico de vehículo, conductor y documentos antes de agendar","en":"Electronic registration of vehicle, driver and documents before booking"}'),
 ('sav.nf', 'portal', 'Cadastrar notas fiscais de exportação e de cabotagem',
  '{"pt-BR":"Cadastrar notas fiscais de exportação e de cabotagem","es":"Registrar notas fiscales de exportación y de cabotaje","en":"Register export and cabotage invoices"}'),
 ('sav.booking', 'portal', 'Cadastrar booking de carga solta',
  '{"pt-BR":"Cadastrar booking de carga solta","es":"Registrar booking de carga suelta","en":"Register breakbulk bookings"}'),
 ('sav.averbacao', 'portal', 'Solicitar averbação (DI/DA/DSI/DUIMP, cabotagem, PCI)',
  '{"pt-BR":"Solicitar averbação (DI/DA/DSI/DUIMP, cabotagem, PCI)","es":"Solicitar averbación (DI/DA/DSI/DUIMP, cabotaje, PCI)","en":"Request endorsement (DI/DA/DSI/DUIMP, cabotage, PCI)"}'),
 ('sav.release', 'gate', 'Liberação documental: conferir registros eletrônicos e decidir averbações',
  '{"pt-BR":"Liberação documental: conferir registros eletrônicos e decidir averbações","es":"Liberación documental: verificar registros electrónicos y decidir averbaciones","en":"Document release: check electronic registrations and decide endorsements"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('carrier_admin', 'sav.registration'), ('carrier_user', 'sav.registration'),
    ('carrier_admin', 'sav.nf'), ('carrier_user', 'sav.nf'), ('carrier_admin', 'sav.booking'), ('carrier_user', 'sav.booking'),
    ('carrier_admin', 'sav.averbacao'), ('carrier_user', 'sav.averbacao'),
    ('cargo_owner_user', 'sav.nf'), ('cargo_owner_user', 'sav.booking'),
    ('customs_broker_user', 'sav.nf'), ('customs_broker_user', 'sav.booking'), ('customs_broker_user', 'sav.averbacao'),
    ('logistics_operator_user', 'sav.booking'), ('logistics_operator_user', 'sav.nf'),
    ('admin', 'sav.release'), ('supervisor', 'sav.release'), ('admin', 'sav.nf'), ('supervisor', 'sav.nf'),
    ('admin', 'sav.booking'), ('supervisor', 'sav.booking'), ('gate_operator', 'sav.release')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL;

COMMIT;
