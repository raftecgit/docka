-- =====================================================================
--  Migração 002 – Multicarga
--  Aplica-se sobre agendamento_schema.sql (001).
--  Acrescenta: navios e bookings, posições e estoque genéricos,
--  armazém/CFS, veículos (Ro-Ro), granéis líquidos e granéis sólidos.
--  PostgreSQL 16+. Tudo multi-tenant (tenant_id).
-- =====================================================================

BEGIN;

-- =====================================================================
-- 0. AJUSTES NAS TABELAS EXISTENTES
-- =====================================================================

ALTER TABLE facilities DROP CONSTRAINT IF EXISTS facilities_facility_type_check;
ALTER TABLE facilities ADD CONSTRAINT facilities_facility_type_check CHECK (facility_type IN
    ('container_terminal','container_depot','breakbulk_terminal','bonded_warehouse','port_rail_terminal',
     'liquid_bulk_terminal','dry_bulk_terminal','roro_terminal','multipurpose_terminal'));

ALTER TABLE facility_areas DROP CONSTRAINT IF EXISTS facility_areas_area_type_check;
ALTER TABLE facility_areas ADD CONSTRAINT facility_areas_area_type_check CHECK (area_type IN
    ('gate_in','gate_out','pre_gate','dock','yard_block','scale','parking','customs_inspection','staging',
     'warehouse','cold_room','imo_area',                       -- armazém / CFS
     'ramp','vehicle_yard','heavy_yard',                       -- veículos
     'loading_bay','tank_farm',                                -- granel líquido
     'dumper_station','silo_farm','loadout_station'));         -- granel sólido

ALTER TABLE operation_types DROP CONSTRAINT IF EXISTS operation_types_cargo_kind_check;
ALTER TABLE operation_types ADD CONSTRAINT operation_types_cargo_kind_check CHECK (cargo_kind IN
    ('container','breakbulk','general_cargo','bulk','vehicle','liquid_bulk','dry_bulk'));

ALTER TABLE trailers DROP CONSTRAINT IF EXISTS trailers_trailer_type_check;
ALTER TABLE trailers ADD CONSTRAINT trailers_trailer_type_check CHECK (trailer_type IN
    ('chassis_20','chassis_40','extendable','flatbed','sider','bitrem','other',
     'tank','grain_hopper','grain_bulk','car_carrier','lowboy'));

-- =====================================================================
-- 1. CADASTROS DE REFERÊNCIA
-- =====================================================================

CREATE TABLE ports (                              -- UN/LOCODE
    unlocode        varchar(5) PRIMARY KEY,           -- NLRTM, USHOU …
    name            text NOT NULL,
    country_code    char(2) NOT NULL
);

CREATE TABLE products (                           -- combustíveis, grãos, farelo etc.
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    code            text NOT NULL,                    -- DIESEL_S10, SOJA, MILHO …
    name            text NOT NULL,
    cargo_kind      text NOT NULL CHECK (cargo_kind IN ('liquid_bulk','dry_bulk','breakbulk','vehicle','general_cargo')),
    default_uom     text NOT NULL CHECK (default_uom IN ('t','kg','m3','l','un','vol')),
    ncm             varchar(8),
    density_20c     numeric(6,4),                     -- g/cm³ (líquidos)
    un_number       varchar(4),                       -- ONU (perigosos)
    hazard_class    text,
    active          boolean NOT NULL DEFAULT true,
    UNIQUE (tenant_id, code)
);

CREATE TABLE quality_specs (                      -- limites de classificação por produto (e por contrato, se houver)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    product_id      uuid NOT NULL REFERENCES products(id),
    company_id      uuid REFERENCES companies(id),    -- null = padrão do terminal
    parameter       text NOT NULL,                    -- moisture, impurity, damaged, broken …
    max_value       numeric(6,2) NOT NULL,
    discount_rule   jsonb,                            -- ex.: {"per_point_pct":1.5,"action_above":"dry"}
    valid_from      date NOT NULL DEFAULT current_date,
    valid_to        date
);

