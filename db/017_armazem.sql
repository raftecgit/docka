-- =====================================================================
--  Migração 017 – Armazém (carga solta e CFS)
--  Aplica-se sobre 001 a 016. Rodar como postgres (superusuário).
--
--   warehouse_jobs        trabalhos do armazém: entrega (recebe carga do caminhão), retirada (entrega ao caminhão),
--                         ova e desova de contêiner. Ganha placa, posição de destino/origem, quem criou, quando mudou.
--   warehouse_job_lots    lotes de cada trabalho (agora isolado por cliente também)
--   facility_areas.attrs  docas: {"kind": "truck" | "container", "short": "D1"}
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'warehouse_jobs' AND column_name = 'vehicle_plate') THEN
        RAISE EXCEPTION 'A migração 017 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'edi_partners' AND column_name = 'out_seq') THEN
        RAISE EXCEPTION 'Aplique antes a migração 016.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 017 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

ALTER TABLE warehouse_jobs
    ADD COLUMN vehicle_plate    text,
    ADD COLUMN target_unit_id   uuid REFERENCES storage_units(id),
    ADD COLUMN notes            text,
    ADD COLUMN cancel_reason    text,
    ADD COLUMN created_by       uuid REFERENCES users(id),
    ADD COLUMN created_at       timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN updated_at       timestamptz NOT NULL DEFAULT now();
ALTER TABLE warehouse_jobs ALTER COLUMN status SET DEFAULT 'scheduled';
ALTER TABLE warehouse_jobs ALTER COLUMN qty_done SET DEFAULT 0;
UPDATE warehouse_jobs SET qty_done = 0 WHERE qty_done IS NULL;

CREATE INDEX IF NOT EXISTS ix_warehouse_jobs_day ON warehouse_jobs (facility_id, scheduled_at);
CREATE INDEX IF NOT EXISTS ix_warehouse_jobs_dock ON warehouse_jobs (dock_area_id) WHERE status IN ('scheduled', 'assigned', 'in_progress');

DROP TRIGGER IF EXISTS set_updated_at ON warehouse_jobs;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON warehouse_jobs FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
DROP TRIGGER IF EXISTS audit_row ON warehouse_jobs;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON warehouse_jobs FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
DROP TRIGGER IF EXISTS audit_row ON cargo_lots;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON cargo_lots FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- lotes do trabalho: só os do cliente da sessão (pelo trabalho)
ALTER TABLE warehouse_job_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_job_lots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON warehouse_job_lots;
CREATE POLICY tenant_isolation ON warehouse_job_lots USING (EXISTS (SELECT 1 FROM warehouse_jobs j WHERE j.id = job_id));
ALTER TABLE warehouse_job_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_job_resources FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON warehouse_job_resources;
CREATE POLICY tenant_isolation ON warehouse_job_resources USING (EXISTS (SELECT 1 FROM warehouse_jobs j WHERE j.id = job_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON warehouse_job_lots, warehouse_job_resources TO app_runtime;

-- todas as instalações existentes ganham as sequências de documento (trabalho do armazém, lote…)
DO $$ BEGIN PERFORM seed_facility_sequences(tenant_id, id) FROM facilities; END $$;

COMMIT;
