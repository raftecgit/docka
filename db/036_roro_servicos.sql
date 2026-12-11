-- =====================================================================
-- 036 · Ro-Ro R7 — Serviços técnicos EPC / VPC, lavagem e BMSB
--   • ordem de serviço por VIN, aberta pelo terminal em nome do cliente:
--       epc   — sequência de serviços (preservação, customização, acessórios, homologação, abastecimento, pneus, recarga EV)
--       wash  — lavagem (Clean Cargo Policy); fora da norma do destino pede autorização do cliente antes
--       bmsb  — tratamento fitossanitário (calor ou fumigação) para Austrália / Nova Zelândia, com prazo até o embarque
--   • liberação fitossanitária por um perfil interno (MAPA) e dispensa justificada pelo supervisor
--   • inventário de apoio (boosters, ferramentas, consumíveis) e habilitações dos operadores com validade
-- =====================================================================
BEGIN;

CREATE SEQUENCE roro_service_seq;
GRANT USAGE, SELECT ON SEQUENCE roro_service_seq TO app_runtime;

CREATE TABLE roro_service_orders (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES tenants(id),
    facility_id       uuid NOT NULL REFERENCES facilities(id),
    number            text NOT NULL,
    kind              text NOT NULL CHECK (kind IN ('epc','wash','bmsb')),
    vehicle_id        uuid NOT NULL REFERENCES cargo_vehicles(id),
    client_company_id uuid REFERENCES companies(id),
    client_ref        text,
    status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('awaiting_auth','pending','in_progress','done','refused','cancelled','waived')),
    notes             text,
    due_at            timestamptz,
    -- lavagem
    wash_type         text CHECK (wash_type IN ('car_wash','high_pressure')),
    dest_compliance   text CHECK (dest_compliance IN ('compliant','non_compliant','unknown')),
    auth_requested_at timestamptz,
    auth_by_name      text,
    auth_channel      text CHECK (auth_channel IN ('email','phone','portal','other')),
    auth_at           timestamptz,
    auth_notes        text,
    -- BMSB
    bmsb_method       text CHECK (bmsb_method IN ('heat','fumigation')),
    regulation        text CHECK (regulation IN ('dawr_au','mpi_nz')),
    treated_at        timestamptz,
    valid_until       timestamptz,
    certificate_no    text,
    phyto_released_at timestamptz,
    phyto_released_by uuid REFERENCES users(id),
    phyto_notes       text,
    waiver_reason     text,
    -- ciclo
    requested_by      uuid REFERENCES users(id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    done_at           timestamptz,
    cancelled_at      timestamptz,
    cancel_reason     text,
    UNIQUE (tenant_id, number),
    CHECK (kind <> 'wash' OR wash_type IS NOT NULL),
    CHECK (kind <> 'bmsb' OR (bmsb_method IS NOT NULL AND regulation IS NOT NULL)),
    CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL),
    CHECK (status <> 'waived' OR waiver_reason IS NOT NULL)
);
CREATE INDEX ix_roro_service_orders_vehicle ON roro_service_orders (vehicle_id);
CREATE INDEX ix_roro_service_orders_open ON roro_service_orders (facility_id, status) WHERE status IN ('awaiting_auth','pending','in_progress');
-- uma ordem aberta de cada tipo por veículo
CREATE UNIQUE INDEX ux_roro_service_orders_open_kind ON roro_service_orders (vehicle_id, kind) WHERE status IN ('awaiting_auth','pending','in_progress');

CREATE TABLE roro_service_steps (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    order_id    uuid NOT NULL REFERENCES roro_service_orders(id) ON DELETE CASCADE,
    seq         smallint NOT NULL,
    service     text NOT NULL CHECK (service IN ('preservation','customization','accessorization','homologation','fueling',
                                                 'tire_change','ev_charge','wash','bmsb_heat','bmsb_fumigation')),
    status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done')),
    started_at  timestamptz,
    finished_at timestamptz,
    started_by  uuid REFERENCES users(id),
    finished_by uuid REFERENCES users(id),
    notes       text,
    UNIQUE (order_id, seq)
);

