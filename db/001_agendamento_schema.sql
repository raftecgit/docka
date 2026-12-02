-- =====================================================================
--  Sistema de Agendamento de Caminhões – Modelo de dados (PostgreSQL 16+)
--  Multi-tenant: toda tabela de negócio carrega tenant_id.
--  Isolamento recomendado: Row Level Security (ver final do arquivo).
--  Convenções: PK uuid, timestamps em timestamptz (UTC), soft delete
--  via deleted_at onde fizer sentido, payloads externos em jsonb.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;      -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS btree_gist;    -- exclusão de sobreposição de janelas
-- CREATE EXTENSION IF NOT EXISTS timescaledb; -- dados de GPS (módulo 6)
-- CREATE EXTENSION IF NOT EXISTS postgis;     -- geofences (opcional; aqui usamos lat/lon + raio)

-- =====================================================================
-- 1. PLATAFORMA: tenants, instalações, empresas, usuários e permissões
-- =====================================================================

CREATE TABLE tenants (                         -- cliente do SaaS (grupo operador)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name            text NOT NULL,
    cnpj            varchar(14) UNIQUE,
    plan            text NOT NULL DEFAULT 'standard',
    locale          text NOT NULL DEFAULT 'pt-BR',
    timezone        text NOT NULL DEFAULT 'America/Sao_Paulo',
    active          boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE facilities (                      -- terminal, pátio/depot, armazém alfandegado
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    code            text NOT NULL,                 -- ex.: STS01
    name            text NOT NULL,
    facility_type   text NOT NULL CHECK (facility_type IN
                    ('container_terminal','container_depot','breakbulk_terminal',
                     'bonded_warehouse','port_rail_terminal')),
    customs_code    text,                          -- código do recinto na Receita Federal
    address         text,
    latitude        numeric(9,6),
    longitude       numeric(9,6),
    timezone        text NOT NULL DEFAULT 'America/Sao_Paulo',
    settings        jsonb NOT NULL DEFAULT '{}',   -- tolerâncias, regras de no-show etc.
    active          boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, code)
);

CREATE TABLE facility_areas (                  -- gates, docas, quadras, balança, pátio regulador
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    code            text NOT NULL,
    name            text NOT NULL,
    area_type       text NOT NULL CHECK (area_type IN
                    ('gate_in','gate_out','pre_gate','dock','yard_block','scale',
                     'parking','customs_inspection','staging')),
    lanes           int,
    active          boolean NOT NULL DEFAULT true,
    UNIQUE (facility_id, code)
);

CREATE TABLE companies (                       -- transportadoras, despachantes, armadores, clientes
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_type    text NOT NULL CHECK (company_type IN
                    ('trucking','customs_broker','shipping_line','cargo_owner',
                     'freight_forwarder','rail_operator')),
    legal_name      text NOT NULL,
    trade_name      text,
    cnpj            varchar(14),
    scac_code       text,                          -- código usado em alguns TOS
    rntrc           text,                          -- registro ANTT da transportadora
    email           text,
    phone           text,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','suspended','blocked')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, cnpj, company_type)
);

CREATE TABLE users (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid REFERENCES companies(id),  -- null = usuário do operador do terminal
    name            text NOT NULL,
    email           text NOT NULL,
    phone           text,
    password_hash   text,
    mfa_enabled     boolean NOT NULL DEFAULT false,
    mfa_secret_enc  bytea,
    locale          text NOT NULL DEFAULT 'pt-BR',
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','locked','disabled')),
    last_login_at   timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, email)
);