CREATE TABLE vehicle_certificates (               -- CIPP, CIV, CRLV, ANTT, cronotacógrafo
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    vehicle_id      uuid REFERENCES vehicles(id),
    trailer_id      uuid REFERENCES trailers(id),
    cert_type       text NOT NULL CHECK (cert_type IN ('CIPP','CIV','CRLV','ANTT','TACHOGRAPH','OTHER')),
    number          text,
    valid_until     date NOT NULL,
    file_url        text,
    CHECK (num_nonnulls(vehicle_id, trailer_id) = 1)
);

CREATE TABLE trailer_compartments (               -- compartimentos de caminhão-tanque ou graneleiro
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    trailer_id      uuid NOT NULL REFERENCES trailers(id) ON DELETE CASCADE,
    compartment_no  smallint NOT NULL,
    capacity        numeric(10,3) NOT NULL,
    uom             text NOT NULL DEFAULT 'm3' CHECK (uom IN ('m3','l','t')),
    UNIQUE (trailer_id, compartment_no)
);

-- =====================================================================
-- 2. NAVIOS, VIAGENS E BOOKINGS (tela Navios e bookings)
-- =====================================================================

CREATE TABLE vessels (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    imo_number      varchar(7),
    name            text NOT NULL,
    vessel_type     text CHECK (vessel_type IN ('container','roro','pctc','bulk','tanker','general','multipurpose')),
    flag            char(2),
    loa_m           numeric(6,2),
    UNIQUE (tenant_id, imo_number)
);

CREATE TABLE vessel_visits (                      -- escala: navio + viagem no terminal
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    vessel_id       uuid NOT NULL REFERENCES vessels(id),
    shipping_line_id uuid REFERENCES companies(id),
    voyage_in       text,
    voyage_out      text NOT NULL,
    service         text,
    berth_area_id   uuid REFERENCES facility_areas(id),
    eta             timestamptz,
    etb             timestamptz,
    etd             timestamptz,
    gate_open_at    timestamptz,                      -- abertura do recebimento
    cargo_cutoff_at timestamptz,                      -- deadline de carga
    vgm_cutoff_at   timestamptz,
    doc_cutoff_at   timestamptz,                      -- draft
    status          text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','receiving','closed','berthed','departed','cancelled')),
    tos_ref         text,
    UNIQUE (facility_id, vessel_id, voyage_out)
);

CREATE TABLE bookings (                           -- reserva de exportação (vinda do COPARN ou manual)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    vessel_visit_id uuid NOT NULL REFERENCES vessel_visits(id),
    shipping_line_id uuid REFERENCES companies(id),
    booking_number  text NOT NULL,
    shipper_company_id uuid REFERENCES companies(id),
    shipper_name    text,                             -- quando o exportador não é cadastrado
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','closed')),
    source          text NOT NULL DEFAULT 'edi' CHECK (source IN ('edi','api','manual')),
    last_edi_message_id uuid REFERENCES integration_messages(id),
    last_edi_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, shipping_line_id, booking_number)
);

CREATE TABLE booking_lines (                      -- quantidade por tipo e porto de descarga
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    booking_id      uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    pod_unlocode    varchar(5) NOT NULL REFERENCES ports(unlocode),
    iso_type        varchar(4),                       -- 22G1, 45G1, 45R1 … (null p/ veículos e carga geral)
    cargo_kind      text NOT NULL DEFAULT 'container' CHECK (cargo_kind IN ('container','vehicle','breakbulk')),
    quantity        int NOT NULL CHECK (quantity >= 0),
    is_reefer       boolean NOT NULL DEFAULT false,
    is_dangerous    boolean NOT NULL DEFAULT false,
    imo_class       text,
    commodity       text
);
CREATE INDEX ix_booking_lines_booking ON booking_lines (booking_id);

-- Ligações do agendamento com os novos cadastros
ALTER TABLE appointment_items
    ADD COLUMN item_kind text NOT NULL DEFAULT 'container'
        CHECK (item_kind IN ('container','cargo_lot','vehicle','liquid_bulk','dry_bulk','empty_container')),
    ADD COLUMN vessel_visit_id uuid REFERENCES vessel_visits(id),
    ADD COLUMN booking_line_id uuid REFERENCES booking_lines(id),
    ADD COLUMN product_id      uuid REFERENCES products(id),
    ADD COLUMN planned_qty     numeric(14,3),
    ADD COLUMN uom             text CHECK (uom IN ('t','kg','m3','l','un','vol')),
    ADD COLUMN vin             varchar(17);
