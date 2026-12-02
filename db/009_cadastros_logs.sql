-- =====================================================================
--  Migração 009 – Cadastros de motoristas e veículos, e tela de logs
--  Aplica-se sobre 001 a 008. Rodar como postgres (superusuário).
--  Acrescenta:
--   - permissões: drivers.approve (aprovar documentos) e audit.view (logs)
--   - dados do arquivo enviado (nome, tipo, tamanho, hash) em documentos e certificados
--   - situação, RENAVAM e data de cadastro nas carretas
--   - isolamento por cliente em driver_companies e login_attempts, que não tinham
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM permissions WHERE code = 'audit.view') THEN
        RAISE EXCEPTION 'A migração 009 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'registry.manage') THEN
        RAISE EXCEPTION 'Aplique antes a migração 008.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 009 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- 1. Permissões
INSERT INTO permissions (code, module, description) VALUES
 ('drivers.approve', 'cadastros',     'Aprovar ou reprovar documentos e motoristas'),
 ('audit.view',      'administracao', 'Ver logs de acesso, sessões e alterações');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'drivers.approve' FROM roles r WHERE r.tenant_id IS NULL AND r.code IN ('admin', 'supervisor');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'audit.view' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'admin';

-- 2. Arquivos enviados (o arquivo fica no armazenamento da API; aqui ficam os metadados)
ALTER TABLE driver_documents
    ADD COLUMN file_name    text,
    ADD COLUMN content_type text,
    ADD COLUMN size_bytes   int,
    ADD COLUMN sha256       char(64),
    ADD COLUMN uploaded_by  uuid REFERENCES users(id);
CREATE INDEX ix_driver_documents_driver ON driver_documents (driver_id, doc_type, created_at DESC);

ALTER TABLE vehicle_certificates
    ADD COLUMN file_name    text,
    ADD COLUMN content_type text,
    ADD COLUMN size_bytes   int,
    ADD COLUMN sha256       char(64),
    ADD COLUMN created_at   timestamptz NOT NULL DEFAULT now();
CREATE INDEX ix_vehicle_certificates_vehicle ON vehicle_certificates (vehicle_id) WHERE vehicle_id IS NOT NULL;
CREATE INDEX ix_vehicle_certificates_trailer ON vehicle_certificates (trailer_id) WHERE trailer_id IS NOT NULL;

-- 3. Carretas com situação (bloquear no gate) e RENAVAM, como os cavalos
ALTER TABLE trailers
    ADD COLUMN renavam    text,
    ADD COLUMN status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

-- 4. Isolamento por cliente onde faltava
--    driver_companies não tem tenant_id: a linha só aparece se o motorista for visível (ele já tem RLS)
ALTER TABLE driver_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE driver_companies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_companies
    USING (EXISTS (SELECT 1 FROM drivers d WHERE d.id = driver_companies.driver_id))
    WITH CHECK (EXISTS (SELECT 1 FROM drivers d WHERE d.id = driver_companies.driver_id));

--    login_attempts: a API (app_runtime) só vê as tentativas do próprio cliente; as de e-mail
--    inexistente (sem cliente) ficam só para o operador do sistema. O login (app_auth) não é afetado.
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON login_attempts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE INDEX ix_login_attempts_tenant ON login_attempts (tenant_id, occurred_at DESC);

CREATE INDEX ix_audit_tenant_time ON audit_log (tenant_id, occurred_at DESC);

-- 5. Certificados dos veículos entram na auditoria (aparecem no histórico do veículo)
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON vehicle_certificates
    FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

COMMIT;
