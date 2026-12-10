-- =====================================================================
-- 030 · Ro-Ro / Terminal de Veículos (TEV) — fundação (R0)
--   • VIN com validação ISO 3779 e tabela WMI → marca
--   • veículo como registro mestre (cargo_vehicles ampliado) e
--     histórico de eventos imutável (vehicle_events, append-only)
--   • pátio em Parque › Zona › Bloco › Faixa, com capacidade em CEU e metros
--   • bloqueios por VIN (aduaneiro, avaria, armador, financeiro, polícia)
-- =====================================================================
BEGIN;

-- ---------------------------------------------------------------------
-- Fabricantes pelo WMI (3 primeiros caracteres do VIN). Catálogo global.
-- ---------------------------------------------------------------------
CREATE TABLE vin_wmi (
    wmi         varchar(3) PRIMARY KEY CHECK (wmi ~ '^[A-HJ-NPR-Z0-9]{3}$'),
    make        text NOT NULL,
    country     varchar(2),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON vin_wmi TO app_runtime, app_readonly;

INSERT INTO vin_wmi (wmi, make, country) VALUES
 ('9BW','Volkswagen','BR'), ('9BD','Fiat','BR'), ('9BG','Chevrolet','BR'), ('9BF','Ford','BR'), ('93H','Honda','BR'),
 ('9BR','Toyota','BR'), ('93Y','Renault','BR'), ('936','Peugeot','BR'), ('935','Citroën','BR'), ('94D','Nissan','BR'),
 ('9BH','Hyundai','BR'), ('93X','Mitsubishi','BR'), ('9BM','Mercedes-Benz','BR'), ('9BS','Scania','BR'), ('9BV','Volvo','BR'),
 ('988','Jeep','BR'), ('98R','Chery','BR'), ('9C6','Yamaha','BR'), ('9C2','Honda Motos','BR'), ('95P','JAC','BR'),
 ('8AF','Ford','AR'), ('8AJ','Toyota','AR'), ('8AD','Peugeot','AR'), ('8AG','Chevrolet','AR'), ('8AW','Volkswagen','AR'),
 ('3VW','Volkswagen','MX'), ('3N1','Nissan','MX'), ('3KP','Kia','MX'), ('3GN','Chevrolet','MX'),
 ('1HG','Honda','US'), ('1FT','Ford','US'), ('1GC','Chevrolet','US'), ('5YJ','Tesla','US'), ('4T1','Toyota','US'),
 ('JHM','Honda','JP'), ('JTD','Toyota','JP'), ('JTE','Toyota','JP'), ('JN1','Nissan','JP'), ('JMB','Mitsubishi','JP'), ('JF1','Subaru','JP'),
 ('KMH','Hyundai','KR'), ('KNA','Kia','KR'), ('KNM','Renault Samsung','KR'),
 ('LSV','SAIC Volkswagen','CN'), ('LFV','FAW-Volkswagen','CN'), ('LGX','BYD','CN'), ('LRW','Tesla','CN'), ('LVV','Chery','CN'), ('L6T','Geely','CN'), ('LNB','GWM','CN'),
 ('WVW','Volkswagen','DE'), ('WV1','Volkswagen Comerciais','DE'), ('WBA','BMW','DE'), ('WDD','Mercedes-Benz','DE'), ('WAU','Audi','DE'), ('WP0','Porsche','DE'),
 ('VF1','Renault','FR'), ('VF3','Peugeot','FR'), ('VF7','Citroën','FR'), ('ZFA','Fiat','IT'), ('ZAR','Alfa Romeo','IT'),
 ('YV1','Volvo','SE'), ('YS2','Scania','SE'), ('SAL','Land Rover','GB'), ('TMB','Škoda','CZ'), ('VSS','SEAT','ES')
ON CONFLICT (wmi) DO NOTHING;

-- portos usuais do Ro-Ro que ainda não estavam no cadastro
INSERT INTO ports (unlocode, name, country_code, name_i18n)
SELECT x.c, x.n, x.cc, jsonb_build_object('pt-BR', x.n, 'es', x.n, 'en', x.n) FROM (VALUES
 ('DEBRV','Bremerhaven','DE'), ('JPNGO','Nagoya','JP'), ('JPYOK','Yokohama','JP'), ('CNTXG','Tianjin','CN'),
 ('KRPTK','Pyeongtaek','KR'), ('AUMEL','Melbourne','AU'), ('NZAKL','Auckland','NZ'), ('MXLZC','Lázaro Cárdenas','MX')) x(c, n, cc)
ON CONFLICT (unlocode) DO NOTHING;

-- ---------------------------------------------------------------------
-- O veículo como carga: registro mestre por VIN
-- ---------------------------------------------------------------------
ALTER TABLE cargo_vehicles
    ADD COLUMN wmi                  varchar(3),
    ADD COLUMN plate                text,
    ADD COLUMN is_used              boolean NOT NULL DEFAULT false,
    ADD COLUMN unit_type            text CHECK (unit_type IN ('car','van','truck','bus','mafi','static','high_heavy')),
    ADD COLUMN ceu                  numeric(6,2),
    ADD COLUMN temp_id              boolean NOT NULL DEFAULT false,      -- carga sem VIN: identificador provisório
    ADD COLUMN pol_unlocode         varchar(5) REFERENCES ports(unlocode),
    ADD COLUMN via_unlocode         varchar(5) REFERENCES ports(unlocode),
    ADD COLUMN bl_booking           text,
    ADD COLUMN consignee_company_id uuid REFERENCES companies(id),
    ADD COLUMN shipper_company_id   uuid REFERENCES companies(id),
    ADD COLUMN shipping_line_id     uuid REFERENCES companies(id),
    ADD COLUMN free_days            smallint CHECK (free_days BETWEEN 0 AND 365),
    ADD COLUMN key_tag              text,
    ADD COLUMN key_location         text,
    ADD COLUMN key_count            smallint CHECK (key_count BETWEEN 0 AND 9),
    ADD COLUMN no_key               boolean NOT NULL DEFAULT false,
    ADD COLUMN cancelled_at         timestamptz,
    ADD COLUMN cancel_reason        text,
    ADD COLUMN created_at           timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN created_by           uuid REFERENCES users(id);

ALTER TABLE cargo_vehicles DROP CONSTRAINT cargo_vehicles_status_check;
ALTER TABLE cargo_vehicles ADD CONSTRAINT cargo_vehicles_status_check
    CHECK (status IN ('expected','in_yard','held','loaded_on_vessel','discharged','on_carrier','delivered','cancelled'));

-- O mesmo VIN pode voltar (novo aviso depois de cancelado, reexportação):
-- só um registro "vivo" por VIN.
ALTER TABLE cargo_vehicles DROP CONSTRAINT cargo_vehicles_tenant_id_vin_key;
CREATE UNIQUE INDEX ux_cargo_vehicles_live_vin ON cargo_vehicles (tenant_id, vin)
    WHERE status NOT IN ('delivered','loaded_on_vessel','cancelled');
CREATE INDEX ix_cargo_vehicles_vin ON cargo_vehicles (tenant_id, vin);
CREATE INDEX ix_cargo_vehicles_vin_tail ON cargo_vehicles (tenant_id, right(vin, 6));
CREATE INDEX ix_cargo_vehicles_visit ON cargo_vehicles (vessel_visit_id);

-- tipo de unidade (Ro-Ro) e categoria (tela antiga de veículos) andam juntos
CREATE OR REPLACE FUNCTION trg_cargo_vehicle_types() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.unit_type IS NULL THEN
        NEW.unit_type := CASE NEW.category WHEN 'light' THEN 'car' WHEN 'van' THEN 'van' WHEN 'truck' THEN 'truck'
                                           WHEN 'bus' THEN 'bus' ELSE 'high_heavy' END;
    END IF;
    IF NEW.category IS NULL THEN
        NEW.category := CASE NEW.unit_type WHEN 'car' THEN 'light' WHEN 'van' THEN 'van' WHEN 'truck' THEN 'truck'
                                           WHEN 'bus' THEN 'bus' ELSE 'other_heavy' END;
    END IF;
    IF NEW.wmi IS NULL AND NOT NEW.temp_id AND length(NEW.vin) = 17 THEN NEW.wmi := left(NEW.vin, 3); END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER cargo_vehicle_types BEFORE INSERT OR UPDATE OF category, unit_type ON cargo_vehicles
    FOR EACH ROW EXECUTE FUNCTION trg_cargo_vehicle_types();
UPDATE cargo_vehicles SET unit_type = NULL;          -- o gatilho preenche pelo category
ALTER TABLE cargo_vehicles ALTER COLUMN unit_type SET NOT NULL;

-- ---------------------------------------------------------------------
-- Histórico do veículo: só inclui, nunca altera nem apaga
-- ---------------------------------------------------------------------
CREATE TABLE vehicle_events (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    vehicle_id      uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    event_type      text NOT NULL CHECK (event_type IN ('advised','updated','cancelled','received','discharged','parked','moved',
                                                         'inspected','held','released','delivered','loaded','trouble','key')),
    occurred_at     timestamptz NOT NULL DEFAULT now(),
    recorded_at     timestamptz NOT NULL DEFAULT now(),
    user_id         uuid REFERENCES users(id),
    source          text NOT NULL DEFAULT 'web' CHECK (source IN ('web','mobile','import','edi','gate','system')),
    storage_unit_id uuid REFERENCES storage_units(id),
    from_unit_id    uuid REFERENCES storage_units(id),
    data            jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX ix_vehicle_events_vehicle ON vehicle_events (vehicle_id, occurred_at, id);
CREATE INDEX ix_vehicle_events_facility ON vehicle_events (facility_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION trg_vehicle_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- o seed de demonstração (e só ele) pode limpar os veículos que recria
    IF TG_OP = 'DELETE' AND current_setting('app.allow_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'vehicle_events é somente inclusão (%)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER vehicle_events_append_only BEFORE UPDATE OR DELETE ON vehicle_events
    FOR EACH ROW EXECUTE FUNCTION trg_vehicle_events_append_only();

-- ---------------------------------------------------------------------
-- Pátio Ro-Ro: Parque › Zona › Bloco › Faixa (storage_units encadeados)
-- ---------------------------------------------------------------------
ALTER TABLE storage_units DROP CONSTRAINT storage_units_unit_type_check;
ALTER TABLE storage_units ADD CONSTRAINT storage_units_unit_type_check
    CHECK (unit_type IN ('yard_slot','warehouse_location','cold_room_location','vehicle_lane','vehicle_slot','heavy_spot',
                         'tank','silo','hopper','loadout_bin','gravity_bin','vehicle_park','vehicle_zone','vehicle_block'));
ALTER TABLE storage_units
    ADD COLUMN ceu_capacity  numeric(7,1) CHECK (ceu_capacity > 0),
    ADD COLUMN lane_length_m numeric(6,1) CHECK (lane_length_m > 0),
    ADD COLUMN covered       boolean NOT NULL DEFAULT false,
    ADD COLUMN row_label     text,
    ADD COLUMN col_label     text,
    ADD COLUMN name          text;

-- ---------------------------------------------------------------------
-- Bloqueios por VIN
-- ---------------------------------------------------------------------
CREATE TABLE vehicle_holds (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants(id),
    vehicle_id          uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    hold_type           text NOT NULL CHECK (hold_type IN ('customs','damage','line','payment','police')),
    reason              text NOT NULL,
    applied_at          timestamptz NOT NULL DEFAULT now(),
    applied_by          uuid REFERENCES users(id),
    released_at         timestamptz,
    released_by         uuid REFERENCES users(id),
    release_doc_type    text CHECK (release_doc_type IN ('DI','DSI','DTA','DUIMP','DUE','PCI','other')),
    release_doc_number  text,
    release_notes       text,
    source              text NOT NULL DEFAULT 'web' CHECK (source IN ('web','import','edi','inspection','system'))
);
CREATE UNIQUE INDEX ux_vehicle_holds_active ON vehicle_holds (vehicle_id, hold_type) WHERE released_at IS NULL;
CREATE INDEX ix_vehicle_holds_vehicle ON vehicle_holds (vehicle_id);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['vehicle_events','vehicle_holds'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
REVOKE ALL ON vehicle_events FROM app_runtime;
GRANT SELECT, INSERT ON vehicle_events TO app_runtime;            -- sem UPDATE/DELETE: histórico imutável
GRANT SELECT, INSERT, UPDATE ON vehicle_holds TO app_runtime;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON vehicle_holds FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- Permissões e papéis
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.view', 'roro', 'Ro-Ro: consultar veículos, pátio e histórico',
  '{"pt-BR":"Ro-Ro: consultar veículos, pátio e histórico","es":"Ro-Ro: consultar vehículos, patio e historial","en":"Ro-Ro: view vehicles, yard and history"}'),
 ('roro.edit', 'roro', 'Ro-Ro: cadastrar, alterar, cancelar e movimentar veículos',
  '{"pt-BR":"Ro-Ro: cadastrar, alterar, cancelar e movimentar veículos","es":"Ro-Ro: registrar, modificar, cancelar y mover vehículos","en":"Ro-Ro: add, edit, cancel and move vehicles"}'),
 ('roro.yard', 'roro', 'Ro-Ro: estrutura do pátio (parques, zonas, blocos e faixas)',
  '{"pt-BR":"Ro-Ro: estrutura do pátio (parques, zonas, blocos e faixas)","es":"Ro-Ro: estructura del patio (parques, zonas, bloques y carriles)","en":"Ro-Ro: yard layout (parks, zones, blocks and lanes)"}'),
 ('roro.hold.customs', 'roro', 'Ro-Ro: aplicar e liberar bloqueio aduaneiro',
  '{"pt-BR":"Ro-Ro: aplicar e liberar bloqueio aduaneiro","es":"Ro-Ro: aplicar y liberar bloqueo aduanero","en":"Ro-Ro: apply and release customs holds"}'),
 ('roro.hold.damage', 'roro', 'Ro-Ro: aplicar e liberar bloqueio de avaria',
  '{"pt-BR":"Ro-Ro: aplicar e liberar bloqueio de avaria","es":"Ro-Ro: aplicar y liberar bloqueo por avería","en":"Ro-Ro: apply and release damage holds"}'),
 ('roro.hold.line', 'roro', 'Ro-Ro: aplicar e liberar bloqueio do armador',
  '{"pt-BR":"Ro-Ro: aplicar e liberar bloqueio do armador","es":"Ro-Ro: aplicar y liberar bloqueo de la naviera","en":"Ro-Ro: apply and release line holds"}'),
 ('roro.hold.payment', 'roro', 'Ro-Ro: aplicar e liberar bloqueio financeiro',
  '{"pt-BR":"Ro-Ro: aplicar e liberar bloqueio financeiro","es":"Ro-Ro: aplicar y liberar bloqueo financiero","en":"Ro-Ro: apply and release payment holds"}'),
 ('roro.hold.police', 'roro', 'Ro-Ro: aplicar e liberar bloqueio policial',
  '{"pt-BR":"Ro-Ro: aplicar e liberar bloqueio policial","es":"Ro-Ro: aplicar y liberar bloqueo policial","en":"Ro-Ro: apply and release police holds"}');

INSERT INTO roles (tenant_id, code, name, description, is_system, home_screen, name_i18n, description_i18n) VALUES
 (NULL, 'roro_supervisor', 'Supervisor Ro-Ro', 'Terminal de veículos: operação, pátio e bloqueios', true, 'RoRo',
  '{"pt-BR":"Supervisor Ro-Ro","es":"Supervisor Ro-Ro","en":"Ro-Ro supervisor"}',
  '{"pt-BR":"Terminal de veículos: operação, pátio e bloqueios","es":"Terminal de vehículos: operación, patio y bloqueos","en":"Vehicle terminal: operations, yard and holds"}'),
 (NULL, 'roro_clerk', 'Conferente Ro-Ro', 'Terminal de veículos: conferência e movimentação', true, 'RoRo',
  '{"pt-BR":"Conferente Ro-Ro","es":"Tarjador Ro-Ro","en":"Ro-Ro clerk"}',
  '{"pt-BR":"Terminal de veículos: conferência e movimentação","es":"Terminal de vehículos: tarja y movimientos","en":"Vehicle terminal: tally and moves"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('admin', 'roro.view'), ('admin', 'roro.edit'), ('admin', 'roro.yard'), ('admin', 'roro.hold.customs'), ('admin', 'roro.hold.damage'),
    ('admin', 'roro.hold.line'), ('admin', 'roro.hold.payment'), ('admin', 'roro.hold.police'),
    ('supervisor', 'roro.view'), ('supervisor', 'roro.edit'), ('supervisor', 'roro.yard'), ('supervisor', 'roro.hold.damage'), ('supervisor', 'roro.hold.payment'),
    ('roro_supervisor', 'roro.view'), ('roro_supervisor', 'roro.edit'), ('roro_supervisor', 'roro.yard'), ('roro_supervisor', 'roro.hold.customs'),
    ('roro_supervisor', 'roro.hold.damage'), ('roro_supervisor', 'roro.hold.line'), ('roro_supervisor', 'roro.hold.payment'), ('roro_supervisor', 'roro.hold.police'),
    ('roro_supervisor', 'dashboard.view'), ('roro_supervisor', 'vessels.view'),
    ('roro_clerk', 'roro.view'), ('roro_clerk', 'roro.edit')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