CREATE INDEX ix_items_booking_line ON appointment_items (booking_line_id);

-- =====================================================================
-- 3. POSIÇÕES, EQUIPAMENTOS E ESTOQUE GENÉRICOS
--    Uma única estrutura para: vaga de pátio, endereço de armazém,
--    fila de veículos, posição de pesados, silo, tanque, moega, tulha.
-- =====================================================================

CREATE TABLE storage_units (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),
    parent_id       uuid REFERENCES storage_units(id),    -- ex.: rua → posição; fila → vaga
    code            text NOT NULL,                        -- W-B05, RUA-C-01, L04, H1-2, SA-03, TQ-01, M1, TU-01
    unit_type       text NOT NULL CHECK (unit_type IN
                    ('yard_slot','warehouse_location','cold_room_location','vehicle_lane','vehicle_slot','heavy_spot',
                     'tank','silo','hopper','loadout_bin','gravity_bin')),
    capacity        numeric(14,3),                        -- na unidade abaixo
    uom             text CHECK (uom IN ('t','m3','un','teu','m2','pallet')),
    product_id      uuid REFERENCES products(id),         -- produto dedicado (tanques, silos)
    reserved_for    jsonb,                                -- ex.: {"vessel_visit_id":"…","pod":"BEZEE","flow":"export"}
    max_length_m    numeric(5,2),                         -- posições de pesados
    max_weight_t    numeric(7,2),
    high_level_pct  numeric(5,2),                         -- alarmes de nível (tanque/silo)
    low_level_pct   numeric(5,2),
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','cleaning','blocked','inactive')),
    status_reason   text,
    attrs           jsonb NOT NULL DEFAULT '{}',
    UNIQUE (facility_id, code)
);
CREATE INDEX ix_storage_units_type ON storage_units (facility_id, unit_type);

CREATE TABLE equipment (                          -- tombador, skid, bica, rampa, balança, empilhadeira …
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),   -- baia, doca, estação
    code            text NOT NULL,                        -- T1, SK-01, SE-01, R2, P1, BAL-01, E-04
    equipment_type  text NOT NULL CHECK (equipment_type IN
                    ('truck_dumper','meter_skid','loading_arm','telescopic_spout','gravity_chute',
                     'vehicle_ramp','lowboy_ramp','weighbridge','forklift','reach_stacker','conveyor','dock_leveler')),
    mode            text CHECK (mode IN ('load','unload','both')),
    product_id      uuid REFERENCES products(id),         -- skid/bica dedicados a um produto
    source_unit_id  uuid REFERENCES storage_units(id),    -- de onde sai (tanque → skid; silo → bica)
    target_unit_id  uuid REFERENCES storage_units(id),    -- para onde vai (tombador → moega → silo)
    nominal_rate    numeric(10,2),                        -- t/h ou L/min
    rate_uom        text,
    status          text NOT NULL DEFAULT 'available' CHECK (status IN ('available','in_use','maintenance','blocked')),
    status_reason   text,
    tos_ref         text,
    attrs           jsonb NOT NULL DEFAULT '{}',
    UNIQUE (facility_id, code)
);

CREATE TABLE equipment_events (                   -- histórico de status e manutenção
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    equipment_id    uuid NOT NULL REFERENCES equipment(id),
    status          text NOT NULL,
    reason          text,
    occurred_at     timestamptz NOT NULL DEFAULT now(),
    user_id         uuid REFERENCES users(id)
);

CREATE TABLE interlock_events (                   -- sinais de segurança (aterramento, overfill, válvula de emergência)
    id              bigserial,
    tenant_id       uuid NOT NULL,
    equipment_id    uuid NOT NULL REFERENCES equipment(id),
    truck_visit_id  uuid REFERENCES truck_visits(id),
    signal          text NOT NULL CHECK (signal IN ('grounding','overfill','emergency_valve','arm_connected','esd','gas_detector')),
    ok              boolean NOT NULL,
    occurred_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (equipment_id, occurred_at, id)
);
-- SELECT create_hypertable('interlock_events', 'occurred_at');

