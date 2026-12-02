-- =====================================================================
--  Migração 021 – Notificações e autoatendimento
--  Aplica-se sobre 001 a 020. Rodar como postgres (superusuário).
--
--  1. Entrega das notificações: aviso no sistema (sininho) e e-mail.
--     A API lê a fila (status 'queued'), monta o texto no idioma da pessoa e entrega.
--     Sem servidor de e-mail configurado, o e-mail fica 'held' (retido na caixa de saída).
--  2. Preferências: cada pessoa escolhe quais avisos também quer por e-mail.
--  3. Autoatendimento: "esqueci minha senha", convite por e-mail e, no portal,
--     a gestora da transportadora convida e desativa os colegas da própria empresa.
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'notifications' AND column_name = 'read_at') THEN
        RAISE EXCEPTION 'A migração 021 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.ix_truck_visits_appointment') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 020.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Fila de notificações
-- ---------------------------------------------------------------------
ALTER TABLE notifications
    ADD COLUMN recipient       text,                         -- e-mail usado no envio
    ADD COLUMN subject         text,                         -- texto já montado no idioma da pessoa
    ADD COLUMN body            text,
    ADD COLUMN error           text,                         -- motivo da última falha (para o administrador)
    ADD COLUMN read_at         timestamptz,                  -- aviso no sistema lido pela pessoa
    ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN source_id       uuid REFERENCES notifications(id) ON DELETE SET NULL;  -- e-mail gerado a partir de um aviso no sistema

ALTER TABLE notifications DROP CONSTRAINT notifications_status_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
    CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'read', 'held', 'skipped'));
-- held    = e-mail não enviado porque o servidor de e-mail (SMTP) não está configurado
-- skipped = não há como entregar (ex.: aviso para o app do motorista, que ainda não existe)

CREATE INDEX ix_notifications_queue  ON notifications (next_attempt_at) WHERE status = 'queued';
CREATE INDEX ix_notifications_inbox  ON notifications (user_id, created_at DESC) WHERE channel = 'in_app';
CREATE INDEX ix_notifications_outbox ON notifications (tenant_id, created_at DESC) WHERE channel = 'email';
CREATE INDEX ix_notifications_source ON notifications (source_id) WHERE source_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. Preferências de e-mail por pessoa (sem linha = padrão: recebe)
-- ---------------------------------------------------------------------
CREATE TABLE notification_preferences (
    tenant_id   uuid NOT NULL REFERENCES tenants(id),
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_code  text NOT NULL,
    email       boolean NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, event_code)
);
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_preferences
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON notification_preferences FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

-- o serviço de login grava os e-mails de senha e convite e descobre quais clientes têm fila
GRANT SELECT, INSERT ON notifications TO app_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_preferences TO app_runtime;
GRANT SELECT ON notification_preferences TO app_readonly;

