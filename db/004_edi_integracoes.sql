-- =====================================================================
--  Migração 004 – Controle de EDI e integrações (tela Integrações e EDI)
--  Aplica-se sobre 001, 002 e 003.
--  Acrescenta: parceiros EDI, arquivos com intercâmbio e contagens,
--  mensagens UNH por arquivo, erros por linha/segmento, de-para de códigos,
--  reprocessamentos, confirmações (CONTRL/APERAK), varreduras de SFTP,
--  testes de conexão, ações sobre mensagens (DLQ) e métricas das filas.
-- =====================================================================

BEGIN;

-- =====================================================================
-- 0. AJUSTES NAS TABELAS EXISTENTES
-- =====================================================================

-- Conectores: pausa, saúde e novos protocolos
ALTER TABLE integration_connectors DROP CONSTRAINT IF EXISTS integration_connectors_protocol_check;
ALTER TABLE integration_connectors ADD CONSTRAINT integration_connectors_protocol_check CHECK (protocol IN
    ('rest','soap','jms','amqp','sftp_edi','as2','ftp_edi','https_webhook','webhook','db_view','mtls_rest'));
ALTER TABLE integration_connectors DROP CONSTRAINT IF EXISTS integration_connectors_system_type_check;
ALTER TABLE integration_connectors ADD CONSTRAINT integration_connectors_system_type_check CHECK (system_type IN
    ('TOS','WMS','GOS','TAS','EDI','CUSTOMS','ERP','TMS','RAIL','BROKER'));
ALTER TABLE integration_connectors
    ADD COLUMN name            text,
    ADD COLUMN paused          boolean NOT NULL DEFAULT false,
    ADD COLUMN paused_by       uuid REFERENCES users(id),
    ADD COLUMN paused_at       timestamptz,
    ADD COLUMN health          text NOT NULL DEFAULT 'unknown' CHECK (health IN ('ok','degraded','down','stale','unknown')),
    ADD COLUMN stale_after_min int,                       -- alerta "sem tráfego" (ex.: armador sem arquivo há 12 h)
    ADD COLUMN last_test_at    timestamptz,
    ADD COLUMN last_test_ok    boolean;

-- Mensagens: novos estados e rastreio de erro/latência
ALTER TABLE integration_messages DROP CONSTRAINT IF EXISTS integration_messages_status_check;
ALTER TABLE integration_messages ADD CONSTRAINT integration_messages_status_check CHECK (status IN
    ('pending','sent','acked','failed','dead_letter','discarded','paused'));
ALTER TABLE integration_messages
    ADD COLUMN error_code        text,                    -- ARGO-2011, HTTP_500, TIMEOUT …
    ADD COLUMN http_status       smallint,
    ADD COLUMN latency_ms        int,
    ADD COLUMN replayed_from_id  uuid REFERENCES integration_messages(id),
    ADD COLUMN discarded_by      uuid REFERENCES users(id),
    ADD COLUMN discarded_at      timestamptz;

-- Arquivos EDI: estados da tela e dados do intercâmbio
ALTER TABLE edi_files DROP CONSTRAINT IF EXISTS edi_files_status_check;
ALTER TABLE edi_files ADD CONSTRAINT edi_files_status_check CHECK (status IN
    ('received','parsing','parsed','processed','partial','error','rejected','queued_out','sent','awaiting_ack','acknowledged','superseded'));
ALTER TABLE edi_files DROP CONSTRAINT IF EXISTS edi_files_message_type_check;
ALTER TABLE edi_files ADD CONSTRAINT edi_files_message_type_check CHECK (message_type IN
    ('COPARN','CODECO','COARRI','COPRAR','BAPLIE','MOVINS','IFTMIN','IFTSTA','CONTRL','APERAK','VERMAS','OTHER'));

-- =====================================================================
-- 1. PARCEIROS EDI E DE-PARA DE CÓDIGOS
-- =====================================================================