CREATE TABLE storage_measurements (               -- radar de nível, termometria, medição manual
    tenant_id       uuid NOT NULL,
    storage_unit_id uuid NOT NULL REFERENCES storage_units(id),
    measured_at     timestamptz NOT NULL,
    source          text NOT NULL CHECK (source IN ('radar','servo','manual','thermometry','load_cell')),
    level_mm        int,
    quantity_obs    numeric(14,3),                    -- volume/peso observado
    quantity_20c    numeric(14,3),                    -- volume a 20 °C (líquidos)
    temperature_c   numeric(5,2),                     -- líquido: média; silo: máxima dos cabos
    density         numeric(6,4),
    moisture_pct    numeric(5,2),
    PRIMARY KEY (storage_unit_id, measured_at)
);
-- SELECT create_hypertable('storage_measurements', 'measured_at');

-- =====================================================================
-- 4. ARMAZÉM, CFS E PÁTIO DE CONTÊINERES (tela Armazém)
-- =====================================================================

CREATE TABLE yard_inventory (                     -- contêiner fisicamente no pátio
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    container_number varchar(11) NOT NULL,
    iso_type        varchar(4),
    is_full         boolean NOT NULL,
    storage_unit_id uuid REFERENCES storage_units(id),
    status          text NOT NULL CHECK (status IN
                    ('import_full','awaiting_unstuff','unstuffed_empty','empty_for_stuffing','stuffed_awaiting_ship',
                     'export_full','customs_hold','empty_available','in_operation')),
    booking_line_id uuid REFERENCES booking_lines(id),
    vessel_visit_id uuid REFERENCES vessel_visits(id),
    bl_number       text,
    seal_number     text,
    gross_weight_kg numeric(10,1),
    vgm_kg          numeric(10,1),
    in_truck_visit_id  uuid REFERENCES truck_visits(id),
    out_truck_visit_id uuid REFERENCES truck_visits(id),
    arrived_at      timestamptz NOT NULL DEFAULT now(),
    departed_at     timestamptz,
    tos_unit_ref    text
);
CREATE UNIQUE INDEX ux_yard_active ON yard_inventory (facility_id, container_number) WHERE departed_at IS NULL;
CREATE INDEX ix_yard_booking ON yard_inventory (booking_line_id);

CREATE TABLE cargo_lots (                         -- carga solta / CFS
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    lot_number      text NOT NULL,
    client_company_id uuid REFERENCES companies(id),
    customs_doc_type text CHECK (customs_doc_type IN ('DI','DUIMP','DUE','DTA','DTC','NF','none')),
    customs_doc_number text,
    description     text NOT NULL,
    packaging       text,                             -- caixas, paletes, sacas, volumes
    packages_total  int NOT NULL,
    packages_on_hand int NOT NULL DEFAULT 0,
    gross_weight_kg numeric(12,2),
    volume_m3       numeric(10,3),
    is_dangerous    boolean NOT NULL DEFAULT false,
    imo_class       text,
    needs_cold      boolean NOT NULL DEFAULT false,
    storage_unit_id uuid REFERENCES storage_units(id),    -- endereço principal
    origin_container varchar(11),                         -- desova de origem
    status          text NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','stored','partially_out','out','held')),
    hold_reason     text,
    received_at     timestamptz,
    UNIQUE (facility_id, lot_number)
);

CREATE TABLE warehouse_jobs (                     -- entrega, retirada, ova, desova
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    job_number      text NOT NULL,
    job_type        text NOT NULL CHECK (job_type IN ('receive','deliver','stuff','unstuff','transfer','inspection')),
    scheduled_at    timestamptz NOT NULL,
    appointment_id  uuid REFERENCES appointments(id),     -- caminhão de entrega/retirada
    yard_inventory_id uuid REFERENCES yard_inventory(id), -- contêiner de ova/desova
    dock_area_id    uuid REFERENCES facility_areas(id),   -- doca
    client_company_id uuid REFERENCES companies(id),
    team            text,
    qty_planned     numeric(12,2) NOT NULL,
    qty_done        numeric(12,2) NOT NULL DEFAULT 0,
    uom             text NOT NULL DEFAULT 'vol' CHECK (uom IN ('vol','pallet','kg','t','un')),
    status          text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','assigned','in_progress','done','cancelled','blocked')),
    block_reason    text,
    started_at      timestamptz,
    finished_at     timestamptz,
    UNIQUE (facility_id, job_number)
);
CREATE INDEX ix_wjobs_day ON warehouse_jobs (facility_id, scheduled_at);

