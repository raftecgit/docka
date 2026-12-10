-- =====================================================================
-- 031 · Ro-Ro R1 — Motor de manifestos
--   • manifesto por escala e direção (importação, exportação, transbordo)
--   • importação de arquivo com simulação linha a linha (dry-run) e histórico
--   • fechamento com unidades não recebidas (short-shipped): recebimento
--     tardio ou cancelamento em lote
-- =====================================================================
BEGIN;

CREATE TABLE roro_manifests (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants(id),
    facility_id         uuid NOT NULL REFERENCES facilities(id),
    reference           text NOT NULL,
    vessel_visit_id     uuid NOT NULL REFERENCES vessel_visits(id),
    direction           text NOT NULL CHECK (direction IN ('import','export','transshipment')),
    line_company_id     uuid REFERENCES companies(id),
    consignee_company_id uuid REFERENCES companies(id),       -- padrão das linhas sem consignatário
    shipper_company_id  uuid REFERENCES companies(id),        -- padrão das linhas sem embarcador
    free_days           smallint CHECK (free_days BETWEEN 0 AND 365),
    expected_at         timestamptz,                          -- chegada prevista dos veículos
    status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    notes               text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    created_by          uuid REFERENCES users(id),
    closed_at           timestamptz,
    closed_by           uuid REFERENCES users(id),
    UNIQUE (tenant_id, reference)
);
CREATE INDEX ix_roro_manifests_visit ON roro_manifests (vessel_visit_id);
CREATE INDEX ix_roro_manifests_facility ON roro_manifests (facility_id, created_at DESC);

CREATE TABLE roro_manifest_imports (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    manifest_id     uuid NOT NULL REFERENCES roro_manifests(id) ON DELETE CASCADE,
    file_name       text NOT NULL,
    file_format     text NOT NULL CHECK (file_format IN ('csv','xlsx')),
    layout          text CHECK (layout IN ('A','B')),        -- cabeçalhos em português (A) ou inglês (B)
    dry_run         boolean NOT NULL,
    rows_total      int NOT NULL DEFAULT 0,
    rows_created    int NOT NULL DEFAULT 0,
    rows_updated    int NOT NULL DEFAULT 0,
    rows_unchanged  int NOT NULL DEFAULT 0,
    rows_error      int NOT NULL DEFAULT 0,
    result          jsonb NOT NULL DEFAULT '[]'::jsonb,      -- linhas com erro ou aviso (até 1000)
    created_at      timestamptz NOT NULL DEFAULT now(),
    created_by      uuid REFERENCES users(id)
);
CREATE INDEX ix_roro_manifest_imports_manifest ON roro_manifest_imports (manifest_id, created_at DESC);

ALTER TABLE cargo_vehicles
    ADD COLUMN manifest_id      uuid REFERENCES roro_manifests(id),
    ADD COLUMN planned_lane_id  uuid REFERENCES storage_units(id),
    ADD COLUMN short_shipped_at timestamptz,
    ADD COLUMN late_receipt_at  timestamptz;
CREATE INDEX ix_cargo_vehicles_manifest ON cargo_vehicles (manifest_id);

ALTER TABLE vehicle_events DROP CONSTRAINT vehicle_events_event_type_check;
ALTER TABLE vehicle_events ADD CONSTRAINT vehicle_events_event_type_check
    CHECK (event_type IN ('advised','updated','cancelled','received','discharged','parked','moved','inspected','held','released',
                          'delivered','loaded','trouble','key','short_shipped','late_receipt'));

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['roro_manifests','roro_manifest_imports'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_manifests FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.manifest', 'roro', 'Ro-Ro: importar, corrigir e fechar manifestos',
  '{"pt-BR":"Ro-Ro: importar, corrigir e fechar manifestos","es":"Ro-Ro: importar, corregir y cerrar manifiestos","en":"Ro-Ro: import, correct and close manifests"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'roro.manifest' FROM roles r WHERE r.tenant_id IS NULL AND r.code IN ('admin', 'supervisor', 'roro_supervisor')
ON CONFLICT DO NOTHING;

COMMIT;
