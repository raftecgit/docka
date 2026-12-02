-- =====================================================================
--  Migração 003 – Ferrovia
--  Aplica-se sobre 001 (agendamento_schema.sql) e 002 (multicarga).
--  Acrescenta: linhas do pátio, locomotivas, vagões, composições,
--  carga por vagão, lacres, inspeções e documentos (CT-e / MDF-e).
-- =====================================================================

BEGIN;

-- =====================================================================
-- 0. AJUSTES NAS TABELAS EXISTENTES
-- =====================================================================

ALTER TABLE facility_areas DROP CONSTRAINT IF EXISTS facility_areas_area_type_check;
ALTER TABLE facility_areas ADD CONSTRAINT facility_areas_area_type_check CHECK (area_type IN
    ('gate_in','gate_out','pre_gate','dock','yard_block','scale','parking','customs_inspection','staging',
     'warehouse','cold_room','imo_area','ramp','vehicle_yard','heavy_yard','loading_bay','tank_farm',
     'dumper_station','silo_farm','loadout_station',
     'rail_yard','rail_track','rail_workshop'));                    -- novo: ferrovia

ALTER TABLE equipment DROP CONSTRAINT IF EXISTS equipment_equipment_type_check;
ALTER TABLE equipment ADD CONSTRAINT equipment_equipment_type_check CHECK (equipment_type IN
    ('truck_dumper','meter_skid','loading_arm','telescopic_spout','gravity_chute',
     'vehicle_ramp','lowboy_ramp','weighbridge','forklift','reach_stacker','conveyor','dock_leveler',
     'rail_scale','rail_loading_spout','rail_unloading_pit','rail_unloading_arm','shunting_unit'));

-- Avarias também em vagões
ALTER TABLE damage_reports DROP CONSTRAINT IF EXISTS damage_reports_entity_type_check;
ALTER TABLE damage_reports ADD CONSTRAINT damage_reports_entity_type_check
    CHECK (entity_type IN ('container','vehicle','cargo_lot','truck','wagon'));

-- =====================================================================
-- 1. INFRAESTRUTURA E FROTA
-- =====================================================================

CREATE TABLE rail_tracks (                        -- linhas do pátio ferroviário
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),
    code            text NOT NULL,                    -- L1, L2 …
    name            text NOT NULL,
    purpose         text NOT NULL CHECK (purpose IN
                    ('container_loading','dry_bulk_loading','dry_bulk_unloading','liquid_loading','liquid_unloading',
                     'vehicle_loading','general_cargo','parking','workshop','reception','departure')),
    usable_length_m numeric(7,1),
    max_wagons      int,
    gauge           text CHECK (gauge IN ('metric','broad','mixed')),   -- bitola métrica (1,00 m) / larga (1,60 m)
    main_equipment_id uuid REFERENCES equipment(id),  -- reach stacker, bica, braço de descarga
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','maintenance')),
    status_reason   text,
    UNIQUE (facility_id, code)
);

CREATE TABLE locomotives (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    operator_company_id uuid REFERENCES companies(id),   -- ferrovia (company_type = rail_operator)
    number          text NOT NULL,
    model           text,
    power_hp        int,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','retired')),
    UNIQUE (tenant_id, operator_company_id, number)
);

CREATE TABLE wagon_types (                        -- PQD, HFE, TCT, FHD …
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    code            text NOT NULL,
    name            text NOT NULL,
    category        text NOT NULL CHECK (category IN ('platform','hopper','tank','boxcar','gondola','car_carrier')),
    default_tare_t  numeric(6,2),
    capacity        numeric(10,2),                    -- t, m³ ou TEU conforme uom
    uom             text NOT NULL CHECK (uom IN ('t','m3','teu','un')),
    teu_capacity    smallint,                         -- plataformas
    max_gross_t     numeric(6,2),                     -- peso bruto máximo por vagão
    length_m        numeric(5,2),
    UNIQUE (tenant_id, code)
);

CREATE TABLE wagons (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    number          text NOT NULL,                    -- "PQD 701233-4"
    wagon_type_id   uuid NOT NULL REFERENCES wagon_types(id),
    owner_company_id uuid REFERENCES companies(id),
    tare_t          numeric(6,2) NOT NULL,
    capacity        numeric(10,2),
    max_gross_t     numeric(6,2),
    dedicated_product_id uuid REFERENCES products(id),    -- vagão-tanque dedicado
    last_inspection_on date,
    next_maintenance_on date,
    status          text NOT NULL DEFAULT 'available' CHECK (status IN ('available','in_train','maintenance','damaged','retired')),
    current_track_id uuid REFERENCES rail_tracks(id),
    current_position smallint,
    UNIQUE (tenant_id, number)
);
CREATE INDEX ix_wagons_track ON wagons (current_track_id, current_position);

-- =====================================================================
-- 2. COMPOSIÇÕES (TRENS)
-- =====================================================================

