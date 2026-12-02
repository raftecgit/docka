-- =====================================================================
--  Migração 012 – Visitas de navios (escala, atracação e janelas do gate)
--  Aplica-se sobre 001 a 011. Rodar como postgres (superusuário).
--
--  Modelo inspirado no Vessel Visit do Navis N4 (referência enviada pelo cliente):
--   vessel_visits         escala do navio no terminal (já existia; ganha os campos do N4)
--   vessel_visit_lines    armadores participantes (VSA/slot charter) com viagens e cutoffs próprios
--   vessel_berthings      atracações (cais, bordo, cabeços, horários de berço)
--   shipping_services     serviços marítimos (rotação de portos da linha)
--   vessel_gate_check()   regra do gate: pode receber/entregar contêiner desta visita agora?
--
--  As colunas antigas são renomeadas para os nomes do N4 (nenhuma tela usava os nomes antigos):
--   gate_open_at → begin_receive_at · cargo_cutoff_at → dry_cutoff_at · status → phase
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'vessel_visits' AND column_name = 'phase') THEN
        RAISE EXCEPTION 'A migração 012 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_row' AND tgrelid = 'operation_types'::regclass) THEN
        RAISE EXCEPTION 'Aplique antes a migração 011.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 012 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Serviços marítimos
-- ---------------------------------------------------------------------
CREATE TABLE shipping_services (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES tenants(id),
    code                 text NOT NULL,                       -- ex.: SAEC, ASAS
    name                 text NOT NULL,
    operator_company_id  uuid REFERENCES companies(id),       -- armador principal do serviço
    rotation             text,                                -- portos em ordem: "BRSSZ BRPNG ARBUE UYMVD"
    active               boolean NOT NULL DEFAULT true,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, code)
);

-- ---------------------------------------------------------------------
-- 2. Cais: tipo de área "quay" com comprimento e numeração de cabeços
-- ---------------------------------------------------------------------
ALTER TABLE facility_areas DROP CONSTRAINT facility_areas_area_type_check;
ALTER TABLE facility_areas ADD CONSTRAINT facility_areas_area_type_check CHECK (area_type IN (
  'gate_in','gate_out','pre_gate','dock','yard_block','scale','parking','customs_inspection','staging','warehouse','cold_room',
  'imo_area','ramp','vehicle_yard','heavy_yard','loading_bay','tank_farm','dumper_station','silo_farm','loadout_station',
  'rail_yard','rail_track','rail_workshop','quay'));
ALTER TABLE facility_areas
    ADD COLUMN length_m      numeric(8,1),   -- comprimento do cais (plano de atracação)
    ADD COLUMN bollard_first int,            -- numeração dos cabeços: do primeiro…
    ADD COLUMN bollard_last  int;            -- …ao último

-- ---------------------------------------------------------------------
-- 3. Visita do navio: campos do N4
-- ---------------------------------------------------------------------
ALTER TABLE vessel_visits RENAME COLUMN gate_open_at    TO begin_receive_at;
ALTER TABLE vessel_visits RENAME COLUMN cargo_cutoff_at TO dry_cutoff_at;
ALTER TABLE vessel_visits RENAME COLUMN status          TO phase;
ALTER TABLE vessel_visits RENAME COLUMN service         TO service_code_legacy;
ALTER TABLE vessel_visits DROP CONSTRAINT vessel_visits_status_check;
UPDATE vessel_visits SET phase = CASE phase
    WHEN 'planned' THEN 'created' WHEN 'receiving' THEN 'inbound' WHEN 'berthed' THEN 'working'
    WHEN 'closed' THEN 'complete' WHEN 'departed' THEN 'departed' WHEN 'cancelled' THEN 'canceled' ELSE 'created' END;
ALTER TABLE vessel_visits ALTER COLUMN phase SET DEFAULT 'created';
ALTER TABLE vessel_visits ADD CONSTRAINT vessel_visits_phase_check CHECK (phase IN
    ('created','inbound','arrived','working','complete','departed','closed','canceled','archived'));

