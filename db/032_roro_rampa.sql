-- =====================================================================
-- 032 · Ro-Ro R2 — Navio, rampa e plano de convés
--   • operação de rampa por escala (descarga verify-only / embarque), gangues
--   • conferência por VIN com deduplicação atômica (uma leitura por veículo e operação)
--   • exceções (wrong port, not on manifest, extra unit) com revisão do supervisor
--   • plano de convés do navio (decks, porões, faixas) e estiva por veículo
--   • MAFI / roll-trailer: empilhamento até 4 níveis e instruções de peação
--   • códigos alternativos de leitura (PIN VW, código de barras do para-brisa)
-- =====================================================================
BEGIN;

ALTER TABLE cargo_vehicles
    ADD COLUMN scan_codes    text[] NOT NULL DEFAULT '{}',
    ADD COLUMN mafi_parent_id uuid REFERENCES cargo_vehicles(id),
    ADD COLUMN mafi_level    smallint CHECK (mafi_level BETWEEN 1 AND 4),
    ADD COLUMN lashing_notes text,
    ADD COLUMN lashing_file_key text,
    ADD COLUMN lashing_file_name text,
    ADD CONSTRAINT cargo_vehicles_mafi_pair CHECK ((mafi_parent_id IS NULL) = (mafi_level IS NULL));
CREATE INDEX ix_cargo_vehicles_scan_codes ON cargo_vehicles USING gin (scan_codes);
CREATE UNIQUE INDEX ux_cargo_vehicles_mafi_level ON cargo_vehicles (mafi_parent_id, mafi_level)
    WHERE mafi_parent_id IS NOT NULL AND status NOT IN ('cancelled');

-- ---------------------------------------------------------------------
-- Plano de convés do navio (modelo por navio, reaproveitado a cada escala)
-- ---------------------------------------------------------------------
CREATE TABLE roro_vessel_decks (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    vessel_id   uuid NOT NULL REFERENCES vessels(id) ON DELETE CASCADE,
    deck_no     smallint NOT NULL CHECK (deck_no BETWEEN 1 AND 20),
    name        text,
    height_m    numeric(5,2) CHECK (height_m >= 0),       -- altura do deck sobre a quilha (CG indicativo)
    max_height_m numeric(4,2) CHECK (max_height_m > 0),    -- pé-direito do deck
    UNIQUE (vessel_id, deck_no)
);
CREATE TABLE roro_vessel_lanes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    deck_id     uuid NOT NULL REFERENCES roro_vessel_decks(id) ON DELETE CASCADE,
    hold        text NOT NULL,                            -- porão / seção (ex.: H1)
    code        text NOT NULL,                            -- faixa (ex.: 3-H1-02)
    seq         smallint NOT NULL DEFAULT 1,
    length_m    numeric(6,1) CHECK (length_m > 0),
    ceu_capacity numeric(6,1) CHECK (ceu_capacity > 0),
    max_weight_t numeric(7,1) CHECK (max_weight_t > 0),
    no_go       boolean NOT NULL DEFAULT false,           -- zona proibida (rampa interna, escotilha…)
    UNIQUE (deck_id, code)
);
CREATE INDEX ix_roro_vessel_lanes_deck ON roro_vessel_lanes (deck_id, hold, seq);

-- ---------------------------------------------------------------------
-- Operação de rampa e conferência
-- ---------------------------------------------------------------------
CREATE TABLE roro_ramp_ops (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    vessel_visit_id uuid NOT NULL REFERENCES vessel_visits(id),
    operation       text NOT NULL CHECK (operation IN ('discharge','load')),
    ramp_mode       text NOT NULL DEFAULT 'stern' CHECK (ramp_mode IN ('stern','side')),
    berth           text,
    gangs           jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{code:'A', lead:'…', drivers:['…']}]
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    started_at      timestamptz NOT NULL DEFAULT now(),
    closed_at       timestamptz,
    created_by      uuid REFERENCES users(id),
    closed_by       uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX ux_roro_ramp_ops_open ON roro_ramp_ops (vessel_visit_id, operation) WHERE status = 'open';