CREATE TABLE trains (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    train_code      text NOT NULL,                    -- TRM-4521
    operator_company_id uuid REFERENCES companies(id),
    direction       text NOT NULL CHECK (direction IN ('inbound','outbound')),
    origin_station  text,
    destination_station text,
    scheduled_at    timestamptz NOT NULL,             -- chegada ou partida programada
    window_start    timestamptz,                      -- janela de circulação da ferrovia
    window_end      timestamptz,
    arrived_at      timestamptz,
    departed_at     timestamptz,
    max_gross_t     numeric(8,1),                     -- limite de tonelagem (TB) da composição
    max_length_m    numeric(7,1),
    status          text NOT NULL DEFAULT 'planned' CHECK (status IN
                    ('planned','arrived','unloading','unloaded','forming','ready','released','departed','cancelled')),
    released_by     uuid REFERENCES users(id),
    released_at     timestamptz,
    tos_ref         text,
    notes           text,
    UNIQUE (facility_id, train_code, scheduled_at)
);
CREATE INDEX ix_trains_day ON trains (facility_id, scheduled_at);

CREATE TABLE train_locomotives (
    train_id        uuid NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
    locomotive_id   uuid NOT NULL REFERENCES locomotives(id),
    sequence        smallint NOT NULL,
    PRIMARY KEY (train_id, locomotive_id)
);

CREATE TABLE train_wagons (                       -- o vagão dentro de uma composição (uma viagem)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    train_id        uuid NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
    wagon_id        uuid NOT NULL REFERENCES wagons(id),
    position        smallint NOT NULL,                -- ordem na composição
    track_id        uuid REFERENCES rail_tracks(id),  -- linha onde está sendo operado
    status          text NOT NULL DEFAULT 'empty' CHECK (status IN
                    ('empty','loading','loaded','sealed','full','unloading','unloaded','damaged','detached')),
    destination_station text,                         -- quando difere do trem
    detached_at     timestamptz,
    detach_reason   text,
    UNIQUE (train_id, wagon_id)
);
CREATE UNIQUE INDEX ux_train_position ON train_wagons (train_id, position) WHERE status <> 'detached';

-- =====================================================================
-- 3. CARGA, LACRES, INSPEÇÃO E DOCUMENTOS
-- =====================================================================

CREATE TABLE wagon_loads (                        -- cada contêiner, lote ou volume de granel no vagão
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    train_wagon_id  uuid NOT NULL REFERENCES train_wagons(id) ON DELETE CASCADE,
    load_kind       text NOT NULL CHECK (load_kind IN ('container','dry_bulk','liquid_bulk','breakbulk','vehicle')),
    slot            text,                             -- A/B na plataforma; compartimento no tanque
    yard_inventory_id uuid REFERENCES yard_inventory(id),
    container_number varchar(11),
    iso_type        varchar(4),
    booking_line_id uuid REFERENCES booking_lines(id),
    product_id      uuid REFERENCES products(id),
    cargo_lot_id    uuid REFERENCES cargo_lots(id),
    cargo_vehicle_id uuid REFERENCES cargo_vehicles(id),
    owner_company_id uuid REFERENCES companies(id),
    quantity        numeric(12,3),
    uom             text CHECK (uom IN ('t','kg','m3','l','un','teu')),
    weight_kg       numeric(10,1) NOT NULL DEFAULT 0, -- peso da carga (sem tara)
    equipment_id    uuid REFERENCES equipment(id),    -- reach stacker, bica, braço
    meter_ticket_id uuid REFERENCES meter_tickets(id),
    nfe_keys        varchar(44)[] NOT NULL DEFAULT '{}',
    direction       text NOT NULL CHECK (direction IN ('load','unload')),
    status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','done','cancelled')),
    started_at      timestamptz,
    finished_at     timestamptz,
    CHECK (load_kind <> 'container' OR container_number IS NOT NULL)
);
CREATE INDEX ix_wagon_loads_tw ON wagon_loads (train_wagon_id);
CREATE INDEX ix_wagon_loads_container ON wagon_loads (container_number);

CREATE TABLE wagon_seals (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    train_wagon_id  uuid NOT NULL REFERENCES train_wagons(id) ON DELETE CASCADE,
    seal_number     text NOT NULL,
    location        text,                             -- escotilha 1, válvula de descarga, porta …
    applied_by      uuid REFERENCES users(id),
    applied_at      timestamptz NOT NULL DEFAULT now(),
    verified_at_destination boolean
);