ALTER TABLE vessel_visits
    -- identificação
    ADD COLUMN visit_ref            text,                                   -- Visit Ref (N4)
    ADD COLUMN classification       text NOT NULL DEFAULT 'deepsea' CHECK (classification IN ('deepsea','feeder','barge')),
    ADD COLUMN service_id           uuid REFERENCES shipping_services(id),
    ADD COLUMN in_call_number       text,
    ADD COLUMN out_call_number      text,
    ADD COLUMN next_facility_id     uuid REFERENCES facilities(id),
    ADD COLUMN is_locked            boolean NOT NULL DEFAULT false,         -- trava pré-avisos, agendamentos e gate-in
    ADD COLUMN lock_reason          text,
    ADD COLUMN common_carrier       boolean NOT NULL DEFAULT false,
    ADD COLUMN dray_off             boolean NOT NULL DEFAULT false,
    ADD COLUMN no_client_access     boolean NOT NULL DEFAULT false,         -- clientes (portal) não veem a visita
    -- horários (estimado / publicado / real)
    ADD COLUMN published_eta        timestamptz,
    ADD COLUMN published_etd        timestamptz,
    ADD COLUMN ata                  timestamptz,
    ADD COLUMN atd                  timestamptz,
    ADD COLUMN off_port_arrival_at  timestamptz,                            -- OPA: chegou ao largo
    ADD COLUMN off_port_departure_at timestamptz,                           -- OPD: deixou o porto
    ADD COLUMN start_work_at        timestamptz,
    ADD COLUMN end_work_at          timestamptz,
    ADD COLUMN discharge_complete_at timestamptz,
    ADD COLUMN pilot_on_at          timestamptz,
    ADD COLUMN pilot_off_at         timestamptz,
    ADD COLUMN labor_on_at          timestamptz,
    ADD COLUMN labor_off_at         timestamptz,
    -- janelas do gate (além de begin_receive_at e dry_cutoff_at, renomeados acima)
    ADD COLUMN empty_pickup_at      timestamptz,
    ADD COLUMN reefer_cutoff_at     timestamptz,                            -- vazio = usa o dry cutoff
    ADD COLUMN hazard_cutoff_at     timestamptz,                            -- vazio = usa o dry cutoff
    ADD COLUMN begin_delivery_at    timestamptz,                            -- início da retirada de importação
    ADD COLUMN first_free_day       date,                                   -- início da armazenagem livre
    -- documentos
    ADD COLUMN import_manifest_nbr  text,
    ADD COLUMN import_manifest_date date,
    ADD COLUMN export_manifest_nbr  text,
    ADD COLUMN export_manifest_date date,
    ADD COLUMN in_customs_voyage    text,
    ADD COLUMN out_customs_voyage   text,
    ADD COLUMN in_captain           text,
    ADD COLUMN out_captain          text,
    ADD COLUMN notes                text,
    -- controle
    ADD COLUMN phase_changed_at     timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN created_by           uuid REFERENCES users(id),
    ADD COLUMN created_at           timestamptz NOT NULL DEFAULT now();

UPDATE vessel_visits v SET visit_ref = upper(left(regexp_replace(s.name, '[^A-Za-z0-9]', '', 'g'), 4)) || v.voyage_out
  FROM vessels s WHERE s.id = v.vessel_id AND v.visit_ref IS NULL;
UPDATE vessel_visits SET visit_ref = voyage_out WHERE visit_ref IS NULL;
ALTER TABLE vessel_visits ALTER COLUMN visit_ref SET NOT NULL;
CREATE UNIQUE INDEX ux_vessel_visits_ref ON vessel_visits (tenant_id, facility_id, visit_ref);
CREATE INDEX ix_vessel_visits_eta ON vessel_visits (tenant_id, facility_id, eta);
ALTER TABLE vessel_visits ADD CONSTRAINT vessel_visits_times_check CHECK (
    (etd IS NULL OR eta IS NULL OR etd >= eta) AND (atd IS NULL OR ata IS NULL OR atd >= ata)
    AND (dry_cutoff_at IS NULL OR begin_receive_at IS NULL OR dry_cutoff_at >= begin_receive_at));

-- ---------------------------------------------------------------------
-- 4. Armadores participantes (VSA / slot charter)
-- ---------------------------------------------------------------------
CREATE TABLE vessel_visit_lines (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES tenants(id),
    vessel_visit_id   uuid NOT NULL REFERENCES vessel_visits(id) ON DELETE CASCADE,
    line_company_id   uuid NOT NULL REFERENCES companies(id),
    in_voyage         text,
    out_voyage        text,
    -- exceções de janela do armador (vazio = vale a da visita)
    begin_receive_at  timestamptz,
    empty_pickup_at   timestamptz,
    dry_cutoff_at     timestamptz,
    reefer_cutoff_at  timestamptz,
    hazard_cutoff_at  timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (vessel_visit_id, line_company_id)
);

-- ---------------------------------------------------------------------
-- 5. Atracações
-- ---------------------------------------------------------------------
CREATE TABLE vessel_berthings (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid NOT NULL REFERENCES tenants(id),
    vessel_visit_id  uuid NOT NULL REFERENCES vessel_visits(id) ON DELETE CASCADE,
    quay_area_id     uuid NOT NULL REFERENCES facility_areas(id),
    sequence         int NOT NULL DEFAULT 1,                   -- 1ª, 2ª atracação (mudança de berço)
    side_to          text NOT NULL DEFAULT 'port' CHECK (side_to IN ('port','starboard')),
    bollard_fore     int,
    bollard_aft      int,
    fore_offset_m    numeric(6,1),
    aft_offset_m     numeric(6,1),
    berth_eta        timestamptz,
    berth_etd        timestamptz,
    berth_ata        timestamptz,
    berth_atd        timestamptz,
    berth_exit_at    timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (vessel_visit_id, sequence),
    CHECK (berth_etd IS NULL OR berth_eta IS NULL OR berth_etd > berth_eta),
    CHECK (berth_atd IS NULL OR berth_ata IS NULL OR berth_atd >= berth_ata)
);
CREATE INDEX ix_vessel_berthings_quay ON vessel_berthings (quay_area_id, berth_eta);

