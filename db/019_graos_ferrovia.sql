-- =====================================================================
--  Migração 019 – Granéis sólidos (grãos) e terminal ferroviário
--  Aplica-se sobre 001 a 018. Rodar como postgres (superusuário).
--
--   truck_operations   passa a aceitar kind = 'drybulk' (caminhões graneleiros: tombadores, bicas e tulhas),
--                      com cliente (dono da carga), silo/ponto e classificação
--   quality_samples    a amostra (laudo de classificação) pode ser de uma operação de caminhão
--   document_sequences GR-0001 (caminhões graneleiros) e COMP-0001 (composições) por instalação
--   yard_inventory     contêineres programados para uma composição (planned_train_id)
--   wagon_loads        quantidade já descarregada (vagões de chegada)
--   damage_reports     avaria de vagão (entity_type = 'wagon' com wagon_id)
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'yard_inventory' AND column_name = 'planned_train_id') THEN
        RAISE EXCEPTION 'A migração 019 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.truck_operations') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 018.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 019 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- Granéis sólidos
-- ---------------------------------------------------------------------
ALTER TABLE truck_operations DROP CONSTRAINT truck_operations_kind_check;
ALTER TABLE truck_operations ADD CONSTRAINT truck_operations_kind_check CHECK (kind IN ('vehicle', 'liquid', 'drybulk'));
ALTER TABLE truck_operations ADD COLUMN owner_company_id uuid REFERENCES companies(id);   -- cliente (dono da carga)
ALTER TABLE truck_operations ADD COLUMN storage_unit_id uuid REFERENCES storage_units(id); -- grãos: silo de destino ou silo de expedição/tulha de origem

ALTER TABLE quality_samples ALTER COLUMN truck_visit_id DROP NOT NULL;
ALTER TABLE quality_samples ADD COLUMN truck_operation_id uuid REFERENCES truck_operations(id) ON DELETE CASCADE;
ALTER TABLE quality_samples ADD CONSTRAINT quality_samples_subject_check CHECK (num_nonnulls(truck_visit_id, truck_operation_id) >= 1);
CREATE INDEX ix_quality_samples_op ON quality_samples (truck_operation_id, sampled_at DESC);
DROP TRIGGER IF EXISTS audit_row ON quality_samples;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON quality_samples FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- Ferrovia
-- ---------------------------------------------------------------------
ALTER TABLE yard_inventory ADD COLUMN planned_train_id uuid REFERENCES trains(id) ON DELETE SET NULL;
CREATE INDEX ix_yard_inventory_planned_train ON yard_inventory (planned_train_id) WHERE planned_train_id IS NOT NULL;

ALTER TABLE wagon_loads ADD COLUMN done_qty numeric(12,3) NOT NULL DEFAULT 0;   -- chegada: quanto já foi descarregado

ALTER TABLE damage_reports DROP CONSTRAINT damage_reports_check;
ALTER TABLE damage_reports ADD CONSTRAINT damage_reports_check
    CHECK (num_nonnulls(container_number, cargo_vehicle_id, cargo_lot_id) >= 1 OR entity_type = 'truck' OR (entity_type = 'wagon' AND wagon_id IS NOT NULL));

ALTER TABLE trains ADD COLUMN created_by uuid REFERENCES users(id);
ALTER TABLE trains ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- auditoria e updated_at nas tabelas da ferrovia
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['trains', 'train_wagons', 'wagon_loads', 'wagon_seals', 'wagons', 'rail_documents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS audit_row ON %I', t);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS set_updated_at ON trains;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON trains FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- locomotivas da composição: a tabela não tem tenant_id; o isolamento vem do trem
ALTER TABLE train_locomotives ENABLE ROW LEVEL SECURITY;
ALTER TABLE train_locomotives FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON train_locomotives;
CREATE POLICY tenant_isolation ON train_locomotives
    USING (EXISTS (SELECT 1 FROM trains t WHERE t.id = train_id))
    WITH CHECK (EXISTS (SELECT 1 FROM trains t WHERE t.id = train_id));

-- ---------------------------------------------------------------------
-- Sequências de documento
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION seed_facility_sequences(p_tenant uuid, p_facility uuid) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO document_sequences (tenant_id, facility_id, doc_type, format, reset_policy) VALUES
     (p_tenant, p_facility, 'appointment',        'AG-{seq:5}',            'never'),
     (p_tenant, p_facility, 'eir',                'EIR {yy}{mm}-{seq:5}',  'monthly'),
     (p_tenant, p_facility, 'weighbridge_ticket', 'PES-{yy}{mm}{dd}-{seq:4}','daily'),
     (p_tenant, p_facility, 'meter_ticket',       'MED-{yyyy}-{seq:6}',    'yearly'),
     (p_tenant, p_facility, 'warehouse_job',      'T-{seq:4}',             'never'),
     (p_tenant, p_facility, 'release_order',      'LIB-{yyyy}-{seq:6}',    'yearly'),
     (p_tenant, p_facility, 'cargo_lot',          'LOTE-{yy}-{seq:5}',     'yearly'),
     (p_tenant, p_facility, 'gate_pass',          'GP-{seq:6}',            'never'),
     (p_tenant, p_facility, 'vehicle_op',         'CG-{seq:4}',            'never'),
     (p_tenant, p_facility, 'liquid_op',          'TK-{seq:4}',            'never'),
     (p_tenant, p_facility, 'drybulk_op',         'GR-{seq:4}',            'never')
    ON CONFLICT DO NOTHING;
$$;
DO $$ BEGIN PERFORM seed_facility_sequences(tenant_id, id) FROM facilities; END $$;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;

COMMIT;