CREATE TABLE warehouse_job_lots (
    job_id          uuid NOT NULL REFERENCES warehouse_jobs(id) ON DELETE CASCADE,
    cargo_lot_id    uuid NOT NULL REFERENCES cargo_lots(id),
    qty_planned     numeric(12,2) NOT NULL,
    qty_done        numeric(12,2) NOT NULL DEFAULT 0,
    PRIMARY KEY (job_id, cargo_lot_id)
);

CREATE TABLE warehouse_job_resources (            -- empilhadeiras e pessoas alocadas
    job_id          uuid NOT NULL REFERENCES warehouse_jobs(id) ON DELETE CASCADE,
    equipment_id    uuid REFERENCES equipment(id),
    user_id         uuid REFERENCES users(id),
    CHECK (num_nonnulls(equipment_id, user_id) = 1)
);

-- =====================================================================
-- 5. VEÍCULOS – RO-RO E CEGONHAS (tela Veículos)
-- =====================================================================

CREATE TABLE cargo_vehicles (                     -- o veículo como carga (não o caminhão que o transporta)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    vin             varchar(17) NOT NULL,
    brand           text,
    model           text,
    color           text,
    category        text NOT NULL CHECK (category IN ('light','van','truck','bus','tractor','harvester','sprayer','construction','other_heavy')),
    length_m        numeric(5,2),
    width_m         numeric(4,2),
    height_m        numeric(4,2),
    weight_t        numeric(7,2),
    owner_company_id uuid REFERENCES companies(id),
    flow            text NOT NULL CHECK (flow IN ('export','import','transshipment')),
    vessel_visit_id uuid REFERENCES vessel_visits(id),
    booking_line_id uuid REFERENCES booking_lines(id),
    pod_unlocode    varchar(5) REFERENCES ports(unlocode),
    customs_doc_number text,
    customs_released boolean NOT NULL DEFAULT false,
    storage_unit_id uuid REFERENCES storage_units(id),    -- fila/vaga (leves) ou posição (pesados)
    status          text NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','in_yard','held','loaded_on_vessel','discharged','on_carrier','delivered')),
    arrived_at      timestamptz,
    departed_at     timestamptz,
    UNIQUE (tenant_id, vin)
);
CREATE INDEX ix_cargo_vehicles_slot ON cargo_vehicles (storage_unit_id);

CREATE TABLE carrier_load_items (                 -- chassis de cada cegonha/prancha
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    appointment_id  uuid REFERENCES appointments(id),
    truck_visit_id  uuid REFERENCES truck_visits(id),
    cargo_vehicle_id uuid NOT NULL REFERENCES cargo_vehicles(id),
    direction       text NOT NULL CHECK (direction IN ('unload','load')),   -- descarga (exportação) / carga (retirada)
    deck_position   text,                                 -- posição na cegonha (ex.: superior 3)
    ramp_equipment_id uuid REFERENCES equipment(id),
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','damaged','refused')),
    scanned_at      timestamptz,
    scanned_by      uuid REFERENCES users(id),
    UNIQUE (truck_visit_id, cargo_vehicle_id)
);

CREATE TABLE damage_reports (                     -- avarias de contêiner, veículo ou lote
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    entity_type     text NOT NULL CHECK (entity_type IN ('container','vehicle','cargo_lot','truck')),
    container_number varchar(11),
    cargo_vehicle_id uuid REFERENCES cargo_vehicles(id),
    cargo_lot_id    uuid REFERENCES cargo_lots(id),
    truck_visit_id  uuid REFERENCES truck_visits(id),
    location_on_unit text,                            -- porta, teto, para-choque dianteiro …
    damage_type     text NOT NULL,                    -- amassado, risco, furo, quebra …
    severity        text NOT NULL CHECK (severity IN ('minor','major','critical')),
    photo_urls      text[] NOT NULL DEFAULT '{}',
    notes           text,
    reported_by     uuid REFERENCES users(id),
    reported_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(container_number, cargo_vehicle_id, cargo_lot_id) >= 1 OR entity_type = 'truck')
);