CREATE TABLE edi_partners (                       -- armador, agência, ferrovia que troca EDI
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid REFERENCES companies(id),
    connector_id    uuid NOT NULL REFERENCES integration_connectors(id),
    name            text NOT NULL,
    unb_sender_id   text NOT NULL,                    -- identificação no UNB (ex.: LINHAAZUL)
    unb_receiver_id text NOT NULL,                    -- nossa identificação (ex.: STS01)
    syntax          text NOT NULL DEFAULT 'UNOA:2',
    inbound_types   text[] NOT NULL DEFAULT '{}',     -- {COPARN,COARRI}
    outbound_types  text[] NOT NULL DEFAULT '{}',     -- {CODECO}
    message_version text,                             -- D:00B:UN:SMDG20
    inbound_path    text,                             -- /in/coparn
    outbound_path   text,                             -- /out/codeco
    file_pattern    text,                             -- COPARN_LAZ_*.edi
    send_schedule   text,                             -- cron do CODECO (ex.: a cada hora)
    ack_required    boolean NOT NULL DEFAULT false,   -- espera CONTRL/APERAK
    ack_timeout_min int,
    active          boolean NOT NULL DEFAULT true,
    UNIQUE (tenant_id, unb_sender_id, unb_receiver_id)
);

ALTER TABLE edi_files
    ADD COLUMN partner_id        uuid REFERENCES edi_partners(id),
    ADD COLUMN interchange_ref   text,                    -- UNB 0020
    ADD COLUMN unb_sender_id     text,
    ADD COLUMN unb_receiver_id   text,
    ADD COLUMN interchange_at    timestamptz,             -- data/hora do UNB
    ADD COLUMN channel_path      text,
    ADD COLUMN size_bytes        int,
    ADD COLUMN sha256            char(64),                -- evita processar o mesmo arquivo duas vezes
    ADD COLUMN segment_count     int,
    ADD COLUMN messages_total    int NOT NULL DEFAULT 0,
    ADD COLUMN messages_created  int NOT NULL DEFAULT 0,
    ADD COLUMN messages_updated  int NOT NULL DEFAULT 0,
    ADD COLUMN messages_cancelled int NOT NULL DEFAULT 0,
    ADD COLUMN messages_error    int NOT NULL DEFAULT 0,
    ADD COLUMN received_at       timestamptz,
    ADD COLUMN processed_at      timestamptz,
    ADD COLUMN sent_at           timestamptz,
    ADD COLUMN reprocess_count   int NOT NULL DEFAULT 0,
    ADD COLUMN superseded_by_id  uuid REFERENCES edi_files(id);
CREATE UNIQUE INDEX ux_edi_files_hash ON edi_files (connector_id, sha256) WHERE sha256 IS NOT NULL AND status <> 'superseded';
CREATE INDEX ix_edi_files_day ON edi_files (tenant_id, created_at DESC);
CREATE INDEX ix_edi_files_problem ON edi_files (tenant_id, status) WHERE status IN ('partial','error','rejected','awaiting_ack');

CREATE TABLE edi_code_mappings (                  -- de-para por parceiro (ex.: BEANT → BEANR)
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    partner_id      uuid REFERENCES edi_partners(id),  -- null = vale para todos os parceiros
    code_list       text NOT NULL CHECK (code_list IN ('locode','iso_type','party','vessel','operator','package_type','hold_type','other')),
    external_code   text NOT NULL,
    internal_value  text NOT NULL,
    notes           text,
    created_by      uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    active          boolean NOT NULL DEFAULT true,
    UNIQUE NULLS NOT DISTINCT (tenant_id, partner_id, code_list, external_code)
);

-- =====================================================================
-- 2. CONTEÚDO DO ARQUIVO: MENSAGENS (UNH) E ERROS
-- =====================================================================

CREATE TABLE edi_messages (                       -- cada mensagem UNH…UNT dentro do arquivo
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    edi_file_id     uuid NOT NULL REFERENCES edi_files(id) ON DELETE CASCADE,
    seq             int NOT NULL,                     -- ordem no arquivo
    message_ref     text,                             -- UNH 0062
    message_type    text NOT NULL,                    -- COPARN …
    function_code   text,                             -- BGM 1225: 9 original, 5 substituição, 1 cancelamento
    business_key    text,                             -- booking, contêiner, visita
    action          text CHECK (action IN ('create','update','cancel','gate_in','gate_out','load','discharge','ack','none')),
    result          text NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','ok','error','skipped','duplicate')),
    line_start      int,
    line_end        int,
    summary         text,                             -- "4 × 45G1 · Roterdã (NLRTM)"
    parsed          jsonb,                            -- mensagem já no modelo canônico
    booking_id      uuid REFERENCES bookings(id),
    yard_inventory_id uuid REFERENCES yard_inventory(id),
    vessel_visit_id uuid REFERENCES vessel_visits(id),
    integration_message_id uuid REFERENCES integration_messages(id),   -- envio gerado ao TOS
    processed_at    timestamptz,
    UNIQUE (edi_file_id, seq)
);
CREATE INDEX ix_edi_messages_key ON edi_messages (tenant_id, business_key);