CREATE TABLE roro_support_assets (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    facility_id uuid NOT NULL REFERENCES facilities(id),
    kind        text NOT NULL CHECK (kind IN ('jump_start','tool','consumable')),
    code        text NOT NULL,
    name        text NOT NULL,
    unit        text,
    qty         numeric(10,2) NOT NULL DEFAULT 1 CHECK (qty >= 0),
    min_qty     numeric(10,2),
    status      text NOT NULL DEFAULT 'available' CHECK (status IN ('available','in_use','maintenance')),
    holder      text,
    holder_at   timestamptz,
    notes       text,
    active      boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, code),
    CHECK (status <> 'in_use' OR holder IS NOT NULL)
);

CREATE TABLE roro_asset_moves (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid NOT NULL REFERENCES tenants(id),
    asset_id   uuid NOT NULL REFERENCES roro_support_assets(id) ON DELETE CASCADE,
    kind       text NOT NULL CHECK (kind IN ('in','out','checkout','return','maintenance')),
    qty        numeric(10,2),
    party      text,
    reason     text,
    user_id    uuid REFERENCES users(id),
    at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_roro_asset_moves_asset ON roro_asset_moves (asset_id, at DESC);

CREATE TABLE roro_certifications (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    facility_id  uuid NOT NULL REFERENCES facilities(id),
    person_name  text NOT NULL,
    person_doc   text,
    user_id      uuid REFERENCES users(id),
    competence   text NOT NULL CHECK (competence IN ('ramp_driver','yard_driver','forklift','ev_handling','fumigation','pdi_surveyor','lashing')),
    document_no  text,
    issued_on    date,
    valid_until  date NOT NULL,
    notes        text,
    active       boolean NOT NULL DEFAULT true,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_roro_certifications_facility ON roro_certifications (facility_id, valid_until) WHERE active;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['roro_service_orders','roro_service_steps','roro_support_assets','roro_asset_moves','roro_certifications'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
            USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
            WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
        EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
    END LOOP;
END $$;

ALTER TABLE vehicle_events DROP CONSTRAINT vehicle_events_event_type_check;
ALTER TABLE vehicle_events ADD CONSTRAINT vehicle_events_event_type_check
    CHECK (event_type IN ('advised','updated','cancelled','received','discharged','parked','moved','inspected','held','released',
                          'delivered','loaded','trouble','key','short_shipped','late_receipt','repair','on_carrier','service'));

INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.services', 'roro', 'Ro-Ro: abrir e acompanhar ordens de serviço EPC/VPC, lavagem e BMSB',
  '{"pt-BR":"Ro-Ro: abrir e acompanhar ordens de serviço EPC/VPC, lavagem e BMSB","es":"Ro-Ro: abrir y seguir órdenes de servicio EPC/VPC, lavado y BMSB","en":"Ro-Ro: open and follow EPC/VPC, wash and BMSB service orders"}'),
 ('roro.execute', 'roro', 'Ro-Ro: executar as etapas das ordens de serviço',
  '{"pt-BR":"Ro-Ro: executar as etapas das ordens de serviço","es":"Ro-Ro: ejecutar las etapas de las órdenes de servicio","en":"Ro-Ro: carry out service order steps"}'),
 ('roro.phyto', 'roro', 'Ro-Ro: liberação fitossanitária do BMSB',
  '{"pt-BR":"Ro-Ro: liberação fitossanitária do BMSB","es":"Ro-Ro: liberación fitosanitaria del BMSB","en":"Ro-Ro: BMSB phytosanitary clearance"}'),
 ('roro.assets', 'roro', 'Ro-Ro: inventário de apoio e habilitações da equipe',
  '{"pt-BR":"Ro-Ro: inventário de apoio e habilitações da equipe","es":"Ro-Ro: inventario de apoyo y habilitaciones del equipo","en":"Ro-Ro: support inventory and crew certifications"}');

INSERT INTO roles (tenant_id, code, name, description, is_system, home_screen, name_i18n, description_i18n) VALUES
 (NULL, 'roro_vpc', 'Operador de pátio / VPC', 'Terminal de veículos: execução das ordens de serviço, lavagem e BMSB', true, 'RoRo',
  '{"pt-BR":"Operador de pátio / VPC","es":"Operador de patio / VPC","en":"Yard / VPC operator"}',
  '{"pt-BR":"Terminal de veículos: execução das ordens de serviço, lavagem e BMSB","es":"Terminal de vehículos: ejecución de órdenes de servicio, lavado y BMSB","en":"Vehicle terminal: service orders, washing and BMSB"}'),
 (NULL, 'roro_phyto', 'Fiscal fitossanitário', 'Terminal de veículos: liberação fitossanitária do BMSB (MAPA)', true, 'RoRo',
  '{"pt-BR":"Fiscal fitossanitário","es":"Inspector fitosanitario","en":"Phytosanitary officer"}',
  '{"pt-BR":"Terminal de veículos: liberação fitossanitária do BMSB (MAPA)","es":"Terminal de vehículos: liberación fitosanitaria del BMSB","en":"Vehicle terminal: BMSB phytosanitary clearance"}')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('admin', 'roro.services'), ('admin', 'roro.execute'), ('admin', 'roro.phyto'), ('admin', 'roro.assets'),
    ('supervisor', 'roro.services'), ('supervisor', 'roro.execute'), ('supervisor', 'roro.assets'),
    ('roro_supervisor', 'roro.services'), ('roro_supervisor', 'roro.execute'), ('roro_supervisor', 'roro.assets'),
    ('roro_clerk', 'roro.execute'),
    ('roro_vpc', 'roro.view'), ('roro_vpc', 'roro.edit'), ('roro_vpc', 'roro.execute'),
    ('roro_phyto', 'roro.view'), ('roro_phyto', 'roro.phyto')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- Aviso ao cliente: lavagem fora da norma do destino pede autorização. {numero}, {vin}, {destino}, {lavagem}, {mensagem}
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'roro_wash_auth', 'in_app', 'pt-BR', 'Lavagem {numero}: autorização', 'O veículo {vin} não atende à norma de limpeza de {destino}. Autorize a {lavagem} com o terminal. {mensagem}'),
 (NULL, 'roro_wash_auth', 'in_app', 'es',    'Lavado {numero}: autorización', 'El vehículo {vin} no cumple la norma de limpieza de {destino}. Autorice el {lavagem} con la terminal. {mensagem}'),
 (NULL, 'roro_wash_auth', 'in_app', 'en',    'Wash {numero}: authorization', 'Vehicle {vin} does not meet the cleanliness rules of {destino}. Please authorize the {lavagem} with the terminal. {mensagem}'),
 (NULL, 'roro_wash_auth', 'email',  'pt-BR', 'Autorização de lavagem {numero} · {vin}', 'O veículo {vin} não atende à norma de limpeza de {destino}. Para embarcar, ele precisa de {lavagem}. Responda ao terminal autorizando ou recusando o serviço. {mensagem}'),
 (NULL, 'roro_wash_auth', 'email',  'es',    'Autorización de lavado {numero} · {vin}', 'El vehículo {vin} no cumple la norma de limpieza de {destino}. Para embarcar necesita {lavagem}. Responda a la terminal autorizando o rechazando el servicio. {mensagem}'),
 (NULL, 'roro_wash_auth', 'email',  'en',    'Wash authorization {numero} · {vin}', 'Vehicle {vin} does not meet the cleanliness rules of {destino}. To be loaded it needs {lavagem}. Reply to the terminal to authorize or refuse the service. {mensagem}')
ON CONFLICT DO NOTHING;

COMMIT;