-- =====================================================================
-- 6. GRANÉIS LÍQUIDOS (tela Granéis líquidos)
-- =====================================================================

CREATE TABLE safety_checklists (                  -- check-list por visita (líquido, sólido, IMO…)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    truck_visit_id  uuid NOT NULL REFERENCES truck_visits(id),
    checklist_type  text NOT NULL CHECK (checklist_type IN ('liquid_bulk','dry_bulk','imo','vehicle','general')),
    items           jsonb NOT NULL,                   -- [{"item":"CIPP","ok":true,"detail":"válido até …"}]
    passed          boolean NOT NULL,
    checked_by      uuid REFERENCES users(id),
    checked_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meter_tickets (                      -- ticket de medição do skid, por compartimento
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    ticket_number   text NOT NULL,
    equipment_id    uuid NOT NULL REFERENCES equipment(id),     -- skid
    truck_visit_id  uuid NOT NULL REFERENCES truck_visits(id),
    appointment_item_id uuid REFERENCES appointment_items(id),
    product_id      uuid NOT NULL REFERENCES products(id),
    direction       text NOT NULL CHECK (direction IN ('load','unload')),
    compartment_no  smallint,
    preset_l        numeric(12,1),                    -- volume programado
    gross_volume_l  numeric(12,1),                    -- volume ambiente medido
    temperature_c   numeric(5,2),
    density_obs     numeric(6,4),
    density_20c     numeric(6,4),
    volume_20c_l    numeric(12,1),
    mass_kg         numeric(12,1),
    totalizer_start numeric(14,1),
    totalizer_end   numeric(14,1),
    seal_numbers    text[] NOT NULL DEFAULT '{}',
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','voided')),
    started_at      timestamptz,
    ended_at        timestamptz,
    UNIQUE (facility_id, ticket_number)
);

-- =====================================================================
-- 7. GRANÉIS SÓLIDOS E PESAGEM (tela Granéis sólidos; vale também p/ VGM e líquidos)
-- =====================================================================

CREATE TABLE weighbridge_tickets (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    ticket_number   text NOT NULL,
    truck_visit_id  uuid NOT NULL REFERENCES truck_visits(id),
    product_id      uuid REFERENCES products(id),
    first_scale_id  uuid REFERENCES equipment(id),
    second_scale_id uuid REFERENCES equipment(id),
    first_weight_kg  numeric(10,1),                   -- entrada
    first_weighed_at timestamptz,
    second_weight_kg numeric(10,1),                   -- saída
    second_weighed_at timestamptz,
    net_kg          numeric(10,1) GENERATED ALWAYS AS (abs(second_weight_kg - first_weight_kg)) STORED,
    invoice_kg      numeric(10,1),                    -- peso da NF-e
    discount_kg     numeric(10,1) NOT NULL DEFAULT 0, -- desconto de classificação
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','voided')),
    operator_id     uuid REFERENCES users(id),
    UNIQUE (facility_id, ticket_number)
);

CREATE TABLE quality_samples (                    -- laudo de classificação (calador / laboratório)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    truck_visit_id  uuid NOT NULL REFERENCES truck_visits(id),
    appointment_item_id uuid REFERENCES appointment_items(id),
    product_id      uuid NOT NULL REFERENCES products(id),
    sampled_at      timestamptz NOT NULL,
    method          text,                             -- calador pneumático, manual
    moisture_pct    numeric(5,2),
    impurity_pct    numeric(5,2),
    damaged_pct     numeric(5,2),
    broken_pct      numeric(5,2),
    other_results   jsonb,
    within_spec     boolean NOT NULL,
    discount_pct    numeric(5,2) NOT NULL DEFAULT 0,
    decision        text NOT NULL CHECK (decision IN ('accept','accept_with_discount','send_to_dryer','reject')),
    analyst_id      uuid REFERENCES users(id),
    report_url      text
);

-- =====================================================================
-- 8. MOVIMENTOS DE ESTOQUE (razão único para silos, tanques, lotes, vagas)
-- =====================================================================

CREATE TABLE stock_movements (
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    storage_unit_id uuid NOT NULL REFERENCES storage_units(id),
    product_id      uuid REFERENCES products(id),
    cargo_lot_id    uuid REFERENCES cargo_lots(id),
    owner_company_id uuid REFERENCES companies(id),       -- estoque de terceiros (armazém geral)
    movement_type   text NOT NULL CHECK (movement_type IN ('receipt','dispatch','transfer_in','transfer_out','adjustment','loss','drying_shrink')),
    quantity        numeric(14,3) NOT NULL CHECK (quantity > 0),
    uom             text NOT NULL CHECK (uom IN ('t','kg','m3','l','un','vol','pallet')),
    quantity_20c    numeric(14,3),                    -- líquidos
    truck_visit_id  uuid REFERENCES truck_visits(id),
    warehouse_job_id uuid REFERENCES warehouse_jobs(id),
    equipment_id    uuid REFERENCES equipment(id),
    meter_ticket_id uuid REFERENCES meter_tickets(id),
    weighbridge_ticket_id uuid REFERENCES weighbridge_tickets(id),
    transfer_group  uuid,                             -- liga as duas pontas de uma transferência
    notes           text,
    created_by      uuid REFERENCES users(id),
    occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_stock_unit ON stock_movements (storage_unit_id, occurred_at);

-- =====================================================================
-- 9. VISÕES PARA AS TELAS
-- =====================================================================

-- Saldo de cada silo, tanque, tulha, lote ou posição
-- Ajuste positivo: movement_type 'adjustment' com notes; para ajuste negativo use 'loss'.
CREATE VIEW v_storage_balance AS
SELECT  b.*, round(100 * b.balance / NULLIF(b.capacity, 0), 1) AS fill_pct
FROM (
    SELECT  su.tenant_id, su.facility_id, su.id AS storage_unit_id, su.code, su.unit_type,
            su.capacity, su.uom, su.product_id,
            COALESCE(sum(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment')
                              THEN m.quantity ELSE -m.quantity END), 0) AS balance
    FROM    storage_units su
    LEFT JOIN stock_movements m ON m.storage_unit_id = su.id
    GROUP BY su.id
) b;

-- Booking × recebido no gate, por navio / porto de descarga / tipo
CREATE VIEW v_booking_receipt AS
SELECT  b.tenant_id, b.vessel_visit_id, bl.pod_unlocode, bl.iso_type,
        b.booking_number, b.status AS booking_status,
        bl.quantity                                                  AS booked,
        count(DISTINCT y.id)                                         AS received,
        GREATEST(bl.quantity - count(DISTINCT y.id), 0)              AS missing,
        count(DISTINCT ai.id) FILTER (WHERE a.status IN ('confirmed','en_route','arrived')) AS scheduled
FROM    bookings b
JOIN    booking_lines bl ON bl.booking_id = b.id
LEFT JOIN yard_inventory y   ON y.booking_line_id = bl.id
LEFT JOIN appointment_items ai ON ai.booking_line_id = bl.id
LEFT JOIN appointments a       ON a.id = ai.appointment_id
GROUP BY b.tenant_id, b.vessel_visit_id, bl.pod_unlocode, bl.iso_type, b.booking_number, b.status, bl.id, bl.quantity;

-- Ocupação das filas e posições de veículos
CREATE VIEW v_vehicle_slots AS
SELECT  su.tenant_id, su.facility_id, su.id AS storage_unit_id, su.code, su.unit_type, su.capacity, su.reserved_for,
        count(cv.id) FILTER (WHERE cv.status IN ('in_yard','held','discharged')) AS occupied
FROM    storage_units su
LEFT JOIN cargo_vehicles cv ON cv.storage_unit_id = su.id
WHERE   su.unit_type IN ('vehicle_lane','vehicle_slot','heavy_spot')
GROUP BY su.id;

-- =====================================================================
-- 10. ISOLAMENTO MULTI-TENANT (RLS) EM TODAS AS TABELAS COM tenant_id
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
