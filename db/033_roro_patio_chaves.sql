-- =====================================================================
-- 033 · Ro-Ro R3 — Pátio, chaves e ocorrências
--   • posição dentro da faixa (para achar célula disputada por dois registros) e GPS da última alocação
--   • claviculários com posições numeradas; custódia da chave (quem está com ela)
--   • recibos de entrega de chaves (lote, para assinatura)
--   • ocorrências operacionais (não liga, pneu furado, sem chave, avariado, outros)
--   Cada passo de chave e de ocorrência também vira evento em vehicle_events (histórico imutável).
-- =====================================================================
BEGIN;

CREATE TABLE roro_key_boxes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    facility_id uuid NOT NULL REFERENCES facilities(id),
    code        text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
    name        text,
    slots       smallint NOT NULL CHECK (slots BETWEEN 1 AND 2000),
    active      boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, code)
);

ALTER TABLE cargo_vehicles
    ADD COLUMN yard_slot  smallint CHECK (yard_slot BETWEEN 1 AND 999),
    ADD COLUMN yard_lat   numeric(9,6) CHECK (yard_lat BETWEEN -90 AND 90),
    ADD COLUMN yard_lng   numeric(9,6) CHECK (yard_lng BETWEEN -180 AND 180),
    ADD COLUMN key_box_id uuid REFERENCES roro_key_boxes(id),
    ADD COLUMN key_slot   smallint CHECK (key_slot BETWEEN 1 AND 2000),
    ADD COLUMN key_holder text,
    ADD COLUMN key_holder_kind text CHECK (key_holder_kind IN ('driver','workshop','carrier','vessel','other')),
    ADD COLUMN key_out_at timestamptz,
    ADD CONSTRAINT cargo_vehicles_key_box_pair CHECK ((key_box_id IS NULL) = (key_slot IS NULL)),
    ADD CONSTRAINT cargo_vehicles_key_place CHECK (key_box_id IS NULL OR key_holder IS NULL);
-- uma chave por posição do claviculário (entre veículos ainda no terminal)
CREATE UNIQUE INDEX ux_cargo_vehicles_key_slot ON cargo_vehicles (key_box_id, key_slot)
    WHERE key_box_id IS NOT NULL AND status NOT IN ('delivered','loaded_on_vessel','cancelled');
CREATE INDEX ix_cargo_vehicles_lane_slot ON cargo_vehicles (storage_unit_id, yard_slot) WHERE yard_slot IS NOT NULL;

CREATE TABLE roro_key_receipts (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    facility_id uuid NOT NULL REFERENCES facilities(id),
    number      text NOT NULL,
    party_kind  text NOT NULL CHECK (party_kind IN ('driver','workshop','carrier','vessel','other')),
    party_name  text NOT NULL,
    party_doc   text,
    plate       text,
    notes       text,
    created_by  uuid REFERENCES users(id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, number)
);
CREATE TABLE roro_key_receipt_items (
    receipt_id uuid NOT NULL REFERENCES roro_key_receipts(id) ON DELETE CASCADE,
    tenant_id  uuid NOT NULL REFERENCES tenants(id),
    vehicle_id uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    key_count  smallint,
    key_tag    text,
    from_place text,
    PRIMARY KEY (receipt_id, vehicle_id)
);
CREATE INDEX ix_roro_key_receipt_items_vehicle ON roro_key_receipt_items (vehicle_id);

CREATE TABLE vehicle_troubles (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    facility_id uuid NOT NULL REFERENCES facilities(id),
    vehicle_id  uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    kind        text NOT NULL CHECK (kind IN ('wont_start','flat_tyre','no_key','damaged','other')),
    notes       text,
    source      text NOT NULL DEFAULT 'web' CHECK (source IN ('web','mobile','system')),
    reported_at timestamptz NOT NULL DEFAULT now(),
    reported_by uuid REFERENCES users(id),
    resolved_at timestamptz,
    resolved_by uuid REFERENCES users(id),
    resolution  text
);
-- uma ocorrência aberta de cada tipo por veículo
CREATE UNIQUE INDEX ux_vehicle_troubles_open ON vehicle_troubles (vehicle_id, kind) WHERE resolved_at IS NULL;
CREATE INDEX ix_vehicle_troubles_facility ON vehicle_troubles (facility_id, resolved_at NULLS FIRST, reported_at DESC);

CREATE SEQUENCE roro_key_receipt_seq;
GRANT USAGE, SELECT ON SEQUENCE roro_key_receipt_seq TO app_runtime;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['roro_key_boxes','roro_key_receipts','roro_key_receipt_items','vehicle_troubles'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
-- recibo emitido não muda: só inclusão
REVOKE UPDATE, DELETE ON roro_key_receipts, roro_key_receipt_items FROM app_runtime;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_key_boxes FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON vehicle_troubles FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.keys', 'roro', 'Ro-Ro: custódia das chaves (guardar, entregar com recibo, devolver, extravio)',
  '{"pt-BR":"Ro-Ro: custódia das chaves (guardar, entregar com recibo, devolver, extravio)","es":"Ro-Ro: custodia de las llaves (guardar, entregar con recibo, devolver, extravío)","en":"Ro-Ro: key custody (store, hand over with receipt, return, missing)"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('admin', 'roro.keys'), ('supervisor', 'roro.keys'), ('roro_supervisor', 'roro.keys'), ('roro_clerk', 'roro.keys')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
