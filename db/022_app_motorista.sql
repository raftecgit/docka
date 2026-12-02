-- =====================================================================
--  Migração 022 – App do motorista (web app para celular)
--  Aplica-se sobre 001 a 021. Rodar como postgres (superusuário).
--
--  - O motorista entra com o CPF (ou documento estrangeiro) e um código de 6 dígitos enviado por SMS.
--    No primeiro acesso o Docka cria para ele um usuário do tipo "driver" (perfil Motorista).
--  - "Cheguei": o próprio motorista registra a chegada no pré-gate (arrival_method 'app').
--  - O operador do gate chama o motorista pelo app para uma pista (called_at / called_lane_id).
--  - Notificações no celular (Web Push): inscrições por aparelho e o par de chaves VAPID do servidor.
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.web_push_subscriptions') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 022 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.notification_preferences') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 021.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Chegada pelo app e chamada para o gate
-- ---------------------------------------------------------------------
ALTER TABLE truck_visits DROP CONSTRAINT IF EXISTS truck_visits_arrival_method_check;
ALTER TABLE truck_visits ADD CONSTRAINT truck_visits_arrival_method_check
    CHECK (arrival_method IN ('geofence', 'qr_scan', 'qr_present', 'ocr', 'manual', 'app'));

ALTER TABLE truck_visits
    ADD COLUMN called_at       timestamptz,                         -- operador chamou o motorista pelo app
    ADD COLUMN called_lane_id  uuid REFERENCES facility_areas(id),
    ADD COLUMN called_by       uuid REFERENCES users(id),
    ADD COLUMN checkin_distance_m int;                              -- distância até o terminal no "Cheguei" (se o celular informou)

-- ---------------------------------------------------------------------
-- 2. Notificações no celular (Web Push)
-- ---------------------------------------------------------------------
CREATE TABLE web_push_subscriptions (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants(id),
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint      text NOT NULL UNIQUE,
    p256dh        text NOT NULL,
    auth          text NOT NULL,
    user_agent    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_used_at  timestamptz
);
CREATE INDEX ix_web_push_user ON web_push_subscriptions (user_id);
ALTER TABLE web_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE web_push_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON web_push_subscriptions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Par de chaves VAPID do servidor (gerado pela API na primeira vez). Não é de nenhum cliente.
CREATE TABLE server_keys (
    name         text PRIMARY KEY,
    public_key   text NOT NULL,
    private_key  text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON server_keys FROM app_readonly;
GRANT SELECT, INSERT ON server_keys TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON web_push_subscriptions TO app_runtime;
GRANT SELECT ON web_push_subscriptions TO app_readonly;

-- ---------------------------------------------------------------------
-- 3. Login do motorista: o serviço de login procura o motorista pelo documento (em todos os clientes)
-- ---------------------------------------------------------------------
GRANT SELECT ON drivers TO app_auth;

-- ---------------------------------------------------------------------
-- 4. Modelos de mensagem do app (push): os que faltavam
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'go_to_gate', 'push', 'pt-BR', 'Pode seguir para o gate', '{ref}: dirija-se ao {gate}. Tenha o QR Code em mãos.'),
 (NULL, 'go_to_gate', 'push', 'es',    'Puede ir al gate', '{ref}: diríjase al {gate}. Tenga a mano el código QR.'),
 (NULL, 'go_to_gate', 'push', 'en',    'Proceed to the gate', '{ref}: go to {gate}. Have your QR code ready.')
ON CONFLICT (tenant_id, code, channel, locale) DO UPDATE SET subject = EXCLUDED.subject, body = EXCLUDED.body;

COMMIT;