-- ---------------------------------------------------------------------
-- 6. Booking: ignorar cutoff do navio; armador: rollover automático
-- ---------------------------------------------------------------------
ALTER TABLE bookings  ADD COLUMN override_cutoff boolean NOT NULL DEFAULT false;
ALTER TABLE companies ADD COLUMN allow_rollover  boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN bookings.override_cutoff IS 'Override Cutoff (N4): o gate ignora os cutoffs do navio para este booking.';
COMMENT ON COLUMN companies.allow_rollover IS 'Armador permite rolar o contêiner para o próximo navio do mesmo serviço quando o cutoff passa.';

-- ---------------------------------------------------------------------
-- 7. Isolamento por cliente, auditoria e updated_at nas tabelas novas
-- ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shipping_services', 'vessel_visit_lines', 'vessel_berthings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
        USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 8. Permissões
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description) VALUES
 ('vessels.view',   'navios', 'Ver programação de navios (escalas e atracações)'),
 ('vessels.manage', 'navios', 'Criar e alterar visitas de navios, janelas e atracações');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r CROSS JOIN (VALUES ('vessels.view'), ('vessels.manage')) p(code)
 WHERE r.tenant_id IS NULL AND r.code IN ('admin', 'supervisor');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'vessels.view' FROM roles r WHERE r.tenant_id IS NULL AND r.code IN ('gate_operator', 'integration_analyst', 'carrier_admin');

-- ---------------------------------------------------------------------
-- 9. Regra do gate (usada pelo gate e pelo agendamento)
--    p_kind: export_dry | export_reefer | export_hazard | empty_pickup | import_delivery
--    Retorna NULL quando pode; senão o motivo (chave do catálogo de idiomas, sem o prefixo "visits.gate.").
-- ---------------------------------------------------------------------
CREATE FUNCTION vessel_visit_windows(p_visit uuid, p_line uuid)
RETURNS TABLE (begin_receive_at timestamptz, empty_pickup_at timestamptz, dry_cutoff_at timestamptz,
               reefer_cutoff_at timestamptz, hazard_cutoff_at timestamptz, begin_delivery_at timestamptz)
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(l.begin_receive_at, v.begin_receive_at),
           COALESCE(l.empty_pickup_at,  v.empty_pickup_at),
           COALESCE(l.dry_cutoff_at,    v.dry_cutoff_at),
           -- reefer e perigoso sem data própria assumem o cutoff seco
           COALESCE(l.reefer_cutoff_at, v.reefer_cutoff_at, l.dry_cutoff_at, v.dry_cutoff_at),
           COALESCE(l.hazard_cutoff_at, v.hazard_cutoff_at, l.dry_cutoff_at, v.dry_cutoff_at),
           v.begin_delivery_at
      FROM vessel_visits v
      LEFT JOIN vessel_visit_lines l ON l.vessel_visit_id = v.id AND l.line_company_id = p_line
     WHERE v.id = p_visit
$$;

CREATE FUNCTION vessel_gate_check(p_visit uuid, p_line uuid, p_kind text, p_at timestamptz DEFAULT now(), p_override_cutoff boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
    v vessel_visits%ROWTYPE;
    w record;
    cutoff timestamptz;
BEGIN
    SELECT * INTO v FROM vessel_visits WHERE id = p_visit;
    IF NOT FOUND THEN RETURN 'notFound'; END IF;
    SELECT * INTO w FROM vessel_visit_windows(p_visit, p_line);

    IF p_kind = 'import_delivery' THEN
        IF v.phase IN ('canceled', 'archived') THEN RETURN 'phaseBlocked'; END IF;
        IF w.begin_delivery_at IS NULL OR p_at < w.begin_delivery_at THEN RETURN 'beforeBeginDelivery'; END IF;
        RETURN NULL;
    END IF;

    -- recebimento (exportação e retirada de vazio para exportação)
    IF v.is_locked THEN RETURN 'locked'; END IF;
    IF v.phase IN ('complete', 'departed', 'closed', 'canceled', 'archived') THEN RETURN 'phaseBlocked'; END IF;
    IF p_kind = 'empty_pickup' THEN
        IF w.empty_pickup_at IS NOT NULL AND p_at < w.empty_pickup_at THEN RETURN 'beforeEmptyPickup'; END IF;
        RETURN NULL;
    END IF;
    IF w.begin_receive_at IS NULL OR p_at < w.begin_receive_at THEN RETURN 'beforeBeginReceive'; END IF;
    IF p_override_cutoff THEN RETURN NULL; END IF;
    cutoff := CASE p_kind WHEN 'export_reefer' THEN w.reefer_cutoff_at WHEN 'export_hazard' THEN w.hazard_cutoff_at ELSE w.dry_cutoff_at END;
    IF cutoff IS NOT NULL AND p_at > cutoff THEN RETURN 'afterCutoff'; END IF;
    RETURN NULL;
END $$;

GRANT EXECUTE ON FUNCTION vessel_visit_windows(uuid, uuid), vessel_gate_check(uuid, uuid, text, timestamptz, boolean) TO app_runtime, app_readonly;

COMMIT;