CREATE TABLE roles (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid REFERENCES tenants(id),     -- null = papel padrão do sistema
    code            text NOT NULL,                   -- ex.: gate_operator, trucking_admin
    name            text NOT NULL,
    permissions     text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE user_roles (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id         uuid NOT NULL REFERENCES roles(id),
    facility_id     uuid REFERENCES facilities(id),  -- escopo opcional por instalação (null = todas)
    UNIQUE NULLS NOT DISTINCT (user_id, role_id, facility_id)
);

CREATE TABLE api_clients (                     -- TMS de transportadoras e sistemas externos (OAuth2 client credentials)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid REFERENCES companies(id),
    name            text NOT NULL,
    client_id       text NOT NULL UNIQUE,
    secret_hash     text NOT NULL,
    scopes          text[] NOT NULL DEFAULT '{}',
    rate_limit_rpm  int NOT NULL DEFAULT 600,
    active          boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 2. MOTORISTAS, VEÍCULOS E COMPLIANCE (Controle de acesso)
-- =====================================================================

CREATE TABLE drivers (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid REFERENCES users(id),       -- login no app
    full_name       text NOT NULL,
    cpf             varchar(11) NOT NULL,
    birth_date      date,
    cnh_number      text NOT NULL,
    cnh_category    text,
    cnh_expires_on  date NOT NULL,
    mopp_expires_on date,                            -- curso de carga perigosa
    phone           text NOT NULL,
    photo_url       text,
    identity_status text NOT NULL DEFAULT 'pending' CHECK (identity_status IN
                    ('pending','verified','rejected','expired')),
    background_check_status text CHECK (background_check_status IN ('pending','clear','flagged')),
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','blocked')),
    lgpd_consent_at timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,
    UNIQUE (tenant_id, cpf)
);

CREATE TABLE driver_companies (                -- vínculo motorista ↔ transportadora (N:N)
    driver_id       uuid NOT NULL REFERENCES drivers(id),
    company_id      uuid NOT NULL REFERENCES companies(id),
    valid_from      date NOT NULL DEFAULT current_date,
    valid_to        date,
    PRIMARY KEY (driver_id, company_id, valid_from)
);

CREATE TABLE driver_documents (                -- CNH, MOPP, ASO, selfie, comprovantes
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    driver_id       uuid NOT NULL REFERENCES drivers(id),
    doc_type        text NOT NULL CHECK (doc_type IN ('cnh','mopp','selfie','aso','other')),
    file_url        text NOT NULL,                   -- objeto em storage, nunca no banco
    expires_on      date,
    review_status   text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','approved','rejected')),
    reviewed_by     uuid REFERENCES users(id),
    reviewed_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vehicles (                        -- cavalo mecânico / caminhão
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid REFERENCES companies(id),
    plate           varchar(7) NOT NULL,             -- padrão Mercosul ou antigo
    renavam         text,
    vehicle_type    text NOT NULL DEFAULT 'tractor' CHECK (vehicle_type IN ('tractor','truck','van')),
    crlv_expires_on date,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, plate)
);

CREATE TABLE trailers (                        -- carreta / chassi porta-contêiner
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid REFERENCES companies(id),
    plate           varchar(7) NOT NULL,
    trailer_type    text CHECK (trailer_type IN ('chassis_20','chassis_40','extendable','flatbed','sider','bitrem','other')),
    UNIQUE (tenant_id, plate)
);

CREATE TABLE compliance_requirements (         -- termos, quiz de segurança, vídeo de integração
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid REFERENCES facilities(id),  -- null = vale para todo o tenant
    req_type        text NOT NULL CHECK (req_type IN ('terms','safety_quiz','video','document')),
    title           text NOT NULL,
    content         jsonb NOT NULL,                  -- texto, perguntas/respostas, URL do vídeo
    version         int NOT NULL DEFAULT 1,
    validity_days   int,                             -- refazer a cada N dias
    pass_score      int,
    active          boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE driver_compliance (               -- aceites e resultados por motorista
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    driver_id       uuid NOT NULL REFERENCES drivers(id),
    requirement_id  uuid NOT NULL REFERENCES compliance_requirements(id),
    requirement_version int NOT NULL,
    completed_at    timestamptz NOT NULL DEFAULT now(),
    score           int,
    passed          boolean NOT NULL,
    expires_at      timestamptz,
    evidence        jsonb                            -- IP, device, respostas
);

CREATE TABLE gate_passes (                     -- credencial digital do motorista (ISPS)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    driver_id       uuid NOT NULL REFERENCES drivers(id),
    facility_id     uuid REFERENCES facilities(id),
    pass_number     text NOT NULL,
    valid_from      timestamptz NOT NULL,
    valid_to        timestamptz NOT NULL,
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked','expired')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, pass_number)
);

CREATE TABLE blocklist_entries (               -- bloqueio de motorista, veículo ou empresa
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid REFERENCES facilities(id),
    driver_id       uuid REFERENCES drivers(id),
    vehicle_id      uuid REFERENCES vehicles(id),
    company_id      uuid REFERENCES companies(id),
    reason          text NOT NULL,
    starts_at       timestamptz NOT NULL DEFAULT now(),
    ends_at         timestamptz,
    created_by      uuid REFERENCES users(id),
    CHECK (num_nonnulls(driver_id, vehicle_id, company_id) = 1)
);

-- =====================================================================
-- 3. AGENDAMENTO: tipos de operação, janelas, restrições, agendamentos
-- =====================================================================

CREATE TABLE operation_types (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    code            text NOT NULL,   -- IMP_FULL, EXP_FULL, EMPTY_PICKUP, EMPTY_RETURN, BREAKBULK_IN, BREAKBULK_OUT, CFS_STUFF, CFS_UNSTUFF
    name            text NOT NULL,
    direction       text NOT NULL CHECK (direction IN ('in','out','in_out')),
    cargo_kind      text NOT NULL CHECK (cargo_kind IN ('container','breakbulk','general_cargo','bulk')),
    requires_release boolean NOT NULL DEFAULT true,  -- exige liberação antes de agendar
    avg_service_min int,                             -- tempo médio de atendimento
    UNIQUE (tenant_id, code)
);

CREATE TABLE slot_templates (                  -- regra recorrente de capacidade
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),
    operation_type_id uuid REFERENCES operation_types(id),  -- null = todas
    weekdays        smallint[] NOT NULL,             -- 0=domingo … 6=sábado
    start_time      time NOT NULL,
    end_time        time NOT NULL,
    slot_minutes    int NOT NULL DEFAULT 60,
    capacity        int NOT NULL,                    -- caminhões por janela
    priority_reserved int NOT NULL DEFAULT 0,        -- vagas reservadas p/ prioritários
    valid_from      date NOT NULL,
    valid_to        date
);

CREATE TABLE time_slots (                      -- janelas concretas geradas a partir dos templates
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),
    operation_type_id uuid REFERENCES operation_types(id),
    template_id     uuid REFERENCES slot_templates(id),
    period          tstzrange NOT NULL,
    capacity        int NOT NULL CHECK (capacity >= 0),
    booked          int NOT NULL DEFAULT 0 CHECK (booked >= 0),
    priority_reserved int NOT NULL DEFAULT 0,
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
    version         int NOT NULL DEFAULT 1,          -- lock otimista na reserva
    CHECK (booked <= capacity)
);
CREATE INDEX ix_slots_lookup ON time_slots USING gist (facility_id, period);

CREATE TABLE capacity_constraints (            -- restrições pontuais: manutenção, chuva, navio, limite por transportadora
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),
    operation_type_id uuid REFERENCES operation_types(id),
    company_id      uuid REFERENCES companies(id),   -- cota por transportadora
    period          tstzrange NOT NULL,
    constraint_type text NOT NULL CHECK (constraint_type IN ('closure','capacity_reduction','company_quota','vessel_cutoff')),
    value           int,                              -- nova capacidade ou cota
    reason          text,
    notify_affected boolean NOT NULL DEFAULT true,
    created_by      uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE appointments (                    -- visita agendada de um caminhão
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    slot_id         uuid NOT NULL REFERENCES time_slots(id),
    reference       text NOT NULL,                   -- código curto exibido ao motorista
    company_id      uuid NOT NULL REFERENCES companies(id),
    driver_id       uuid REFERENCES drivers(id),
    vehicle_id      uuid REFERENCES vehicles(id),
    trailer_id      uuid REFERENCES trailers(id),
    is_priority     boolean NOT NULL DEFAULT false,
    status          text NOT NULL DEFAULT 'requested' CHECK (status IN
                    ('requested','pending_release','confirmed','en_route','arrived',
                     'in_process','completed','cancelled','no_show','rejected')),
    qr_token        text UNIQUE,                     -- token assinado do QR Code
    eta             timestamptz,
    arrived_at      timestamptz,
    completed_at    timestamptz,
    cancel_reason   text,
    created_by      uuid REFERENCES users(id),
    created_via     text NOT NULL DEFAULT 'web' CHECK (created_via IN ('web','app','api','operator')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, reference)
);
CREATE INDEX ix_appt_slot   ON appointments (slot_id);
CREATE INDEX ix_appt_status ON appointments (facility_id, status);
CREATE INDEX ix_appt_driver ON appointments (driver_id, created_at DESC);

CREATE TABLE appointment_items (               -- cada contêiner ou lote de carga solta da visita
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    appointment_id  uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
    operation_type_id uuid NOT NULL REFERENCES operation_types(id),
    container_number varchar(11),                     -- ISO 6346, ex.: MSCU1234567
    iso_type        varchar(4),                       -- 22G1, 45R1 …
    booking_number  text,
    bl_number       text,
    customs_doc_type text CHECK (customs_doc_type IN ('DI','DUIMP','DUE','DTA','DTC','none')),
    customs_doc_number text,
    shipping_line_id uuid REFERENCES companies(id),
    cargo_description text,                          -- carga solta
    packages        int,
    gross_weight_kg numeric(12,2),
    is_dangerous    boolean NOT NULL DEFAULT false,
    imo_class       text,
    un_number       varchar(4),
    is_reefer       boolean NOT NULL DEFAULT false,
    seal_expected   text,
    release_status  text NOT NULL DEFAULT 'unknown' CHECK (release_status IN ('unknown','held','released')),
    tos_unit_ref    text,                            -- id da unidade no TOS
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','validated','rejected','done'))
);
CREATE INDEX ix_items_container ON appointment_items (container_number);

CREATE TABLE appointment_events (              -- histórico de status (auditoria + KPIs)
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    appointment_id  uuid NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
    from_status     text,
    to_status       text NOT NULL,
    source          text NOT NULL,                   -- user, app, tos, gate, system
    actor_id        uuid,
    details         jsonb,
    occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_appt_events ON appointment_events (appointment_id, occurred_at);

-- =====================================================================
-- 4. LIBERAÇÕES (só caminhão 100% liberado) e retirada segura
-- =====================================================================

CREATE TABLE cargo_holds (                     -- bloqueios vindos do TOS/WMS/Receita/armador
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    container_number varchar(11),
    bl_number       text,
    hold_type       text NOT NULL CHECK (hold_type IN
                    ('customs','shipping_line','payment','mapa','anvisa','damage','other')),
    source_system   text NOT NULL,                   -- TOS, WMS, manual
    active          boolean NOT NULL DEFAULT true,
    applied_at      timestamptz NOT NULL,
    released_at     timestamptz,
    external_ref    text
);
CREATE INDEX ix_holds_active ON cargo_holds (facility_id, container_number) WHERE active;

CREATE TABLE release_orders (                  -- PIN de retirada segura
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    container_number varchar(11),
    bl_number       text,
    issued_to_company_id uuid NOT NULL REFERENCES companies(id),
    pin_hash        text NOT NULL,                   -- nunca guardar o PIN em claro
    valid_until     timestamptz,
    used_by_appointment_id uuid REFERENCES appointments(id),
    used_at         timestamptz,
    revoked_at      timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 5. GATE E BALCÃO DIGITAL
-- =====================================================================

CREATE TABLE truck_visits (                    -- a visita física (pode existir sem agendamento: walk-in)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    appointment_id  uuid REFERENCES appointments(id),
    driver_id       uuid REFERENCES drivers(id),
    vehicle_plate   varchar(7) NOT NULL,
    trailer_plate   varchar(7),
    arrival_method  text CHECK (arrival_method IN ('geofence','qr_scan','qr_present','ocr','manual')),
    pre_gate_at     timestamptz,
    gate_in_at      timestamptz,
    gate_out_at     timestamptz,
    gate_in_lane_id uuid REFERENCES facility_areas(id),
    gate_out_lane_id uuid REFERENCES facility_areas(id),
    tos_visit_ref   text,                            -- truck visit no TOS
    status          text NOT NULL DEFAULT 'pre_gate' CHECK (status IN
                    ('pre_gate','in_yard','completed','rejected','troubled')),
    turn_time_min   int GENERATED ALWAYS AS
                    (CASE WHEN gate_out_at IS NOT NULL AND gate_in_at IS NOT NULL
                     THEN (EXTRACT(EPOCH FROM (gate_out_at - gate_in_at)) / 60)::int END) STORED
);
CREATE INDEX ix_visits_open ON truck_visits (facility_id, status) WHERE status IN ('pre_gate','in_yard');

CREATE TABLE gate_transactions (               -- cada movimento (contêiner/lote) processado na visita
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    truck_visit_id  uuid NOT NULL REFERENCES truck_visits(id),
    appointment_item_id uuid REFERENCES appointment_items(id),
    stage           text NOT NULL CHECK (stage IN ('pre_check','gate_in','yard','gate_out')),
    counter_type    text NOT NULL DEFAULT 'standard' CHECK (counter_type IN ('standard','customs','dangerous_goods')),
    container_number varchar(11),
    seal_read       text,
    seal_ok         boolean,
    damage_notes    text,
    result          text NOT NULL CHECK (result IN ('ok','warning','rejected')),
    reject_reason   text,
    processed_by    uuid REFERENCES users(id),
    processed_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ocr_reads (                       -- leituras de placa / contêiner / lacre no gate
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    lane_id         uuid REFERENCES facility_areas(id),
    read_type       text NOT NULL CHECK (read_type IN ('plate','container','seal','damage')),
    value           text NOT NULL,
    confidence      numeric(5,2),
    image_url       text,
    truck_visit_id  uuid REFERENCES truck_visits(id),
    read_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE eir_documents (                   -- EIR / ticket de interchange digital
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    gate_transaction_id uuid NOT NULL REFERENCES gate_transactions(id),
    eir_number      text NOT NULL,
    direction       text NOT NULL CHECK (direction IN ('in','out')),
    pdf_url         text,
    data            jsonb NOT NULL,                  -- condição, avarias, lacres, fotos
    sent_to         text[],                          -- e-mails / sistemas que receberam
    issued_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, eir_number)
);

-- =====================================================================
-- 6. TEMPO REAL E PÁTIO: GPS, geofences, ETA, tarefas, mensagens
-- =====================================================================

CREATE TABLE geofences (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    area_id         uuid REFERENCES facility_areas(id),
    name            text NOT NULL,
    purpose         text NOT NULL CHECK (purpose IN ('approach','pre_gate','facility','yard_block','parking')),
    center_lat      numeric(9,6) NOT NULL,
    center_lon      numeric(9,6) NOT NULL,
    radius_m        int NOT NULL,                    -- trocar por geometry(Polygon) com PostGIS
    active          boolean NOT NULL DEFAULT true
);

CREATE TABLE driver_locations (                -- alto volume: hypertable TimescaleDB
    tenant_id       uuid NOT NULL,
    driver_id       uuid NOT NULL,
    appointment_id  uuid,
    recorded_at     timestamptz NOT NULL,
    lat             numeric(9,6) NOT NULL,
    lon             numeric(9,6) NOT NULL,
    speed_kmh       numeric(5,1),
    accuracy_m      numeric(6,1),
    PRIMARY KEY (driver_id, recorded_at)
);
-- SELECT create_hypertable('driver_locations', 'recorded_at');
-- SELECT add_retention_policy('driver_locations', INTERVAL '90 days');   -- LGPD: reter só o necessário

CREATE TABLE geofence_events (
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    geofence_id     uuid NOT NULL REFERENCES geofences(id),
    driver_id       uuid NOT NULL REFERENCES drivers(id),
    appointment_id  uuid REFERENCES appointments(id),
    event_type      text NOT NULL CHECK (event_type IN ('enter','exit','dwell')),
    occurred_at     timestamptz NOT NULL
);

CREATE TABLE eta_predictions (
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    appointment_id  uuid NOT NULL REFERENCES appointments(id),
    predicted_eta   timestamptz NOT NULL,
    distance_km     numeric(8,2),
    model_version   text,
    computed_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE yard_jobs (                       -- instruções de trabalho e tarefas automáticas no TOS
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    truck_visit_id  uuid NOT NULL REFERENCES truck_visits(id),
    gate_transaction_id uuid REFERENCES gate_transactions(id),
    instruction     text NOT NULL,                   -- ex.: "Siga para quadra B3, posição 12"
    target_area_id  uuid REFERENCES facility_areas(id),
    trigger_method  text CHECK (trigger_method IN ('qr_scan','qr_present','location','manual')),
    tos_job_ref     text,
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','acknowledged','in_progress','done','failed')),
    created_at      timestamptz NOT NULL DEFAULT now(),
    triggered_at    timestamptz,
    done_at         timestamptz
);

CREATE TABLE messages (                        -- chat app ↔ operador
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    appointment_id  uuid REFERENCES appointments(id),
    truck_visit_id  uuid REFERENCES truck_visits(id),
    sender_user_id  uuid REFERENCES users(id),
    body            text,
    attachment_url  text,
    sent_at         timestamptz NOT NULL DEFAULT now(),
    read_at         timestamptz
);

CREATE TABLE voip_calls (                      -- registro das chamadas (mídia fica no Twilio/Agora)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    truck_visit_id  uuid REFERENCES truck_visits(id),
    caller_user_id  uuid REFERENCES users(id),
    callee_user_id  uuid REFERENCES users(id),
    provider_call_id text,
    started_at      timestamptz,
    ended_at        timestamptz,
    status          text
);

CREATE TABLE notifications (                   -- motor de notificações (push, WhatsApp, SMS, e-mail)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid REFERENCES users(id),
    channel         text NOT NULL CHECK (channel IN ('push','whatsapp','sms','email','in_app')),
    template_code   text NOT NULL,                   -- slot_cancelled, release_ok, go_to_gate …
    payload         jsonb NOT NULL,
    status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed','read')),
    provider_msg_id text,
    attempts        int NOT NULL DEFAULT 0,
    created_at      timestamptz NOT NULL DEFAULT now(),
    sent_at         timestamptz
);

CREATE TABLE devices (                         -- celulares para push
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform        text NOT NULL CHECK (platform IN ('android','ios','web')),
    push_token      text NOT NULL,
    app_version     text,
    last_seen_at    timestamptz,
    UNIQUE (push_token)
);

-- =====================================================================
-- 7. INTEGRAÇÕES (hub + ActiveMQ): conectores, mensagens, mapeamentos
-- =====================================================================

CREATE TABLE integration_connectors (          -- um conector por sistema externo de cada instalação
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid REFERENCES facilities(id),
    system_type     text NOT NULL CHECK (system_type IN ('TOS','WMS','GOS','TAS','EDI','CUSTOMS','ERP','TMS')),
    vendor          text NOT NULL,                   -- navis_n4, tideworks, opus, totvs_wms, sap_ewm …
    protocol        text NOT NULL CHECK (protocol IN ('rest','soap','jms','amqp','sftp_edi','webhook','db_view')),
    base_url        text,
    credentials_ref text,                            -- referência ao cofre de segredos, nunca a senha
    config          jsonb NOT NULL DEFAULT '{}',     -- filas, mapeamentos, polling
    active          boolean NOT NULL DEFAULT true,
    last_success_at timestamptz,
    last_error_at   timestamptz
);

CREATE TABLE integration_messages (            -- outbox/inbox: rastreio de tudo que passa pelo ActiveMQ
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    connector_id    uuid NOT NULL REFERENCES integration_connectors(id),
    direction       text NOT NULL CHECK (direction IN ('outbound','inbound')),
    message_type    text NOT NULL,                   -- appointment.created, unit.hold.changed, gate.in …
    correlation_id  text NOT NULL,                   -- id de negócio (ex.: appointment_id)
    idempotency_key text NOT NULL,
    queue_name      text,
    payload         jsonb NOT NULL,                  -- formato canônico
    raw_payload     text,                            -- XML/EDI original
    status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','acked','failed','dead_letter')),
    attempts        int NOT NULL DEFAULT 0,
    next_retry_at   timestamptz,
    last_error      text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    processed_at    timestamptz,
    UNIQUE (connector_id, idempotency_key)
);
CREATE INDEX ix_intmsg_retry ON integration_messages (status, next_retry_at) WHERE status IN ('pending','failed');

CREATE TABLE external_refs (                   -- mapa id interno ↔ id no sistema externo
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    connector_id    uuid NOT NULL REFERENCES integration_connectors(id),
    entity_type     text NOT NULL,                   -- appointment, truck_visit, company, driver
    internal_id     uuid NOT NULL,
    external_id     text NOT NULL,
    PRIMARY KEY (connector_id, entity_type, internal_id),
    UNIQUE (connector_id, entity_type, external_id)
);

CREATE TABLE edi_files (                       -- COPARN, CODECO, COARRI via SFTP
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    connector_id    uuid NOT NULL REFERENCES integration_connectors(id),
    direction       text NOT NULL CHECK (direction IN ('in','out')),
    message_type    text NOT NULL,
    file_name       text NOT NULL,
    storage_url     text NOT NULL,
    status          text NOT NULL DEFAULT 'received' CHECK (status IN ('received','parsed','error','sent')),
    error           text,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_subscriptions (           -- eventos para TMS das transportadoras
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    api_client_id   uuid NOT NULL REFERENCES api_clients(id),
    event_types     text[] NOT NULL,
    target_url      text NOT NULL,
    secret_hash     text NOT NULL,
    active          boolean NOT NULL DEFAULT true
);

-- =====================================================================
-- 8. COBRANÇA, SUPORTE E AUDITORIA
-- =====================================================================

CREATE TABLE tariffs (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid REFERENCES facilities(id),
    charge_type     text NOT NULL CHECK (charge_type IN ('booking_fee','no_show','late_arrival','priority','storage_extension')),
    amount          numeric(12,2) NOT NULL,
    currency        char(3) NOT NULL DEFAULT 'BRL',
    valid_from      date NOT NULL,
    valid_to        date
);

CREATE TABLE charges (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid NOT NULL REFERENCES companies(id),
    appointment_id  uuid REFERENCES appointments(id),
    tariff_id       uuid REFERENCES tariffs(id),
    amount          numeric(12,2) NOT NULL,
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','invoiced','paid','waived')),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE support_tickets (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    opened_by       uuid REFERENCES users(id),
    appointment_id  uuid REFERENCES appointments(id),
    subject         text NOT NULL,
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (                       -- exigido por clientes portuários e auditoria da Receita
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL,
    actor_user_id   uuid,
    actor_api_client_id uuid,
    action          text NOT NULL,                   -- create, update, delete, login, export
    entity_type     text NOT NULL,
    entity_id       text NOT NULL,
    before_data     jsonb,
    after_data      jsonb,
    ip              inet,
    occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_audit_entity ON audit_log (tenant_id, entity_type, entity_id, occurred_at DESC);

-- =====================================================================
-- 9. INDICADORES (exemplo de visão para o dashboard)
-- =====================================================================

CREATE VIEW v_daily_kpis AS
SELECT  a.tenant_id,
        a.facility_id,
        date_trunc('day', lower(s.period))                          AS day,
        count(*)                                                    AS appointments,
        count(*) FILTER (WHERE a.status = 'no_show')                AS no_shows,
        round(100.0 * count(*) FILTER (WHERE a.status = 'no_show')
              / NULLIF(count(*), 0), 1)                             AS no_show_pct,
        avg(v.turn_time_min)                                        AS avg_turn_time_min,
        sum(s.capacity)                                             AS slot_capacity
FROM    appointments a
JOIN    time_slots s   ON s.id = a.slot_id
LEFT JOIN truck_visits v ON v.appointment_id = a.id
GROUP BY 1, 2, 3;

-- =====================================================================
-- 10. ISOLAMENTO MULTI-TENANT (Row Level Security) – exemplo
--     A aplicação executa: SET app.tenant_id = '<uuid>' em cada conexão/transação.
-- =====================================================================

ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON appointments
    USING (tenant_id = current_setting('app.tenant_id')::uuid);
-- Repetir para as demais tabelas com tenant_id.