CREATE TABLE wagon_inspections (                  -- inspeção de chegada / antes da partida
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    train_wagon_id  uuid NOT NULL REFERENCES train_wagons(id) ON DELETE CASCADE,
    stage           text NOT NULL CHECK (stage IN ('arrival','pre_loading','pre_departure')),
    items           jsonb NOT NULL,                   -- engates, freios, twistlocks, escotilhas, válvulas
    passed          boolean NOT NULL,
    inspector_id    uuid REFERENCES users(id),
    inspected_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE damage_reports ADD COLUMN wagon_id uuid REFERENCES wagons(id);

CREATE TABLE rail_documents (                     -- CT-e por vagão, MDF-e por composição, romaneios
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    train_id        uuid NOT NULL REFERENCES trains(id),
    train_wagon_id  uuid REFERENCES train_wagons(id),
    doc_type        text NOT NULL CHECK (doc_type IN ('CTE','MDFE','NFE','ROMANEIO','TERMO_AVARIA')),
    number          text,
    access_key      varchar(44),                      -- chave de acesso SEFAZ
    status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','authorized','cancelled','closed','rejected')),
    issued_at       timestamptz,
    xml_url         text,
    pdf_url         text,
    CHECK (doc_type <> 'CTE' OR train_wagon_id IS NOT NULL)
);
CREATE UNIQUE INDEX ux_rail_doc_key ON rail_documents (access_key) WHERE access_key IS NOT NULL;

-- =====================================================================
-- 4. LIGAÇÕES COM ESTOQUE, PÁTIO, PESAGEM E MEDIÇÃO
--    (um vagão pode substituir o caminhão nesses registros)
-- =====================================================================

ALTER TABLE stock_movements    ADD COLUMN train_wagon_id uuid REFERENCES train_wagons(id);
ALTER TABLE yard_inventory     ADD COLUMN in_train_wagon_id  uuid REFERENCES train_wagons(id),
                               ADD COLUMN out_train_wagon_id uuid REFERENCES train_wagons(id);

ALTER TABLE weighbridge_tickets ALTER COLUMN truck_visit_id DROP NOT NULL,
                                ADD COLUMN train_wagon_id uuid REFERENCES train_wagons(id),
                                ADD CONSTRAINT weighbridge_vehicle_check CHECK (num_nonnulls(truck_visit_id, train_wagon_id) = 1);

ALTER TABLE meter_tickets       ALTER COLUMN truck_visit_id DROP NOT NULL,
                                ADD COLUMN train_wagon_id uuid REFERENCES train_wagons(id),
                                ADD CONSTRAINT meter_vehicle_check CHECK (num_nonnulls(truck_visit_id, train_wagon_id) = 1);

-- =====================================================================
-- 5. VISÕES PARA A TELA
-- =====================================================================

-- Situação de cada vagão na composição, com peso bruto
CREATE VIEW v_train_wagon_status AS
SELECT  tw.tenant_id, tw.train_id, tw.id AS train_wagon_id, tw.position, w.number AS wagon_number,
        wt.category, tw.status, rt.code AS track_code,
        w.tare_t,
        round(COALESCE(sum(wl.weight_kg) FILTER (WHERE wl.status <> 'cancelled'), 0) / 1000.0, 1) AS cargo_t,
        round(w.tare_t + COALESCE(sum(wl.weight_kg) FILTER (WHERE wl.status <> 'cancelled'), 0) / 1000.0, 1) AS gross_t,
        COALESCE(w.max_gross_t, wt.max_gross_t) AS max_gross_t,
        count(wl.id) FILTER (WHERE wl.load_kind = 'container' AND wl.status <> 'cancelled') AS containers,
        (SELECT count(*) FROM wagon_seals ws WHERE ws.train_wagon_id = tw.id) AS seals
FROM    train_wagons tw
JOIN    wagons w       ON w.id = tw.wagon_id
JOIN    wagon_types wt ON wt.id = w.wagon_type_id
LEFT JOIN rail_tracks rt ON rt.id = tw.track_id
LEFT JOIN wagon_loads wl ON wl.train_wagon_id = tw.id
GROUP BY tw.id, w.id, wt.id, rt.code;

-- Resumo da composição: pronta para partir?
CREATE VIEW v_train_summary AS
SELECT  t.tenant_id, t.id AS train_id, t.train_code, t.direction, t.status, t.scheduled_at, t.max_gross_t,
        count(v.train_wagon_id) FILTER (WHERE v.status <> 'detached')                   AS wagons,
        count(v.train_wagon_id) FILTER (WHERE v.status = 'sealed')                      AS sealed,
        count(v.train_wagon_id) FILTER (WHERE v.status = 'damaged')                     AS damaged,
        COALESCE(sum(v.gross_t) FILTER (WHERE v.status <> 'detached'), 0)               AS gross_t,
        count(v.train_wagon_id) FILTER (WHERE v.gross_t > v.max_gross_t)                AS overweight_wagons,
        (t.direction = 'outbound'
         AND count(v.train_wagon_id) FILTER (WHERE v.status <> 'detached') > 0
         AND count(v.train_wagon_id) FILTER (WHERE v.status NOT IN ('sealed','detached')) = 0
         AND COALESCE(sum(v.gross_t) FILTER (WHERE v.status <> 'detached'), 0) <= COALESCE(t.max_gross_t, 'infinity')
         AND count(v.train_wagon_id) FILTER (WHERE v.gross_t > v.max_gross_t) = 0)      AS ready_to_depart
FROM    trains t
LEFT JOIN v_train_wagon_status v ON v.train_id = t.id
GROUP BY t.id;

-- =====================================================================
-- 6. RLS NAS TABELAS NOVAS
-- =====================================================================

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = r.table_name AND policyname = 'tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'')::uuid)', r.table_name);
    END IF;
  END LOOP;
END $$;

COMMIT;