-- ---------------------------------------------------------------------
-- 3. Modelos de mensagem: aviso no sistema e e-mail
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'appointment_confirmed',   'in_app', 'pt-BR', 'Agendamento confirmado', '{ref}: janela {janela} em {terminal}.'),
 (NULL, 'appointment_confirmed',   'in_app', 'es',    'Turno confirmado', '{ref}: ventana {janela} en {terminal}.'),
 (NULL, 'appointment_confirmed',   'in_app', 'en',    'Appointment confirmed', '{ref}: slot {janela} at {terminal}.'),
 (NULL, 'appointment_rescheduled', 'in_app', 'pt-BR', 'Agendamento remarcado', '{ref}: nova janela {janela} em {terminal}.'),
 (NULL, 'appointment_rescheduled', 'in_app', 'es',    'Turno reprogramado', '{ref}: nueva ventana {janela} en {terminal}.'),
 (NULL, 'appointment_rescheduled', 'in_app', 'en',    'Appointment rescheduled', '{ref}: new slot {janela} at {terminal}.'),
 (NULL, 'appointment_cancelled',   'in_app', 'pt-BR', 'Agendamento cancelado', '{ref} ({janela}) foi cancelado: {motivo}.'),
 (NULL, 'appointment_cancelled',   'in_app', 'es',    'Turno cancelado', '{ref} ({janela}) fue cancelado: {motivo}.'),
 (NULL, 'appointment_cancelled',   'in_app', 'en',    'Appointment cancelled', '{ref} ({janela}) was cancelled: {motivo}.'),
 (NULL, 'gate_in',                 'in_app', 'pt-BR', 'Caminhão entrou no terminal', '{ref}: entrada liberada em {terminal}. Destino: {destino}.'),
 (NULL, 'gate_in',                 'in_app', 'es',    'El camión ingresó a la terminal', '{ref}: ingreso liberado en {terminal}. Destino: {destino}.'),
 (NULL, 'gate_in',                 'in_app', 'en',    'Truck entered the terminal', '{ref}: entry cleared at {terminal}. Destination: {destino}.'),
 (NULL, 'gate_reject',             'in_app', 'pt-BR', 'Entrada recusada no gate', '{ref}: a entrada em {terminal} foi recusada: {motivo}.'),
 (NULL, 'gate_reject',             'in_app', 'es',    'Ingreso rechazado en el gate', '{ref}: el ingreso a {terminal} fue rechazado: {motivo}.'),
 (NULL, 'gate_reject',             'in_app', 'en',    'Entry refused at the gate', '{ref}: entry to {terminal} was refused: {motivo}.'),

 (NULL, 'appointment_confirmed',   'email', 'pt-BR', 'Agendamento {ref} confirmado', 'O agendamento {ref} está confirmado para a janela {janela} em {terminal}.'),
 (NULL, 'appointment_confirmed',   'email', 'es',    'Turno {ref} confirmado', 'El turno {ref} está confirmado para la ventana {janela} en {terminal}.'),
 (NULL, 'appointment_confirmed',   'email', 'en',    'Appointment {ref} confirmed', 'Appointment {ref} is confirmed for slot {janela} at {terminal}.'),
 (NULL, 'appointment_rescheduled', 'email', 'pt-BR', 'Agendamento {ref} remarcado', 'O agendamento {ref} foi remarcado para a janela {janela} em {terminal}.'),
 (NULL, 'appointment_rescheduled', 'email', 'es',    'Turno {ref} reprogramado', 'El turno {ref} fue reprogramado para la ventana {janela} en {terminal}.'),
 (NULL, 'appointment_rescheduled', 'email', 'en',    'Appointment {ref} rescheduled', 'Appointment {ref} was moved to slot {janela} at {terminal}.'),
 (NULL, 'appointment_cancelled',   'email', 'pt-BR', 'Agendamento {ref} cancelado', 'O agendamento {ref} (janela {janela} em {terminal}) foi cancelado. Motivo: {motivo}.'),
 (NULL, 'appointment_cancelled',   'email', 'es',    'Turno {ref} cancelado', 'El turno {ref} (ventana {janela} en {terminal}) fue cancelado. Motivo: {motivo}.'),
 (NULL, 'appointment_cancelled',   'email', 'en',    'Appointment {ref} cancelled', 'Appointment {ref} (slot {janela} at {terminal}) was cancelled. Reason: {motivo}.'),
 (NULL, 'gate_in',                 'email', 'pt-BR', '{ref}: caminhão entrou no terminal', 'O caminhão do agendamento {ref} entrou em {terminal}. Destino: {destino}.'),
 (NULL, 'gate_in',                 'email', 'es',    '{ref}: el camión ingresó a la terminal', 'El camión del turno {ref} ingresó a {terminal}. Destino: {destino}.'),
 (NULL, 'gate_in',                 'email', 'en',    '{ref}: truck entered the terminal', 'The truck for appointment {ref} entered {terminal}. Destination: {destino}.'),
 (NULL, 'gate_reject',             'email', 'pt-BR', '{ref}: entrada recusada no gate', 'A entrada do agendamento {ref} em {terminal} foi recusada. Motivo: {motivo}.'),
 (NULL, 'gate_reject',             'email', 'es',    '{ref}: ingreso rechazado en el gate', 'El ingreso del turno {ref} a {terminal} fue rechazado. Motivo: {motivo}.'),
 (NULL, 'gate_reject',             'email', 'en',    '{ref}: entry refused at the gate', 'Entry for appointment {ref} at {terminal} was refused. Reason: {motivo}.'),
 (NULL, 'driver_pending',          'in_app', 'pt-BR', 'Motorista aguardando aprovação', '{empresa} cadastrou {motorista}. Confira os documentos e aprove em Cadastros › Motoristas.'),
 (NULL, 'driver_pending',          'in_app', 'es',    'Conductor pendiente de aprobación', '{empresa} registró a {motorista}. Revise los documentos y apruebe en Registros › Conductores.'),
 (NULL, 'driver_pending',          'in_app', 'en',    'Driver awaiting approval', '{empresa} registered {motorista}. Check the documents and approve in Registry › Drivers.'),
 (NULL, 'driver_pending',          'email', 'pt-BR', 'Motorista aguardando aprovação: {motorista}', '{empresa} cadastrou o motorista {motorista} pelo portal. Confira os documentos e aprove em Cadastros › Motoristas.'),
 (NULL, 'driver_pending',          'email', 'es',    'Conductor pendiente de aprobación: {motorista}', '{empresa} registró al conductor {motorista} en el portal. Revise los documentos y apruebe en Registros › Conductores.'),
 (NULL, 'driver_pending',          'email', 'en',    'Driver awaiting approval: {motorista}', '{empresa} registered driver {motorista} through the portal. Check the documents and approve in Registry › Drivers.'),
 (NULL, 'slot_notice',             'email', 'pt-BR', 'Aviso do terminal: janela {janela}', 'Janela {janela} em {terminal}: {mensagem}'),
 (NULL, 'slot_notice',             'email', 'es',    'Aviso de la terminal: ventana {janela}', 'Ventana {janela} en {terminal}: {mensagem}'),
 (NULL, 'slot_notice',             'email', 'en',    'Terminal notice: slot {janela}', 'Slot {janela} at {terminal}: {mensagem}')
