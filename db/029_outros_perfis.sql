-- =====================================================================
--  Docka – migração 029: outros perfis (fase 5) — armador, operador logístico e TRA
--  Aplica-se sobre 001 a 028. Rodar como postgres (superusuário).
--
--  - vessel_visit_joints: o armador registra a viagem dele num navio de outra linha (viagem joint)
--  - cargo_holds.released_by: o armador libera os bloqueios de frete dos contêineres dele
--  - trains: viagens ferroviárias cadastradas pelo operador logístico (ficam "planejadas" na Ferrovia)
--  - rail_bookings: contêineres e vagões que o operador logístico agenda numa viagem ferroviária
--  - company_inspectors: conferentes de cada TRA (CPF, RF, documento, validade)
--  - customs_documents.bonded_terminal_company_id: TRA de destino (DTA) — consulta "CE Mercante TRA"
-- =====================================================================
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.company_inspectors') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 029 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.billing_documents') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 028.';
    END IF;
END $$;

CREATE TABLE vessel_visit_joints (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    vessel_visit_id uuid NOT NULL REFERENCES vessel_visits(id) ON DELETE CASCADE,
    line_company_id uuid NOT NULL REFERENCES companies(id),
    joint_voyage    text NOT NULL CHECK (joint_voyage ~ '^[A-Za-z0-9./-]{1,20}$'),
    created_by      uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (vessel_visit_id, line_company_id)
);

ALTER TABLE cargo_holds ADD COLUMN released_by uuid REFERENCES users(id);
ALTER TABLE cargo_holds ADD COLUMN release_notes text;

ALTER TABLE trains ADD COLUMN requested_by_company_id uuid REFERENCES companies(id);
ALTER TABLE trains ADD COLUMN planned_full integer CHECK (planned_full >= 0);
ALTER TABLE trains ADD COLUMN planned_empty integer CHECK (planned_empty >= 0);
ALTER TABLE trains ADD COLUMN planned_wagons integer CHECK (planned_wagons >= 0);
CREATE INDEX ix_trains_requested_by ON trains (requested_by_company_id) WHERE requested_by_company_id IS NOT NULL;

CREATE TABLE rail_bookings (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    train_id        uuid NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
    company_id      uuid NOT NULL REFERENCES companies(id),       -- operador logístico
    container_number text NOT NULL CHECK (container_number ~ '^[A-Z]{4}[0-9]{7}$'),
    booking_number  text,
    iso_type        text CHECK (iso_type ~ '^[0-9A-Z]{4}$'),
    tare_kg         integer CHECK (tare_kg BETWEEN 1000 AND 10000),
    is_full         boolean NOT NULL DEFAULT true,
    wagon_number    text CHECK (wagon_number ~ '^[A-Za-z0-9 -]{1,20}$'),
    service_order   text,
    billing_cnpj    text CHECK (billing_cnpj ~ '^[0-9]{11}$|^[0-9]{14}$'),
    notes           text,
    created_by      uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    cancelled_at    timestamptz
);
CREATE UNIQUE INDEX ux_rail_bookings_live ON rail_bookings (train_id, container_number) WHERE cancelled_at IS NULL;
CREATE INDEX ix_rail_bookings_company ON rail_bookings (company_id, created_at DESC);

CREATE TABLE company_inspectors (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants(id),
    company_id    uuid NOT NULL REFERENCES companies(id),
    cpf           text NOT NULL CHECK (cpf ~ '^[0-9]{11}$'),
    name          text NOT NULL,
    rf            text,                                  -- registro funcional
    id_issuer     text,                                  -- órgão emissor do documento
    id_issued_on  date,
    valid_until   date NOT NULL,
    created_by    uuid REFERENCES users(id),
    created_at    timestamptz NOT NULL DEFAULT now(),
    removed_at    timestamptz,
    removed_by    uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX ux_company_inspectors_live ON company_inspectors (company_id, cpf) WHERE removed_at IS NULL;

ALTER TABLE customs_documents ADD COLUMN bonded_terminal_company_id uuid REFERENCES companies(id);
CREATE INDEX ix_customs_documents_tra ON customs_documents (bonded_terminal_company_id) WHERE bonded_terminal_company_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['vessel_visit_joints','rail_bookings','company_inspectors'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
        EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
    END LOOP;
END $$;
GRANT DELETE ON vessel_visit_joints TO app_runtime;

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('line.ops', 'portal', 'Armador: viagens joint e desbloqueio de frete dos seus contêineres',
  '{"pt-BR":"Armador: viagens joint e desbloqueio de frete dos seus contêineres","es":"Naviera: viajes joint y desbloqueo de flete de sus contenedores","en":"Shipping line: joint voyages and freight release of its containers"}'),
 ('rail.portal', 'portal', 'Operador logístico: viagens ferroviárias e agendamento de contêineres nos vagões',
  '{"pt-BR":"Operador logístico: viagens ferroviárias e agendamento de contêineres nos vagões","es":"Operador logístico: viajes ferroviarios y programación de contenedores en vagones","en":"Logistics operator: rail voyages and booking containers on wagons"}'),
 ('tra.inspectors', 'portal', 'TRA: cadastro dos conferentes',
  '{"pt-BR":"TRA: cadastro dos conferentes","es":"TRA: registro de los inspectores","en":"Bonded terminal: register its inspectors"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('shipping_line_user', 'line.ops'), ('shipping_line_user', 'sav.nf'),
    ('logistics_operator_user', 'rail.portal'), ('logistics_operator_user', 'requests.create'),
    ('bonded_terminal_user', 'tra.inspectors'), ('bonded_terminal_user', 'requests.create')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
