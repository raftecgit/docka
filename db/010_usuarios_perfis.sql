-- =====================================================================
--  Migração 010 – Usuários, perfis e instalações
--  Aplica-se sobre 001 a 009. Rodar como postgres (superusuário).
--  Corrige e acrescenta:
--   - registros do sistema (perfis padrão, termos, bloqueios de IP globais) ficam
--     SÓ PARA LEITURA dos clientes; antes, a mesma regra valia para ler e para alterar
--   - isolamento por cliente em user_roles e role_permissions (não tinham)
--   - permissão facilities.manage (cadastro de instalações)
--   - e-mail de usuário único por cliente sem diferenciar maiúsculas
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM permissions WHERE code = 'facilities.manage') THEN
        RAISE EXCEPTION 'A migração 010 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'audit.view') THEN
        RAISE EXCEPTION 'Aplique antes a migração 009.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 010 com um usuário superusuário (ex.: postgres).';
    END IF;
    IF EXISTS (SELECT 1 FROM users GROUP BY tenant_id, lower(email) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Há usuários com o mesmo e-mail (diferindo só em maiúsculas) no mesmo cliente. Corrija antes de aplicar a 010.';
    END IF;
END $$;

-- 1. Registros do sistema: todos leem, só o próprio cliente altera os seus
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles', 'legal_documents', 'ip_blocklist'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_read ON %I FOR SELECT
                      USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
    EXECUTE format($p$CREATE POLICY tenant_write ON %I FOR ALL
                      USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                      WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- 2. Perfis de cada usuário: só de usuários do cliente, com perfil e instalação visíveis
ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_roles
    USING (EXISTS (SELECT 1 FROM users u WHERE u.id = user_roles.user_id))
    WITH CHECK (
        EXISTS (SELECT 1 FROM users u WHERE u.id = user_roles.user_id)
        AND EXISTS (SELECT 1 FROM roles r WHERE r.id = user_roles.role_id)
        AND (facility_id IS NULL OR EXISTS (SELECT 1 FROM facilities f WHERE f.id = user_roles.facility_id))
    );

-- 3. Permissões de cada perfil: lê as do sistema e as próprias; altera só as próprias
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON role_permissions FOR SELECT
    USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id));
CREATE POLICY tenant_write ON role_permissions FOR ALL
    USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id
                     AND r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid))
    WITH CHECK (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id
                          AND r.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid));

-- 4. Cadastro de instalações
INSERT INTO permissions (code, module, description) VALUES
 ('facilities.manage', 'administracao', 'Cadastrar e alterar instalações (terminais, armazéns, pátios)');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'facilities.manage' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'admin';

-- 5. E-mail único por cliente, sem diferenciar maiúsculas
UPDATE users SET email = lower(email) WHERE email <> lower(email);
CREATE UNIQUE INDEX ux_users_tenant_email_lower ON users (tenant_id, lower(email)) WHERE deleted_at IS NULL;

-- 6. Perfis próprios: descrição curta e data de criação
ALTER TABLE roles ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

COMMIT;
