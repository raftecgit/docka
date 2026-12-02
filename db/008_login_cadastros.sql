-- =====================================================================
--  Migração 008 – Login na API e permissões dos cadastros
--  Aplica-se sobre 001 a 007. Rodar como postgres (superusuário).
--  Acrescenta:
--   - permissões registry.view / registry.manage (telas de Cadastros)
--   - sessão "manter conectado" (user_sessions.remember)
--   - índices para achar a sessão pelo hash do cookie e o usuário pelo e-mail
--   - leitura do nome do cliente pelo serviço de login (app_auth)
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM permissions WHERE code = 'registry.manage') THEN
        RAISE EXCEPTION 'A migração 008 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'locales') THEN
        RAISE EXCEPTION 'Aplique antes as migrações 001 a 007, na ordem.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 008 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- 1. Permissões dos cadastros
INSERT INTO permissions (code, module, description) VALUES
 ('registry.view',   'cadastros', 'Ver cadastros (empresas, motoristas, veículos)'),
 ('registry.manage', 'cadastros', 'Criar e alterar cadastros');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code
FROM roles r CROSS JOIN (VALUES ('registry.view'), ('registry.manage')) AS p(code)
WHERE r.tenant_id IS NULL AND r.code IN ('admin', 'supervisor');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'registry.view'
FROM roles r
WHERE r.tenant_id IS NULL AND r.code IN ('gate_operator', 'integration_analyst');

-- 2. Sessões
ALTER TABLE user_sessions ADD COLUMN remember boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN user_sessions.refresh_token_hash IS 'SHA-256 do valor do cookie de sessão (o valor em si nunca é gravado).';
CREATE UNIQUE INDEX ux_user_sessions_token ON user_sessions (refresh_token_hash) WHERE refresh_token_hash IS NOT NULL;

-- 3. Login pelo e-mail sem diferenciar maiúsculas
CREATE INDEX ix_users_email_lower ON users (lower(email)) WHERE deleted_at IS NULL;

-- 4. O serviço de login mostra o nome do cliente (quando o e-mail existe em mais de um)
GRANT SELECT ON tenants TO app_auth;

COMMIT;
