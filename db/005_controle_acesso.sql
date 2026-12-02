-- =====================================================================
--  Migração 005 – Controle de acesso (tela de Login e perfis)
--  Aplica-se sobre 001 a 004.
--  Acrescenta: política de senha por cliente, histórico de senhas,
--  bloqueio por tentativas, MFA (TOTP/SMS/e-mail) e códigos de recuperação,
--  SSO (SAML/OIDC), tokens de uso único (convite, redefinição, OTP),
--  dispositivos confiáveis, sessões, tentativas de login, alertas de
--  segurança, catálogo de permissões por módulo, papéis padrão e
--  aceite de termos (LGPD).
--
--  Regra: senhas, tokens e códigos são guardados SOMENTE como hash
--  (argon2id/bcrypt na aplicação). Segredos TOTP ficam cifrados.
-- =====================================================================

BEGIN;

-- =====================================================================
-- 1. POLÍTICA DE SENHA E SESSÃO POR CLIENTE
-- =====================================================================

CREATE TABLE security_policies (
    tenant_id               uuid PRIMARY KEY REFERENCES tenants(id),
    password_min_length     int  NOT NULL DEFAULT 12,
    require_upper_lower     boolean NOT NULL DEFAULT true,
    require_digit           boolean NOT NULL DEFAULT true,
    require_symbol          boolean NOT NULL DEFAULT true,
    password_history_count  int  NOT NULL DEFAULT 5,       -- "diferente das últimas 5"
    password_max_age_days   int,                           -- null = sem expiração
    lockout_threshold       int  NOT NULL DEFAULT 5,       -- tentativas erradas
    lockout_minutes         int  NOT NULL DEFAULT 15,
    mfa_required            boolean NOT NULL DEFAULT true,
    mfa_methods_allowed     text[] NOT NULL DEFAULT '{totp,sms,email}',
    trusted_device_days     int  NOT NULL DEFAULT 30,
    session_idle_minutes    int  NOT NULL DEFAULT 30,
    session_max_hours       int  NOT NULL DEFAULT 12,
    remember_me_days        int  NOT NULL DEFAULT 14,
    reset_token_minutes     int  NOT NULL DEFAULT 30,
    invite_token_hours      int  NOT NULL DEFAULT 72,
    allowed_ip_ranges       cidr[],                         -- restrição opcional (ex.: rede do terminal)
    updated_at              timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 2. AJUSTES EM USUÁRIOS E PAPÉIS
-- =====================================================================

ALTER TABLE users
    ADD COLUMN failed_attempts      int NOT NULL DEFAULT 0,
    ADD COLUMN locked_until         timestamptz,
    ADD COLUMN password_changed_at  timestamptz,
    ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
    ADD COLUMN mfa_method           text CHECK (mfa_method IN ('totp','sms','email')),
    ADD COLUMN mfa_enrolled_at      timestamptz,
    ADD COLUMN phone_verified_at    timestamptz,
    ADD COLUMN email_verified_at    timestamptz,
    ADD COLUMN invited_by           uuid REFERENCES users(id),
    ADD COLUMN invited_at           timestamptz,
    ADD COLUMN last_login_ip        inet,
    ADD COLUMN deleted_at           timestamptz,
    ADD COLUMN user_type            text NOT NULL DEFAULT 'staff' CHECK (user_type IN ('staff','carrier','driver','customer','api'));

ALTER TABLE user_roles
    ADD COLUMN granted_by  uuid REFERENCES users(id),
    ADD COLUMN granted_at  timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN valid_until timestamptz;

ALTER TABLE roles
    ADD COLUMN description text,
    ADD COLUMN is_system   boolean NOT NULL DEFAULT false,
    ADD COLUMN home_screen text;                            -- tela inicial do perfil (Painel, Gate …)
CREATE UNIQUE INDEX ux_roles_code ON roles (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), code);