CREATE TABLE roro_tally (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    op_id           uuid NOT NULL REFERENCES roro_ramp_ops(id) ON DELETE CASCADE,
    vehicle_id      uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    gang            text,
    driver_name     text,
    read_mode       text NOT NULL CHECK (read_mode IN ('scan','tail','vin','manual')),
    raw_read        text,
    tallied_at      timestamptz NOT NULL DEFAULT now(),
    user_id         uuid REFERENCES users(id),
    UNIQUE (op_id, vehicle_id)                            -- deduplicação: dois conferentes, uma contagem
);
CREATE INDEX ix_roro_tally_op ON roro_tally (op_id, tallied_at DESC);

CREATE TABLE roro_tally_exceptions (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    op_id           uuid NOT NULL REFERENCES roro_ramp_ops(id) ON DELETE CASCADE,
    kind            text NOT NULL CHECK (kind IN ('wrong_port','not_on_manifest','extra_unit')),
    read_value      text NOT NULL,
    vehicle_id      uuid REFERENCES cargo_vehicles(id) ON DELETE SET NULL,
    gang            text,
    notes           text,
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    created_by      uuid REFERENCES users(id),
    reviewed_at     timestamptz,
    reviewed_by     uuid REFERENCES users(id),
    review_notes    text
);
CREATE INDEX ix_roro_tally_exceptions_op ON roro_tally_exceptions (op_id, status);
CREATE UNIQUE INDEX ux_roro_tally_exceptions_pending ON roro_tally_exceptions (op_id, read_value) WHERE status = 'pending';

-- estiva: onde cada veículo foi no navio
CREATE TABLE roro_stowage (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    vessel_visit_id uuid NOT NULL REFERENCES vessel_visits(id),
    vehicle_id      uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    lane_id         uuid REFERENCES roro_vessel_lanes(id),
    deck_text       text,                                 -- sem desenho: deck e porão informados
    hold_text       text,
    facing          text NOT NULL DEFAULT 'fwd' CHECK (facing IN ('fwd','aft')),
    stowed_at       timestamptz NOT NULL DEFAULT now(),
    user_id         uuid REFERENCES users(id),
    UNIQUE (vessel_visit_id, vehicle_id),
    CHECK (lane_id IS NOT NULL OR deck_text IS NOT NULL)
);
CREATE INDEX ix_roro_stowage_lane ON roro_stowage (lane_id);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['roro_vessel_decks','roro_vessel_lanes','roro_ramp_ops','roro_tally','roro_tally_exceptions','roro_stowage'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_ramp_ops FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_tally_exceptions FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_vessel_lanes FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.tally', 'roro', 'Ro-Ro: conferir veículos na rampa e estivar no plano de convés',
  '{"pt-BR":"Ro-Ro: conferir veículos na rampa e estivar no plano de convés","es":"Ro-Ro: tarjar vehículos en la rampa y estibar en el plano de cubierta","en":"Ro-Ro: tally vehicles at the ramp and stow on the deck plan"}'),
 ('roro.ramp.supervise', 'roro', 'Ro-Ro: abrir e encerrar operações de rampa, revisar exceções e manter o plano de convés',
  '{"pt-BR":"Ro-Ro: abrir e encerrar operações de rampa, revisar exceções e manter o plano de convés","es":"Ro-Ro: abrir y cerrar operaciones de rampa, revisar excepciones y mantener el plano de cubierta","en":"Ro-Ro: open and close ramp operations, review exceptions and maintain deck plans"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('admin', 'roro.tally'), ('admin', 'roro.ramp.supervise'), ('supervisor', 'roro.tally'), ('supervisor', 'roro.ramp.supervise'),
    ('roro_supervisor', 'roro.tally'), ('roro_supervisor', 'roro.ramp.supervise'), ('roro_clerk', 'roro.tally')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