ON CONFLICT DO NOTHING;

-- Senha e convite: prazo vindo da política do cliente e nome do cliente (o mesmo e-mail pode estar em mais de um)
UPDATE notification_templates SET subject = x.subject, body = x.body
  FROM (VALUES
   ('password_reset', 'pt-BR', 'Crie uma nova senha no Docka', 'Olá, {nome}. Recebemos um pedido para criar uma nova senha da sua conta no Docka ({cliente}). Use o link a seguir em até {minutos} minutos: {link} Se não foi você, ignore este e-mail: a senha atual continua valendo.'),
   ('password_reset', 'es',    'Cree una nueva contraseña en Docka', 'Hola, {nome}. Recibimos un pedido para crear una nueva contraseña de su cuenta en Docka ({cliente}). Use el siguiente enlace en un plazo de {minutos} minutos: {link} Si no fue usted, ignore este correo: la contraseña actual sigue valiendo.'),
   ('password_reset', 'en',    'Create a new Docka password', 'Hi {nome}. We received a request to create a new password for your Docka account ({cliente}). Use the link below within {minutos} minutes: {link} If this wasn''t you, ignore this email: your current password still works.'),
   ('invite',         'pt-BR', 'Convite para o Docka ({empresa})', '{convidante} convidou você para acessar o Docka pela {empresa}. Crie sua senha em até {horas} horas: {link}'),
   ('invite',         'es',    'Invitación a Docka ({empresa})', '{convidante} le invitó a acceder a Docka en nombre de {empresa}. Cree su contraseña en un plazo de {horas} horas: {link}'),
   ('invite',         'en',    'Invitation to Docka ({empresa})', '{convidante} invited you to access Docka on behalf of {empresa}. Create your password within {horas} hours: {link}')
  ) AS x(code, locale, subject, body)
 WHERE notification_templates.tenant_id IS NULL AND notification_templates.channel = 'email'
   AND notification_templates.code = x.code AND notification_templates.locale = x.locale;

-- ---------------------------------------------------------------------
-- 4. Permissões e perfil de operador da transportadora
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('notifications.outbox', 'administracao', 'Ver a caixa de saída de e-mails e reenviar',
  '{"pt-BR":"Ver a caixa de saída de e-mails e reenviar","es":"Ver la bandeja de salida de correos y reenviar","en":"View the email outbox and resend"}'),
 ('carrier.users', 'portal', 'Convidar e desativar usuários da própria transportadora',
  '{"pt-BR":"Convidar e desativar usuários da própria transportadora","es":"Invitar y desactivar usuarios del propio transportista","en":"Invite and disable users of their own carrier"}');

INSERT INTO roles (tenant_id, code, name, description, is_system, home_screen, name_i18n, description_i18n) VALUES
 (NULL, 'carrier_user', 'Transportadora – operador', 'Portal da transportadora, sem gerenciar usuários', true, 'Agendamentos',
  '{"pt-BR":"Transportadora – operador","es":"Transportista – operador","en":"Carrier operator"}',
  '{"pt-BR":"Portal da transportadora, sem gerenciar usuários","es":"Portal del transportista, sin gestionar usuarios","en":"Carrier portal, without managing users"}');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'notifications.outbox' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'admin';
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'carrier.users' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'carrier_admin';
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, rp.permission_code FROM roles r, role_permissions rp JOIN roles src ON src.id = rp.role_id
 WHERE r.tenant_id IS NULL AND r.code = 'carrier_user'
   AND src.tenant_id IS NULL AND src.code = 'carrier_admin' AND rp.permission_code <> 'carrier.users';

COMMIT;