CREATE TABLE password_history (
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    password_hash   text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_pwd_history ON password_history (user_id, created_at DESC);

-- =====================================================================
-- 3. PERMISSÕES POR MÓDULO
-- =====================================================================

CREATE TABLE permissions (                        -- catálogo global
    code            text PRIMARY KEY,                 -- gate.operate
    module          text NOT NULL,                    -- gate
    description     text NOT NULL
);

CREATE TABLE role_permissions (
    role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_code text NOT NULL REFERENCES permissions(code),
    PRIMARY KEY (role_id, permission_code)
);
COMMENT ON COLUMN roles.permissions IS 'Legado da 001: usar role_permissions.';

INSERT INTO permissions (code, module, description) VALUES
 ('dashboard.view',        'painel',        'Ver o painel da operação'),
 ('slots.view',            'janelas',       'Ver janelas e capacidade'),
 ('slots.manage',          'janelas',       'Alterar capacidade, fechar e reabrir janelas'),
 ('bookings.view',         'navios',        'Ver navios, viagens e bookings'),
 ('bookings.manage',       'navios',        'Editar bookings e deadlines'),
 ('appointments.view',     'agendamentos',  'Ver agendamentos'),
 ('appointments.create',   'agendamentos',  'Criar e remarcar agendamentos'),
 ('appointments.cancel',   'agendamentos',  'Cancelar agendamentos'),
 ('gate.operate',          'gate',          'Operar pistas do gate (liberar, recusar, balcão)'),
 ('gate.override',         'gate',          'Liberar com ressalva / passar por cima de bloqueio'),
 ('warehouse.operate',     'armazem',       'Operar docas, trabalhos e pátio do armazém'),
 ('vehicles.operate',      'veiculos',      'Operar cegonhas, rampas e pátio de veículos'),
 ('liquid.operate',        'liquidos',      'Operar baias, skids e tanques'),
 ('drybulk.operate',       'graos',         'Operar tombadores, bicas, tulhas e classificação'),
 ('rail.operate',          'ferrovia',      'Operar composições e vagões'),
 ('rail.release',          'ferrovia',      'Liberar partida de composição'),
 ('integrations.view',     'integracoes',   'Ver conectores, filas e arquivos EDI'),
 ('integrations.manage',   'integracoes',   'Pausar conectores, reprocessar EDI, mover da DLQ'),
 ('reports.view',          'relatorios',    'Ver relatórios'),
 ('users.manage',          'administracao', 'Convidar usuários e atribuir perfis'),
 ('security.manage',       'administracao', 'Alterar política de senha, SSO e sessões'),
 ('carrier.portal',        'portal',        'Portal da transportadora: agendar e acompanhar'),
 ('driver.app',            'app',           'App do motorista');

-- Papéis padrão do sistema (tenant_id nulo = disponíveis para todos os clientes)
INSERT INTO roles (tenant_id, code, name, description, is_system, home_screen) VALUES
 (NULL, 'admin',               'Administrador',              'Acesso total, inclusive usuários e segurança', true, 'Painel'),
 (NULL, 'supervisor',          'Supervisor de operações',    'Visão e operação de todos os módulos',        true, 'Painel'),
 (NULL, 'gate_operator',       'Operador de gate',           'Console do gate e agendamentos',              true, 'Gate'),
 (NULL, 'warehouse_operator',  'Operador de armazém',        'Armazém, docas e pátio reservado',            true, 'Armazem'),
 (NULL, 'bulk_operator',       'Operador de granéis',        'Líquidos e grãos',                            true, 'Graos'),
 (NULL, 'rail_operator',       'Operador ferroviário',       'Composições e vagões',                        true, 'Ferrovia'),
 (NULL, 'integration_analyst', 'Analista de integrações',    'Conectores, filas e EDI',                     true, 'Integracoes'),
 (NULL, 'carrier_admin',       'Transportadora – gestor',    'Portal da transportadora e seus motoristas',  true, 'Agendamentos'),
 (NULL, 'driver',              'Motorista',                  'Somente o app do motorista',                  true, NULL);

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r CROSS JOIN permissions p
WHERE r.tenant_id IS NULL AND (
     (r.code = 'admin'               AND p.code NOT IN ('carrier.portal','driver.app'))
  OR (r.code = 'supervisor'          AND p.code NOT IN ('users.manage','security.manage','carrier.portal','driver.app','integrations.manage'))
  OR (r.code = 'gate_operator'       AND p.code IN ('dashboard.view','slots.view','appointments.view','appointments.create','gate.operate'))
  OR (r.code = 'warehouse_operator'  AND p.code IN ('dashboard.view','appointments.view','warehouse.operate'))
  OR (r.code = 'bulk_operator'       AND p.code IN ('dashboard.view','appointments.view','liquid.operate','drybulk.operate'))
  OR (r.code = 'rail_operator'       AND p.code IN ('dashboard.view','bookings.view','rail.operate','rail.release'))
  OR (r.code = 'integration_analyst' AND p.code IN ('dashboard.view','bookings.view','integrations.view','integrations.manage','reports.view'))
  OR (r.code = 'carrier_admin'       AND p.code IN ('carrier.portal','appointments.view','appointments.create','appointments.cancel'))
  OR (r.code = 'driver'              AND p.code IN ('driver.app'))
);

-- =====================================================================
-- 4. SSO (SAML / OIDC)
-- =====================================================================

CREATE TABLE identity_providers (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    name            text NOT NULL,                    -- "SSO da empresa"
    protocol        text NOT NULL CHECK (protocol IN ('saml','oidc')),
    issuer          text NOT NULL,
    metadata_url    text,
    sso_url         text,
    client_id       text,
    client_secret_ref text,                           -- referência ao cofre
    certificate_pem text,
    email_domains   text[] NOT NULL DEFAULT '{}',     -- usuários @empresa.com.br vão direto ao SSO
    jit_provisioning boolean NOT NULL DEFAULT false,  -- cria o usuário no primeiro login
    default_role_id uuid REFERENCES roles(id),
    enforce_sso     boolean NOT NULL DEFAULT false,   -- proíbe senha local para esses domínios
    active          boolean NOT NULL DEFAULT true
);

CREATE TABLE user_identities (                    -- vínculo usuário ↔ conta no provedor
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_id     uuid NOT NULL REFERENCES identity_providers(id),
    subject         text NOT NULL,                    -- NameID / sub
    last_login_at   timestamptz,
    UNIQUE (provider_id, subject)
);

-- =====================================================================
-- 5. MFA, TOKENS DE USO ÚNICO E DISPOSITIVOS
-- =====================================================================

CREATE TABLE mfa_recovery_codes (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash       text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    used_at         timestamptz
);

CREATE TABLE auth_tokens (                        -- convite, redefinição de senha, OTP por SMS/e-mail, OTP do motorista
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
    driver_id       uuid REFERENCES drivers(id),
    purpose         text NOT NULL CHECK (purpose IN ('invite','password_reset','email_verify','mfa_sms','mfa_email','driver_otp')),
    token_hash      text NOT NULL,
    channel         text CHECK (channel IN ('email','sms','whatsapp')),
    sent_to_masked  text,                             -- "•••• 4821"
    expires_at      timestamptz NOT NULL,
    used_at         timestamptz,
    attempts        int NOT NULL DEFAULT 0,
    max_attempts    int NOT NULL DEFAULT 5,
    requested_ip    inet,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(user_id, driver_id) = 1)
);
CREATE INDEX ix_auth_tokens_lookup ON auth_tokens (token_hash) WHERE used_at IS NULL;

