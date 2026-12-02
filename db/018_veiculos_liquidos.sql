-- =====================================================================
--  Migração 018 – Pátio de veículos (cegonhas e pranchas) e granéis líquidos (caminhões-tanque)
--  Aplica-se sobre 001 a 017. Rodar como postgres (superusuário).
--
--   truck_operations          a operação de um caminhão numa rampa (veículos) ou numa baia com skid (líquidos):
--                             fila → rampa/baia → operação → (pesagem) → saída
--   carrier_load_items        chassis de cada cegonha/prancha agora ligados à operação
--   document_sequences        CG-0001 (cegonhas) e TK-0001 (caminhões-tanque) por instalação
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.truck_operations') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 018 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'warehouse_jobs' AND column_name = 'vehicle_plate') THEN
        RAISE EXCEPTION 'Aplique antes a migração 017.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 018 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

CREATE TABLE truck_operations (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants(id),
    facility_id         uuid NOT NULL REFERENCES facilities(id),
    op_number           text NOT NULL,
    kind                text NOT NULL CHECK (kind IN ('vehicle', 'liquid')),
    direction           text NOT NULL CHECK (direction IN ('unload', 'load')),   -- veículos: descarga (exportação) / carga (retirada)
    status              text NOT NULL DEFAULT 'scheduled'
                        CHECK (status IN ('scheduled', 'waiting', 'at_bay', 'running', 'weighing', 'done', 'cancelled')),
    scheduled_at        timestamptz NOT NULL,
    appointment_id      uuid REFERENCES appointments(id),
    truck_visit_id      uuid REFERENCES truck_visits(id),
    vehicle_plate       text NOT NULL,
    trailer_plate       text,
    carrier_company_id  uuid REFERENCES companies(id),
    driver_name         text,
    vessel_visit_id     uuid REFERENCES vessel_visits(id),        -- veículos: navio de destino ou de origem
    lane_unit_id        uuid REFERENCES storage_units(id),        -- veículos: fila do pátio
    equipment_id        uuid REFERENCES equipment(id),            -- rampa / prancha / skid
    product_id          uuid REFERENCES products(id),             -- líquidos
    document            text,                                     -- ordem, NF-e…
    compartments        numeric(8,3)[] NOT NULL DEFAULT '{}',     -- líquidos: capacidade de cada compartimento (m³)
    planned_qty         numeric(12,3) NOT NULL DEFAULT 0,         -- veículos (un) ou m³
    done_qty            numeric(12,3) NOT NULL DEFAULT 0,
    damaged_qty         integer NOT NULL DEFAULT 0,
    checklist           jsonb NOT NULL DEFAULT '{}',              -- líquidos: {"ppe": true, "extinguishers": true, …}
    tare_kg             numeric(10,1),
    gross_kg            numeric(10,1),
    temperature_c       numeric(5,2),
    density_20c         numeric(6,4),
    block_reason        text,
    cancel_reason       text,
    arrived_at          timestamptz,
    called_at           timestamptz,
    started_at          timestamptz,
    finished_at         timestamptz,
    left_at             timestamptz,
    notes               text,
    created_by          uuid REFERENCES users(id),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, op_number)
);
CREATE INDEX ix_truck_operations_day ON truck_operations (facility_id, kind, scheduled_at);
CREATE INDEX ix_truck_operations_equipment ON truck_operations (equipment_id) WHERE status IN ('at_bay', 'running');

ALTER TABLE truck_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE truck_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON truck_operations
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON truck_operations TO app_runtime;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON truck_operations FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON truck_operations FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

ALTER TABLE carrier_load_items ADD COLUMN truck_operation_id uuid REFERENCES truck_operations(id) ON DELETE CASCADE;
ALTER TABLE carrier_load_items ADD COLUMN seq smallint;
CREATE INDEX ix_carrier_load_items_op ON carrier_load_items (truck_operation_id, seq);
DROP TRIGGER IF EXISTS audit_row ON cargo_vehicles;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON cargo_vehicles FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- sequências de documento: cegonha e caminhão-tanque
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
     (p_tenant, p_facility, 'liquid_op',          'TK-{seq:4}',            'never')
    ON CONFLICT DO NOTHING;
$$;
DO $$ BEGIN PERFORM seed_facility_sequences(tenant_id, id) FROM facilities; END $$;

-- medições de tanque e intertravamentos: também isolados por cliente
GRANT SELECT, INSERT ON storage_measurements, interlock_events TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;

COMMIT;