ALTER TABLE integration_messages ADD COLUMN edi_message_id uuid REFERENCES edi_messages(id);

CREATE TABLE edi_errors (                         -- erro por linha / segmento / elemento
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    edi_file_id     uuid NOT NULL REFERENCES edi_files(id) ON DELETE CASCADE,
    edi_message_id  uuid REFERENCES edi_messages(id) ON DELETE CASCADE,  -- null = erro de envelope (UNB/UNZ)
    line_no         int,
    segment_tag     varchar(3),                       -- LOC, EQD, UNB …
    element_pos     text,                             -- ex.: 3.1 (composto.componente)
    raw_segment     text,
    error_code      text NOT NULL,                    -- INVALID_LOCODE, UNKNOWN_ISO, MISSING_TERMINATOR, VESSEL_NOT_FOUND …
    message         text NOT NULL,
    severity        text NOT NULL DEFAULT 'error' CHECK (severity IN ('warning','error','fatal')),
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','ignored')),
    resolution      text CHECK (resolution IN ('mapping_added','data_fixed','partner_resent','ignored','other')),
    mapping_id      uuid REFERENCES edi_code_mappings(id),
    resolved_by     uuid REFERENCES users(id),
    resolved_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_edi_errors_open ON edi_errors (tenant_id, status) WHERE status = 'open';

-- =====================================================================
-- 3. PROCESSAMENTOS, CONFIRMAÇÕES E CANAIS
-- =====================================================================

CREATE TABLE edi_processing_runs (                -- cada leitura ou reprocessamento do arquivo
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    edi_file_id     uuid NOT NULL REFERENCES edi_files(id) ON DELETE CASCADE,
    run_no          int NOT NULL,
    trigger         text NOT NULL CHECK (trigger IN ('auto','manual_reprocess','mapping_change','partner_resend')),
    started_at      timestamptz NOT NULL DEFAULT now(),
    finished_at     timestamptz,
    outcome         text CHECK (outcome IN ('processed','partial','error','rejected')),
    messages_ok     int NOT NULL DEFAULT 0,
    messages_error  int NOT NULL DEFAULT 0,
    parser_version  text,
    triggered_by    uuid REFERENCES users(id),
    UNIQUE (edi_file_id, run_no)
);

CREATE TABLE edi_acknowledgements (               -- CONTRL / APERAK enviados ou recebidos
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    edi_file_id     uuid NOT NULL REFERENCES edi_files(id),        -- arquivo confirmado
    ack_file_id     uuid REFERENCES edi_files(id),                 -- arquivo do CONTRL/APERAK
    ack_type        text NOT NULL CHECK (ack_type IN ('CONTRL','APERAK')),
    direction       text NOT NULL CHECK (direction IN ('in','out')),
    result          text NOT NULL CHECK (result IN ('accepted','partially_accepted','rejected')),
    details         jsonb,                                         -- mensagens/erros reportados
    expected_by     timestamptz,                                   -- prazo do parceiro
    at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel_polls (                      -- varreduras de SFTP/AS2 (inclui "buscar agora")
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    connector_id    uuid NOT NULL REFERENCES integration_connectors(id),
    trigger         text NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule','manual')),
    polled_at       timestamptz NOT NULL DEFAULT now(),
    duration_ms     int,
    files_found     int NOT NULL DEFAULT 0,
    files_new       int NOT NULL DEFAULT 0,
    ok              boolean NOT NULL,
    error           text,
    triggered_by    uuid REFERENCES users(id)
);
CREATE INDEX ix_channel_polls ON channel_polls (connector_id, polled_at DESC);

CREATE TABLE connector_events (                   -- pausa, retomada, teste de conexão, mudança de saúde
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    connector_id    uuid NOT NULL REFERENCES integration_connectors(id),
    event_type      text NOT NULL CHECK (event_type IN ('paused','resumed','test','health_changed','config_changed')),
    ok              boolean,
    latency_ms      int,
    detail          text,
    user_id         uuid REFERENCES users(id),
    occurred_at     timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 4. AÇÕES SOBRE MENSAGENS E MÉTRICAS DO ACTIVEMQ
-- =====================================================================

CREATE TABLE integration_message_attempts (       -- cada tentativa de envio/leitura
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL,
    message_id      uuid NOT NULL REFERENCES integration_messages(id) ON DELETE CASCADE,
    attempt_no      int NOT NULL,
    started_at      timestamptz NOT NULL DEFAULT now(),
    latency_ms      int,
    ok              boolean NOT NULL,
    http_status     smallint,
    error_code      text,
    error           text,
    response_excerpt text
);
CREATE INDEX ix_msg_attempts ON integration_message_attempts (message_id, attempt_no);

CREATE TABLE integration_message_actions (        -- ações manuais (auditoria da tela)
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    message_id      uuid NOT NULL REFERENCES integration_messages(id),
    action          text NOT NULL CHECK (action IN ('retry','move_from_dlq','discard','edit_payload','pause_connector')),
    note            text,
    payload_before  jsonb,                            -- quando o payload é corrigido antes de reenviar
    user_id         uuid REFERENCES users(id),
    at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE broker_queue_metrics (               -- amostras das filas do ActiveMQ Artemis
    tenant_id       uuid NOT NULL,
    broker          text NOT NULL,                    -- artemis-01
    queue_name      text NOT NULL,                    -- tos.out.gate …
    sampled_at      timestamptz NOT NULL,
    pending         int NOT NULL,
    consumers       int NOT NULL,
    enqueued_total  bigint,
    dequeued_total  bigint,
    dlq_count       int NOT NULL DEFAULT 0,
    oldest_msg_age_s int,
    PRIMARY KEY (broker, queue_name, sampled_at)
);
-- SELECT create_hypertable('broker_queue_metrics', 'sampled_at');
-- SELECT add_retention_policy('broker_queue_metrics', INTERVAL '30 days');

-- =====================================================================
-- 5. VISÕES PARA A TELA
-- =====================================================================

-- Cartões de conectores: volume do dia, erros e último sucesso
CREATE VIEW v_connector_today AS
SELECT  c.tenant_id, c.id AS connector_id, COALESCE(c.name, c.vendor) AS name, c.system_type, c.protocol,
        c.paused, c.health,
        count(m.id) FILTER (WHERE m.created_at >= date_trunc('day', now()))                                         AS messages_today,
        count(m.id) FILTER (WHERE m.created_at >= date_trunc('day', now()) AND m.status IN ('failed','dead_letter')) AS errors_today,
        count(m.id) FILTER (WHERE m.status = 'dead_letter')                                                          AS in_dlq,
        max(m.processed_at) FILTER (WHERE m.status = 'acked')                                                        AS last_success_at,
        c.last_success_at AS connector_last_success_at
FROM    integration_connectors c
LEFT JOIN integration_messages m ON m.connector_id = c.id
GROUP BY c.id;

-- Lista de arquivos EDI com o resultado da leitura
CREATE VIEW v_edi_file_summary AS
SELECT  f.tenant_id, f.id AS edi_file_id, f.file_name, f.message_type, f.direction, p.name AS partner,
        f.channel_path, COALESCE(f.received_at, f.sent_at, f.created_at) AS at, f.status,
        f.messages_total, f.messages_created, f.messages_updated, f.messages_cancelled, f.messages_error,
        (SELECT count(*) FROM edi_errors e WHERE e.edi_file_id = f.id AND e.status = 'open') AS open_errors,
        f.reprocess_count,
        (SELECT a.result FROM edi_acknowledgements a WHERE a.edi_file_id = f.id ORDER BY a.at DESC LIMIT 1) AS last_ack
FROM    edi_files f
LEFT JOIN edi_partners p ON p.id = f.partner_id;

-- Mensagens que exigem ação (DLQ e retentando)
CREATE VIEW v_messages_needing_action AS
SELECT  m.tenant_id, m.id, m.created_at, m.direction, c.system_type, m.message_type, m.correlation_id,
        m.attempts, m.status, m.error_code, m.last_error, m.queue_name
FROM    integration_messages m
JOIN    integration_connectors c ON c.id = m.connector_id
WHERE   m.status IN ('failed','dead_letter');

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