CREATE TABLE trusted_devices (                    -- "confiar neste dispositivo por 30 dias"
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_hash     text NOT NULL,                    -- hash do cookie/identificador do dispositivo
    label           text,                             -- "Chrome · Windows"
    first_ip        inet,
    trusted_until   timestamptz NOT NULL,
    last_used_at    timestamptz,
    revoked_at      timestamptz,
    UNIQUE (user_id, device_hash)
);

-- =====================================================================
-- 6. SESSÕES, TENTATIVAS E ALERTAS
-- =====================================================================

CREATE TABLE user_sessions (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    facility_id     uuid REFERENCES facilities(id),   -- instalação escolhida após o login
    role_id         uuid REFERENCES roles(id),        -- perfil escolhido
    auth_method     text NOT NULL CHECK (auth_method IN ('password','sso','driver_otp','api')),
    mfa_passed      boolean NOT NULL DEFAULT false,
    trusted_device_id uuid REFERENCES trusted_devices(id),
    refresh_token_hash text,
    ip              inet,
    user_agent      text,
    geo_label       text,                             -- "Santos – SP"
    created_at      timestamptz NOT NULL DEFAULT now(),
    last_seen_at    timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz NOT NULL,
    revoked_at      timestamptz,
    revoke_reason   text CHECK (revoke_reason IN ('logout','idle_timeout','max_age','admin','password_change','not_me','user_disabled'))
);
CREATE INDEX ix_sessions_user_active ON user_sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_attempts (                     -- tudo que acontece na tela de login
    id              bigserial,
    tenant_id       uuid,                             -- pode ser nulo quando o e-mail não existe
    user_id         uuid,
    email_entered   text,
    result          text NOT NULL CHECK (result IN
                    ('success','bad_password','unknown_user','locked','disabled','mfa_required','mfa_success','mfa_failed',
                     'sso_success','sso_failed','reset_requested','reset_completed','invite_accepted','ip_blocked')),
    auth_method     text,
    ip              inet,
    user_agent      text,
    geo_label       text,
    occurred_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (occurred_at, id)
);
CREATE INDEX ix_login_attempts_user ON login_attempts (user_id, occurred_at DESC);
CREATE INDEX ix_login_attempts_ip ON login_attempts (ip, occurred_at DESC);
-- SELECT create_hypertable('login_attempts', 'occurred_at');
-- SELECT add_retention_policy('login_attempts', INTERVAL '365 days');

