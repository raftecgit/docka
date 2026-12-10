-- =====================================================================
--  Docka – migração 027: solicitações ao terminal (fase 3)
--  Aplica-se sobre 001 a 026. Rodar como postgres (superusuário).
--
--  Um motor só para os pedidos do importador, exportador, despachante, armador e transportadora:
--  posicionamento, desova (armazém e DDC), redestinação, recebimento antecipado, transferência de
--  exportação, troca de sacado, desistência de exportação, certificado VGM, protocolo MAPA,
--  upload NVOCC e pré-averbação de transbordo. Os campos de cada tipo ficam em "data" (jsonb);
--  quais são e como se conferem está no código (packages/shared/src/requests.ts).
--  O terminal atende na fila: aceita (com data quando houver), pede correção, recusa ou conclui.
--  Cada passo fica no histórico e avisa a empresa que pediu (sininho e e-mail).
-- =====================================================================
BEGIN;

DO $$
BEGIN
    IF to_regclass('public.service_requests') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 027 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.electronic_registrations') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 026.';
    END IF;
END $$;

CREATE TABLE service_requests (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES tenants(id),
    facility_id          uuid NOT NULL REFERENCES facilities(id),
    number               text NOT NULL,
    type                 text NOT NULL CHECK (type ~ '^[a-z_]{3,40}$'),
    status               text NOT NULL DEFAULT 'submitted'
                         CHECK (status IN ('submitted', 'needs_info', 'accepted', 'done', 'refused', 'cancelled')),
    requester_company_id uuid NOT NULL REFERENCES companies(id),
    client_company_id    uuid REFERENCES companies(id),          -- despachante pedindo por um cliente
    created_by           uuid REFERENCES users(id),
    data                 jsonb NOT NULL DEFAULT '{}',
    key_value            text,                                   -- o que identifica o pedido na lista
    container_numbers    text[] NOT NULL DEFAULT '{}',
    vessel_visit_id      uuid REFERENCES vessel_visits(id),
    notes                text,
    term_accepted_at     timestamptz,
    scheduled_for        timestamptz,                            -- data marcada pelo terminal ao aceitar
    last_notes           text,                                   -- última palavra do terminal
    handled_by           uuid REFERENCES users(id),
    decided_at           timestamptz,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, number),
    CHECK (status <> 'accepted' OR decided_at IS NOT NULL)
);
CREATE INDEX ix_service_requests_queue ON service_requests (tenant_id, facility_id, status, created_at);
CREATE INDEX ix_service_requests_requester ON service_requests (requester_company_id, created_at DESC);
CREATE INDEX ix_service_requests_client ON service_requests (client_company_id) WHERE client_company_id IS NOT NULL;
CREATE INDEX ix_service_requests_containers ON service_requests USING gin (container_numbers);

CREATE TABLE service_request_events (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    request_id  uuid NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
    action      text NOT NULL CHECK (action IN ('created', 'accept', 'ask_info', 'refuse', 'done', 'reply', 'cancel', 'file')),
    status      text,                                            -- situação depois do passo
    notes       text,
    user_id     uuid REFERENCES users(id),
    by_terminal boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_service_request_events ON service_request_events (request_id, created_at);

CREATE TABLE service_request_files (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    request_id   uuid NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
    file_key     text NOT NULL,
    file_name    text NOT NULL,
    content_type text NOT NULL,
    size_bytes   integer NOT NULL,
    sha256       text NOT NULL,
    uploaded_by  uuid REFERENCES users(id),
    by_terminal  boolean NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_service_request_files ON service_request_files (request_id);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['service_requests','service_request_events','service_request_files'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON service_requests FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON service_requests FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('requests.create', 'portal', 'Fazer solicitações ao terminal (posicionamento, desova, transferência…) e acompanhá-las',
  '{"pt-BR":"Fazer solicitações ao terminal (posicionamento, desova, transferência…) e acompanhá-las","es":"Hacer solicitudes a la terminal (posicionamiento, vaciado, transferencia…) y seguirlas","en":"Make requests to the terminal (positioning, unstuffing, transfer…) and follow them"}'),
 ('requests.handle', 'operations', 'Atender a fila de solicitações dos clientes',
  '{"pt-BR":"Atender a fila de solicitações dos clientes","es":"Atender la cola de solicitudes de los clientes","en":"Handle the customer request queue"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('cargo_owner_user', 'requests.create'), ('customs_broker_user', 'requests.create'), ('shipping_line_user', 'requests.create'),
    ('carrier_admin', 'requests.create'), ('carrier_user', 'requests.create'),
    ('admin', 'requests.handle'), ('supervisor', 'requests.handle')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL;

-- ---------------------------------------------------------------------
-- Aviso para a empresa que pediu: {numero}, {tipo}, {situacao}, {mensagem} já vêm no idioma da pessoa
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'request_update', 'in_app', 'pt-BR', 'Solicitação {numero}: {situacao}', '{tipo}. {mensagem}'),
 (NULL, 'request_update', 'in_app', 'es',    'Solicitud {numero}: {situacao}', '{tipo}. {mensagem}'),
 (NULL, 'request_update', 'in_app', 'en',    'Request {numero}: {situacao}', '{tipo}. {mensagem}'),
 (NULL, 'request_update', 'email',  'pt-BR', 'Solicitação {numero} ({tipo}): {situacao}', 'O terminal atualizou a sua solicitação {numero} ({tipo}): {situacao}. {mensagem}'),
 (NULL, 'request_update', 'email',  'es',    'Solicitud {numero} ({tipo}): {situacao}', 'La terminal actualizó su solicitud {numero} ({tipo}): {situacao}. {mensagem}'),
 (NULL, 'request_update', 'email',  'en',    'Request {numero} ({tipo}): {situacao}', 'The terminal updated your request {numero} ({tipo}): {situacao}. {mensagem}');

COMMIT;