CREATE TABLE security_alerts (                    -- "Não fui eu", dispositivo novo, bloqueio, viagem impossível
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid REFERENCES users(id),
    alert_type      text NOT NULL CHECK (alert_type IN ('not_me','new_device','account_locked','impossible_travel','mfa_reset','role_escalation','many_failures_ip')),
    session_id      uuid REFERENCES user_sessions(id),
    details         jsonb,
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','closed')),
    notified_admin_at timestamptz,
    closed_by       uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 7. TERMOS E CONSENTIMENTO (LGPD)
-- =====================================================================

CREATE TABLE legal_documents (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid REFERENCES tenants(id),      -- null = documento do sistema
    doc_type        text NOT NULL CHECK (doc_type IN ('terms_of_use','privacy_policy','driver_data_policy')),
    version         text NOT NULL,
    content_url     text NOT NULL,
    published_at    timestamptz NOT NULL DEFAULT now(),
    requires_reacceptance boolean NOT NULL DEFAULT true,
    UNIQUE NULLS NOT DISTINCT (tenant_id, doc_type, version)
);

CREATE TABLE user_consents (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    user_id         uuid REFERENCES users(id),
    driver_id       uuid REFERENCES drivers(id),
    document_id     uuid NOT NULL REFERENCES legal_documents(id),
    accepted_at     timestamptz NOT NULL DEFAULT now(),
    ip              inet,
    revoked_at      timestamptz,
    CHECK (num_nonnulls(user_id, driver_id) = 1)
);

-- =====================================================================
-- 8. FUNÇÕES DE APOIO
-- =====================================================================

-- O usuário tem a permissão nesta instalação? (null em facility = qualquer)
CREATE FUNCTION has_permission(p_user uuid, p_permission text, p_facility uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1
        FROM users u
        JOIN user_roles ur      ON ur.user_id = u.id
        JOIN role_permissions rp ON rp.role_id = ur.role_id
        WHERE u.id = p_user
          AND u.status = 'active' AND u.deleted_at IS NULL
          AND (u.locked_until IS NULL OR u.locked_until < now())
          AND rp.permission_code = p_permission
          AND (ur.facility_id IS NULL OR p_facility IS NULL OR ur.facility_id = p_facility)
          AND (ur.valid_until IS NULL OR ur.valid_until > now())
    );
$$;

-- Registra senha errada e bloqueia conforme a política. Retorna as tentativas restantes (0 = bloqueado).
CREATE FUNCTION register_login_failure(p_user uuid, p_ip inet DEFAULT NULL)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE
    v_tenant uuid; v_threshold int; v_minutes int; v_attempts int;
BEGIN
    SELECT u.tenant_id INTO v_tenant FROM users u WHERE u.id = p_user;
    SELECT COALESCE(sp.lockout_threshold, 5), COALESCE(sp.lockout_minutes, 15)
      INTO v_threshold, v_minutes
      FROM (SELECT 1) x LEFT JOIN security_policies sp ON sp.tenant_id = v_tenant;

    UPDATE users SET failed_attempts = failed_attempts + 1 WHERE id = p_user
    RETURNING failed_attempts INTO v_attempts;

    INSERT INTO login_attempts (tenant_id, user_id, result, auth_method, ip)
    VALUES (v_tenant, p_user, CASE WHEN v_attempts >= v_threshold THEN 'locked' ELSE 'bad_password' END, 'password', p_ip);

    IF v_attempts >= v_threshold THEN
        UPDATE users SET locked_until = now() + make_interval(mins => v_minutes), failed_attempts = 0 WHERE id = p_user;
        INSERT INTO security_alerts (tenant_id, user_id, alert_type, details)
        VALUES (v_tenant, p_user, 'account_locked', jsonb_build_object('ip', p_ip::text, 'minutes', v_minutes));
        RETURN 0;
    END IF;
    RETURN v_threshold - v_attempts;
END $$;

-- Login bem-sucedido: zera tentativas e grava último acesso.
CREATE FUNCTION register_login_success(p_user uuid, p_ip inet DEFAULT NULL, p_method text DEFAULT 'password')
RETURNS void LANGUAGE sql AS $$
    UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = now(), last_login_ip = p_ip WHERE id = p_user;
    INSERT INTO login_attempts (tenant_id, user_id, result, auth_method, ip)
    SELECT tenant_id, id, CASE WHEN p_method = 'sso' THEN 'sso_success' ELSE 'success' END, p_method, p_ip FROM users WHERE id = p_user;
$$;

-- A nova senha repete alguma das últimas N? (a aplicação compara os hashes; aqui devolvemos os N últimos)
CREATE FUNCTION recent_password_hashes(p_user uuid)
RETURNS SETOF text LANGUAGE sql STABLE AS $$
    SELECT ph.password_hash FROM password_history ph
    JOIN users u ON u.id = ph.user_id
    LEFT JOIN security_policies sp ON sp.tenant_id = u.tenant_id
    WHERE ph.user_id = p_user
    ORDER BY ph.created_at DESC
    LIMIT (SELECT COALESCE(sp2.password_history_count, 5) FROM users u2 LEFT JOIN security_policies sp2 ON sp2.tenant_id = u2.tenant_id WHERE u2.id = p_user);
$$;

-- =====================================================================
-- 9. VISÕES
-- =====================================================================

CREATE VIEW v_user_effective_permissions AS
SELECT DISTINCT u.tenant_id, u.id AS user_id, u.email, r.code AS role_code, ur.facility_id, rp.permission_code
FROM users u
JOIN user_roles ur       ON ur.user_id = u.id AND (ur.valid_until IS NULL OR ur.valid_until > now())
JOIN roles r             ON r.id = ur.role_id
JOIN role_permissions rp ON rp.role_id = r.id
WHERE u.deleted_at IS NULL AND u.status = 'active';

CREATE VIEW v_active_sessions AS
SELECT s.tenant_id, s.id AS session_id, u.email, u.name, f.code AS facility, r.code AS role,
       s.auth_method, s.mfa_passed, s.ip, s.geo_label, s.user_agent, s.created_at, s.last_seen_at, s.expires_at
FROM user_sessions s
JOIN users u          ON u.id = s.user_id
LEFT JOIN facilities f ON f.id = s.facility_id
LEFT JOIN roles r      ON r.id = s.role_id
WHERE s.revoked_at IS NULL AND s.expires_at > now();

CREATE VIEW v_login_failures_by_ip AS            -- detectar força bruta
SELECT ip, count(*) AS failures, count(DISTINCT email_entered) AS distinct_emails, max(occurred_at) AS last_at
FROM login_attempts
WHERE result IN ('bad_password','unknown_user','mfa_failed') AND occurred_at > now() - interval '1 hour'
GROUP BY ip;

-- =====================================================================
-- 10. RLS
--  Tabelas com tenant_id recebem a política padrão.
--  Em roles e legal_documents, os registros do sistema (tenant_id nulo) ficam visíveis a todos.
--  login_attempts é lida só pelo serviço de autenticação (sem RLS por cliente: tenant pode ser nulo).
-- =====================================================================

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
      AND c.table_name NOT IN ('login_attempts')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = r.table_name AND policyname = 'tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'')::uuid)', r.table_name);
    END IF;
  END LOOP;
END $$;

DROP POLICY IF EXISTS tenant_isolation ON roles;
CREATE POLICY tenant_isolation ON roles USING (tenant_id IS NULL OR tenant_id = current_setting('app.tenant_id')::uuid);
DROP POLICY IF EXISTS tenant_isolation ON legal_documents;
CREATE POLICY tenant_isolation ON legal_documents USING (tenant_id IS NULL OR tenant_id = current_setting('app.tenant_id')::uuid);

COMMIT;
