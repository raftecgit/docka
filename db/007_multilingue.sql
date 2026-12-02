-- =====================================================================
--  Migração 007 – Sistema multilíngue (português, espanhol, inglês)
--  Aplica-se sobre 001 a 006.
--   1. Cadastro de idiomas e idioma por cliente, usuário, motorista e empresa
--   2. Traduções dos cadastros de referência (campos *_i18n em jsonb)
--   3. Termos e política de privacidade por idioma
--   4. Modelos de notificação (push, WhatsApp, SMS, e-mail) por idioma
--   5. Motoristas estrangeiros (Mercosul): documento de identidade e habilitação de outros países
--   6. Funções i18n() e render_template() com cadeia de idiomas alternativos
--
--  Os textos da INTERFACE (botões, menus, mensagens) ficam nos catálogos
--  pt-BR.json, es.json e en.json da aplicação; aqui ficam só os dados.
-- =====================================================================

BEGIN;

-- =====================================================================
-- 0. VERIFICAÇÃO INICIAL
--    Se algo estiver faltando, a migração para aqui com uma mensagem clara
--    (em vez do erro genérico 25P02 "current transaction is aborted").
-- =====================================================================
DO $$
DECLARE
    v_missing text := '';
    v_bad text;
BEGIN
    IF to_regclass('public.locales') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 007 já foi aplicada neste banco (a tabela locales já existe). Não é preciso rodar de novo.';
    END IF;

    -- itens criados pelas migrações anteriores e usados aqui
    IF to_regclass('public.tenants')               IS NULL THEN v_missing := v_missing || E'\n - tabela tenants (migração 001)'; END IF;
    IF to_regclass('public.products')              IS NULL THEN v_missing := v_missing || E'\n - tabela products (migração 002)'; END IF;
    IF to_regclass('public.wagon_types')           IS NULL THEN v_missing := v_missing || E'\n - tabela wagon_types (migração 003)'; END IF;
    IF to_regclass('public.permissions')           IS NULL THEN v_missing := v_missing || E'\n - tabela permissions (migração 005)'; END IF;
    IF to_regclass('public.legal_documents')       IS NULL THEN v_missing := v_missing || E'\n - tabela legal_documents (migração 005)'; END IF;
    IF to_regclass('public.company_contacts')      IS NULL THEN v_missing := v_missing || E'\n - tabela company_contacts (migração 006)'; END IF;
    IF to_regclass('public.iso_container_types')   IS NULL THEN v_missing := v_missing || E'\n - tabela iso_container_types (migração 006)'; END IF;
    IF to_regprocedure('public.seed_tenant_defaults(uuid)') IS NULL THEN v_missing := v_missing || E'\n - função seed_tenant_defaults (migração 006)'; END IF;
    IF to_regprocedure('public.trg_audit_row()')            IS NULL THEN v_missing := v_missing || E'\n - função trg_audit_row (migração 006)'; END IF;
    IF to_regprocedure('public.trg_set_updated_at()')       IS NULL THEN v_missing := v_missing || E'\n - função trg_set_updated_at (migração 006)'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime')  THEN v_missing := v_missing || E'\n - papel de banco app_runtime (migração 006)'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth')     THEN v_missing := v_missing || E'\n - papel de banco app_auth (migração 006; criar papel com BYPASSRLS exige usuário superusuário)'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_readonly') THEN v_missing := v_missing || E'\n - papel de banco app_readonly (migração 006)'; END IF;
    IF v_missing <> '' THEN
        RAISE EXCEPTION 'Faltam itens das migrações anteriores. Aplique-as na ordem (001 a 006) antes da 007. Faltando:%', v_missing;
    END IF;

    -- idiomas gravados fora do padrão (ex.: pt_BR, pt-br, PT) impediriam as chaves estrangeiras
    SELECT string_agg(DISTINCT x, ', ') INTO v_bad FROM (
        SELECT locale AS x FROM tenants WHERE locale NOT IN ('pt-BR','es','en')
        UNION SELECT locale FROM users WHERE locale NOT IN ('pt-BR','es','en')
    ) q;
    IF v_bad IS NOT NULL THEN
        RAISE EXCEPTION 'Há idiomas fora do padrão em tenants/users: %. Use pt-BR, es ou en. Ex.: UPDATE users SET locale = ''pt-BR'' WHERE locale = ''pt_BR'';', v_bad;
    END IF;
END $$;

-- =====================================================================
-- 1. IDIOMAS
-- =====================================================================

CREATE TABLE locales (
    code            text PRIMARY KEY,                 -- BCP 47
    name_pt         text NOT NULL,
    native_name     text NOT NULL,
    fallback        text REFERENCES locales(code),    -- idioma usado quando falta tradução
    active          boolean NOT NULL DEFAULT true
);
INSERT INTO locales (code, name_pt, native_name, fallback) VALUES ('pt-BR', 'Português (Brasil)', 'Português', NULL);
INSERT INTO locales (code, name_pt, native_name, fallback) VALUES
 ('es', 'Espanhol', 'Español', 'pt-BR'),
 ('en', 'Inglês',   'English', 'pt-BR');

ALTER TABLE tenants
    ADD CONSTRAINT tenants_locale_fk FOREIGN KEY (locale) REFERENCES locales(code),
    ADD COLUMN enabled_locales text[] NOT NULL DEFAULT '{pt-BR,es,en}';
ALTER TABLE users
    ADD CONSTRAINT users_locale_fk FOREIGN KEY (locale) REFERENCES locales(code);
ALTER TABLE drivers
    ADD COLUMN locale text NOT NULL DEFAULT 'pt-BR' REFERENCES locales(code);
ALTER TABLE companies
    ADD COLUMN locale text NOT NULL DEFAULT 'pt-BR' REFERENCES locales(code);   -- idioma dos avisos à empresa
ALTER TABLE company_contacts
    ADD COLUMN locale text REFERENCES locales(code);                            -- null = idioma da empresa

-- =====================================================================
-- 2. TRADUÇÕES DOS CADASTROS DE REFERÊNCIA
--    Formato: {"pt-BR": "...", "es": "...", "en": "..."}
--    O campo original (name, description) continua sendo o texto em pt-BR.
-- =====================================================================

ALTER TABLE operation_types        ADD COLUMN name_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE products               ADD COLUMN name_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE wagon_types            ADD COLUMN name_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE roles                  ADD COLUMN name_i18n jsonb NOT NULL DEFAULT '{}',
                                   ADD COLUMN description_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE permissions            ADD COLUMN description_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE ports                  ADD COLUMN name_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE iso_container_types    ADD COLUMN description_i18n jsonb NOT NULL DEFAULT '{}';
ALTER TABLE facility_areas         ADD COLUMN name_i18n jsonb NOT NULL DEFAULT '{}';   -- placas e app (opcional)
ALTER TABLE compliance_requirements ADD COLUMN title_i18n jsonb NOT NULL DEFAULT '{}',
                                    ADD COLUMN content_i18n jsonb NOT NULL DEFAULT '{}'; -- quiz e vídeo por idioma
ALTER TABLE tariffs                ADD COLUMN description_i18n jsonb NOT NULL DEFAULT '{}';

-- Texto no idioma pedido, com alternativas: idioma → idioma-base (es-AR → es) → alternativo do idioma → pt-BR → qualquer
CREATE FUNCTION i18n(p_texts jsonb, p_locale text, p_default text DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        NULLIF(p_texts->>p_locale, ''),
        NULLIF(p_texts->>split_part(p_locale, '-', 1), ''),
        NULLIF(p_texts->>(SELECT fallback FROM locales WHERE code = p_locale), ''),
        NULLIF(p_texts->>'pt-BR', ''),
        p_default,
        (SELECT value FROM jsonb_each_text(COALESCE(p_texts, '{}')) LIMIT 1)
    );
$$;

-- ---------- Traduções dos registros do sistema ----------

UPDATE permissions p SET description_i18n = jsonb_build_object('pt-BR', p.description, 'es', x.es, 'en', x.en)
FROM (VALUES
 ('dashboard.view',      'Ver el panel de operación',                          'View the operations dashboard'),
 ('slots.view',          'Ver ventanas y capacidad',                           'View time slots and capacity'),
 ('slots.manage',        'Cambiar capacidad, cerrar y reabrir ventanas',       'Change capacity, close and reopen slots'),
 ('bookings.view',       'Ver buques, viajes y bookings',                      'View vessels, voyages and bookings'),
 ('bookings.manage',     'Editar bookings y fechas límite',                    'Edit bookings and cut-offs'),
 ('appointments.view',   'Ver turnos',                                         'View appointments'),
 ('appointments.create', 'Crear y reprogramar turnos',                         'Create and reschedule appointments'),
 ('appointments.cancel', 'Cancelar turnos',                                    'Cancel appointments'),
 ('gate.operate',        'Operar carriles del gate (liberar, rechazar, mostrador)', 'Operate gate lanes (release, reject, counter)'),
 ('gate.override',       'Liberar con observación / saltar un bloqueo',        'Release with exception / override a hold'),
 ('warehouse.operate',   'Operar muelles, trabajos y patio del depósito',      'Operate warehouse docks, jobs and yard'),
 ('vehicles.operate',    'Operar portavehículos, rampas y patio de vehículos', 'Operate car carriers, ramps and vehicle yard'),
 ('liquid.operate',      'Operar bahías, skids y tanques',                     'Operate bays, meter skids and tanks'),
 ('drybulk.operate',     'Operar volcadores, picos, tolvas y clasificación',   'Operate truck dumpers, spouts, bins and grading'),
 ('rail.operate',        'Operar formaciones y vagones',                       'Operate trains and wagons'),
 ('rail.release',        'Liberar la salida de una formación',                 'Release a train for departure'),
 ('integrations.view',   'Ver conectores, colas y archivos EDI',               'View connectors, queues and EDI files'),
 ('integrations.manage', 'Pausar conectores, reprocesar EDI, sacar de la DLQ', 'Pause connectors, reprocess EDI, move out of DLQ'),
 ('reports.view',        'Ver informes',                                       'View reports'),
 ('users.manage',        'Invitar usuarios y asignar perfiles',                'Invite users and assign roles'),
 ('security.manage',     'Cambiar política de contraseñas, SSO y sesiones',    'Change password policy, SSO and sessions'),
 ('carrier.portal',      'Portal del transportista: reservar y seguir',        'Carrier portal: book and track'),
 ('driver.app',          'App del conductor',                                  'Driver app')
) AS x(code, es, en)
WHERE p.code = x.code;

UPDATE roles r SET name_i18n = jsonb_build_object('pt-BR', r.name, 'es', x.es_name, 'en', x.en_name),
                   description_i18n = jsonb_build_object('pt-BR', r.description, 'es', x.es_desc, 'en', x.en_desc)
FROM (VALUES
 ('admin',               'Administrador',              'Acceso total, incluidos usuarios y seguridad',  'Administrator',           'Full access, including users and security'),
 ('supervisor',          'Supervisor de operaciones',  'Visión y operación de todos los módulos',       'Operations supervisor',   'View and operate all modules'),
 ('gate_operator',       'Operador de gate',           'Consola del gate y turnos',                     'Gate operator',           'Gate console and appointments'),
 ('warehouse_operator',  'Operador de depósito',       'Depósito, muelles y patio reservado',           'Warehouse operator',      'Warehouse, docks and reserved yard'),
 ('bulk_operator',       'Operador de graneles',       'Líquidos y granos',                             'Bulk operator',           'Liquids and grains'),
 ('rail_operator',       'Operador ferroviario',       'Formaciones y vagones',                         'Rail operator',           'Trains and wagons'),
 ('integration_analyst', 'Analista de integraciones',  'Conectores, colas y EDI',                       'Integration analyst',     'Connectors, queues and EDI'),
 ('carrier_admin',       'Transportista – gestor',     'Portal del transportista y sus conductores',    'Carrier manager',         'Carrier portal and its drivers'),
 ('driver',              'Conductor',                  'Solo la app del conductor',                     'Driver',                  'Driver app only')
) AS x(code, es_name, es_desc, en_name, en_desc)
WHERE r.code = x.code AND r.tenant_id IS NULL;

UPDATE ports p SET name_i18n = jsonb_build_object('pt-BR', p.name, 'es', x.es, 'en', x.en)
FROM (VALUES
 ('BRSSZ','Santos','Santos'), ('BRPNG','Paranaguá','Paranaguá'), ('BRRIG','Río Grande','Rio Grande'), ('BRITJ','Itajaí','Itajaí'),
 ('BRNVT','Navegantes','Navegantes'), ('BRIOA','Itapoá','Itapoá'), ('BRSUA','Suape','Suape'), ('BRRIO','Río de Janeiro','Rio de Janeiro'),
 ('BRVIX','Vitória','Vitória'), ('BRSSA','Salvador','Salvador'), ('BRPEC','Pecém','Pecém'), ('BRMAO','Manaos','Manaus'),
 ('NLRTM','Róterdam','Rotterdam'), ('BEANR','Amberes','Antwerp'), ('BEZEE','Zeebrugge','Zeebrugge'), ('DEHAM','Hamburgo','Hamburg'),
 ('ESVLC','Valencia','Valencia'), ('ESALG','Algeciras','Algeciras'), ('GBSOU','Southampton','Southampton'),
 ('USHOU','Houston','Houston'), ('USSAV','Savannah','Savannah'), ('USNYC','Nueva York','New York'),
 ('MXVER','Veracruz','Veracruz'), ('COCTG','Cartagena','Cartagena'), ('PECLL','Callao','Callao'), ('CLSAI','San Antonio','San Antonio'),
 ('ARBUE','Buenos Aires','Buenos Aires'), ('UYMVD','Montevideo','Montevideo'),
 ('CNSHA','Shanghái','Shanghai'), ('CNNGB','Ningbo','Ningbo'), ('SGSIN','Singapur','Singapore'), ('KRPUS','Busan','Busan'),
 ('AEJEA','Jebel Ali','Jebel Ali'), ('ZADUR','Durban','Durban')
) AS x(code, es, en)
WHERE p.unlocode = x.code;

UPDATE iso_container_types t SET description_i18n = jsonb_build_object('pt-BR', t.description, 'es', x.es, 'en', x.en)
FROM (VALUES
 ('22G1','20 pies dry (estándar)','20 ft dry (standard)'), ('22R1','20 pies reefer','20 ft reefer'),
 ('22U1','20 pies open top','20 ft open top'), ('22P1','20 pies flat rack','20 ft flat rack'), ('22T1','20 pies tanque','20 ft tank'),
 ('42G1','40 pies dry','40 ft dry'), ('45G1','40 pies high cube','40 ft high cube'), ('45R1','40 pies high cube reefer','40 ft high cube reefer'),
 ('42U1','40 pies open top','40 ft open top'), ('42P1','40 pies flat rack','40 ft flat rack'), ('L5G1','45 pies high cube','45 ft high cube')
) AS x(code, es, en)
WHERE t.code = x.code;

-- ---------- Traduções dos cadastros padrão de cada cliente ----------

CREATE FUNCTION seed_tenant_i18n(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
    UPDATE operation_types o SET name_i18n = jsonb_build_object('pt-BR', o.name, 'es', x.es, 'en', x.en)
    FROM (VALUES
     ('IMP_FULL','Importación lleno','Import full'), ('EXP_FULL','Exportación lleno','Export full'),
     ('EMPTY_PICKUP','Retiro de vacío','Empty pick-up'), ('EMPTY_RETURN','Devolución de vacío','Empty return'),
     ('BREAKBULK_IN','Carga suelta – entrega','Breakbulk – delivery'), ('BREAKBULK_OUT','Carga suelta – retiro','Breakbulk – pick-up'),
     ('CFS_STUFF','Consolidación de contenedor','Container stuffing'), ('CFS_UNSTUFF','Desconsolidación de contenedor','Container unstuffing'),
     ('VEHICLE_IN','Vehículos – descarga','Vehicles – unloading'), ('VEHICLE_OUT','Vehículos – carga','Vehicles – loading'),
     ('LIQUID_LOAD','Granel líquido – carga','Liquid bulk – loading'), ('LIQUID_UNLOAD','Granel líquido – descarga','Liquid bulk – unloading'),
     ('GRAIN_RECEIVE','Granos – recepción','Grain – receiving'), ('GRAIN_DISPATCH','Granos – despacho','Grain – dispatch')
    ) AS x(code, es, en)
    WHERE o.tenant_id = p_tenant AND o.code = x.code;

    UPDATE products p SET name_i18n = jsonb_build_object('pt-BR', p.name, 'es', x.es, 'en', x.en)
    FROM (VALUES
     ('SOJA','Soja en grano','Soybeans'), ('MILHO','Maíz en grano','Corn'), ('FARELO_SOJA','Harina de soja','Soybean meal'),
     ('TRIGO','Trigo','Wheat'), ('DIESEL_S10','Gasóleo S10','Diesel S10'), ('DIESEL_S500','Gasóleo S500','Diesel S500'),
     ('GASOLINA_A','Gasolina A','Gasoline A'), ('ETANOL_HID','Etanol hidratado','Hydrous ethanol'),
     ('ETANOL_ANI','Etanol anhidro','Anhydrous ethanol'), ('BIODIESEL','Biodiésel B100','Biodiesel B100')
    ) AS x(code, es, en)
    WHERE p.tenant_id = p_tenant AND p.code = x.code;

    UPDATE wagon_types w SET name_i18n = jsonb_build_object('pt-BR', w.name, 'es', x.es, 'en', x.en)
    FROM (VALUES
     ('PQD','Plataforma portacontenedores','Container flat wagon'), ('HFE','Tolva granelera','Grain hopper wagon'),
     ('TCT','Vagón tanque','Tank wagon'), ('FHD','Vagón cerrado (carga general)','Boxcar (general cargo)')
    ) AS x(code, es, en)
    WHERE w.tenant_id = p_tenant AND w.code = x.code;
$$;

-- seed_tenant_defaults passa a incluir as traduções
ALTER FUNCTION seed_tenant_defaults(uuid) RENAME TO seed_tenant_defaults_base;
CREATE FUNCTION seed_tenant_defaults(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM seed_tenant_defaults_base(p_tenant);
    PERFORM seed_tenant_i18n(p_tenant);
END $$;

-- clientes que já existem
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT id FROM tenants LOOP PERFORM seed_tenant_i18n(r.id); END LOOP;
END $$;

-- =====================================================================
-- 3. TERMOS E POLÍTICAS POR IDIOMA
-- =====================================================================

ALTER TABLE legal_documents ADD COLUMN locale text NOT NULL DEFAULT 'pt-BR' REFERENCES locales(code);
ALTER TABLE legal_documents DROP CONSTRAINT IF EXISTS legal_documents_tenant_id_doc_type_version_key;
ALTER TABLE legal_documents ADD CONSTRAINT legal_documents_unique UNIQUE NULLS NOT DISTINCT (tenant_id, doc_type, version, locale);
-- o aceite vale para a versão; a pessoa aceita no idioma em que leu
ALTER TABLE user_consents ADD COLUMN locale text REFERENCES locales(code);

INSERT INTO legal_documents (tenant_id, doc_type, version, locale, content_url) VALUES
 (NULL, 'terms_of_use',       '1.0', 'es', '/legal/es/terminos-de-uso-v1.pdf'),
 (NULL, 'privacy_policy',     '1.0', 'es', '/legal/es/politica-de-privacidad-v1.pdf'),
 (NULL, 'driver_data_policy', '1.0', 'es', '/legal/es/datos-del-conductor-v1.pdf'),
 (NULL, 'terms_of_use',       '1.0', 'en', '/legal/en/terms-of-use-v1.pdf'),
 (NULL, 'privacy_policy',     '1.0', 'en', '/legal/en/privacy-policy-v1.pdf'),
 (NULL, 'driver_data_policy', '1.0', 'en', '/legal/en/driver-data-policy-v1.pdf');

-- =====================================================================
-- 4. MODELOS DE NOTIFICAÇÃO POR IDIOMA
--    Variáveis no texto: {nome}. Ex.: "Sua janela {janela} foi cancelada."
-- =====================================================================

CREATE TABLE notification_templates (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid REFERENCES tenants(id),      -- null = modelo padrão do sistema
    code            text NOT NULL,                    -- igual a notifications.template_code
    channel         text NOT NULL CHECK (channel IN ('push','whatsapp','sms','email','in_app')),
    locale          text NOT NULL REFERENCES locales(code),
    subject         text,                             -- e-mail e push (título)
    body            text NOT NULL,
    whatsapp_template_name text,                      -- modelo aprovado no WhatsApp Business
    active          boolean NOT NULL DEFAULT true,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (tenant_id, code, channel, locale)
);
ALTER TABLE notifications ADD COLUMN locale text REFERENCES locales(code);

INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL,'appointment_confirmed','push','pt-BR','Agendamento confirmado','{ref}: janela {janela} em {terminal}. Seu QR Code está no app.'),
 (NULL,'appointment_confirmed','push','es',   'Turno confirmado','{ref}: ventana {janela} en {terminal}. Tu código QR está en la app.'),
 (NULL,'appointment_confirmed','push','en',   'Appointment confirmed','{ref}: slot {janela} at {terminal}. Your QR code is in the app.'),
 (NULL,'slot_cancelled','push','pt-BR','Janela cancelada','A janela {janela} do agendamento {ref} foi cancelada: {motivo}. Escolha outro horário no app.'),
 (NULL,'slot_cancelled','push','es',   'Ventana cancelada','La ventana {janela} del turno {ref} fue cancelada: {motivo}. Elige otro horario en la app.'),
 (NULL,'slot_cancelled','push','en',   'Slot cancelled','Slot {janela} for appointment {ref} was cancelled: {motivo}. Pick another time in the app.'),
 (NULL,'go_to_gate','push','pt-BR','Pode seguir para o gate','Dirija-se ao {gate}. Tenha o QR Code em mãos.'),
 (NULL,'go_to_gate','push','es',   'Puedes ir al gate','Dirígete al {gate}. Ten a mano el código QR.'),
 (NULL,'go_to_gate','push','en',   'Proceed to the gate','Go to {gate}. Have your QR code ready.'),
 (NULL,'yard_instruction','push','pt-BR','Instrução no pátio','Siga para {destino}.'),
 (NULL,'yard_instruction','push','es',   'Instrucción en el patio','Dirígete a {destino}.'),
 (NULL,'yard_instruction','push','en',   'Yard instruction','Proceed to {destino}.'),
 (NULL,'release_ok','push','pt-BR','Carga liberada','{unidade} está liberada. Você já pode agendar a retirada.'),
 (NULL,'release_ok','push','es',   'Carga liberada','{unidade} está liberada. Ya puedes reservar el retiro.'),
 (NULL,'release_ok','push','en',   'Cargo released','{unidade} is released. You can now book the pick-up.'),
 (NULL,'document_rejected','push','pt-BR','Documento reprovado','Seu documento {documento} foi reprovado: {motivo}. Envie uma nova foto pelo app.'),
 (NULL,'document_rejected','push','es',   'Documento rechazado','Tu documento {documento} fue rechazado: {motivo}. Envía una nueva foto desde la app.'),
 (NULL,'document_rejected','push','en',   'Document rejected','Your {documento} was rejected: {motivo}. Send a new photo through the app.'),
 (NULL,'driver_otp','sms','pt-BR',NULL,'{codigo} é o seu código de acesso. Ele vale por 5 minutos. Não compartilhe.'),
 (NULL,'driver_otp','sms','es',   NULL,'{codigo} es tu código de acceso. Vale por 5 minutos. No lo compartas.'),
 (NULL,'driver_otp','sms','en',   NULL,'{codigo} is your access code. It is valid for 5 minutes. Do not share it.'),
 (NULL,'password_reset','email','pt-BR','Redefinição de senha','Olá, {nome}. Use o link a seguir para criar uma nova senha. Ele vale por 30 minutos: {link}. Se não foi você, ignore este e-mail.'),
 (NULL,'password_reset','email','es',   'Restablecer contraseña','Hola, {nome}. Usa el siguiente enlace para crear una nueva contraseña. Es válido por 30 minutos: {link}. Si no fuiste tú, ignora este correo.'),
 (NULL,'password_reset','email','en',   'Password reset','Hi {nome}. Use the link below to create a new password. It is valid for 30 minutes: {link}. If this wasn''t you, ignore this email.'),
 (NULL,'invite','email','pt-BR','Convite para {sistema}','{convidante} convidou você para acessar {sistema} pela {empresa}. Ative sua conta em até 72 horas: {link}'),
 (NULL,'invite','email','es',   'Invitación a {sistema}','{convidante} te invitó a acceder a {sistema} en nombre de {empresa}. Activa tu cuenta en un plazo de 72 horas: {link}'),
 (NULL,'invite','email','en',   'Invitation to {sistema}','{convidante} invited you to access {sistema} on behalf of {empresa}. Activate your account within 72 hours: {link}'),
 (NULL,'account_locked','email','pt-BR','Acesso bloqueado temporariamente','Detectamos {tentativas} tentativas de senha incorretas na sua conta. O acesso fica bloqueado por {minutos} minutos.'),
 (NULL,'account_locked','email','es',   'Acceso bloqueado temporalmente','Detectamos {tentativas} intentos de contraseña incorrectos en tu cuenta. El acceso queda bloqueado durante {minutos} minutos.'),
 (NULL,'account_locked','email','en',   'Access temporarily locked','We detected {tentativas} incorrect password attempts on your account. Access is locked for {minutos} minutes.'),
 (NULL,'cutoff_reminder','email','pt-BR','Deadline de carga em {horas} h','Faltam {faltam} contêineres do booking {booking} para o navio {navio}. O deadline é {deadline}.'),
 (NULL,'cutoff_reminder','email','es',   'Cierre de carga en {horas} h','Faltan {faltam} contenedores del booking {booking} para el buque {navio}. El cierre es {deadline}.'),
 (NULL,'cutoff_reminder','email','en',   'Cargo cut-off in {horas} h','{faltam} containers from booking {booking} are still missing for vessel {navio}. Cut-off is {deadline}.');

-- Monta o texto no idioma da pessoa (com alternativas) e troca as variáveis.
CREATE FUNCTION render_template(p_code text, p_channel text, p_locale text, p_tenant uuid, p_vars jsonb DEFAULT '{}')
RETURNS TABLE (locale text, subject text, body text) LANGUAGE plpgsql STABLE AS $$
DECLARE
    t notification_templates%ROWTYPE;
    k text; v text;
BEGIN
    SELECT nt.* INTO t FROM notification_templates nt
    LEFT JOIN locales l ON l.code = p_locale
    WHERE nt.code = p_code AND nt.channel = p_channel AND nt.active
      AND (nt.tenant_id = p_tenant OR nt.tenant_id IS NULL)
      AND nt.locale IN (p_locale, split_part(p_locale, '-', 1), COALESCE(l.fallback, 'pt-BR'), 'pt-BR')
    ORDER BY (nt.tenant_id IS NULL),                               -- modelo do cliente antes do padrão
             CASE nt.locale WHEN p_locale THEN 0 WHEN split_part(p_locale, '-', 1) THEN 1 WHEN l.fallback THEN 2 ELSE 3 END
    LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Modelo % (%) não encontrado', p_code, p_channel; END IF;
    locale := t.locale; subject := t.subject; body := t.body;
    FOR k, v IN SELECT * FROM jsonb_each_text(COALESCE(p_vars, '{}')) LOOP
        subject := replace(subject, '{' || k || '}', v);
        body    := replace(body,    '{' || k || '}', v);
    END LOOP;
    RETURN NEXT;
END $$;

-- =====================================================================
-- 5. MOTORISTAS ESTRANGEIROS (Mercosul e outros)
-- =====================================================================

ALTER TABLE drivers
    ADD COLUMN nationality       char(2) NOT NULL DEFAULT 'BR',
    ADD COLUMN id_document_type  text NOT NULL DEFAULT 'CPF'
               CHECK (id_document_type IN ('CPF','DNI','CI','RUT','CRNM','PASSPORT','OTHER')),
    ADD COLUMN id_document_number text,
    ADD COLUMN id_document_country char(2) NOT NULL DEFAULT 'BR',
    ADD COLUMN license_country   char(2) NOT NULL DEFAULT 'BR';     -- país da habilitação (CNH / licencia de conducir)
ALTER TABLE drivers ALTER COLUMN cpf DROP NOT NULL;
UPDATE drivers SET id_document_number = cpf WHERE id_document_number IS NULL;
ALTER TABLE drivers ALTER COLUMN id_document_number SET NOT NULL;
ALTER TABLE drivers ADD CONSTRAINT drivers_cpf_required_for_br CHECK (id_document_type <> 'CPF' OR cpf IS NOT NULL);
CREATE UNIQUE INDEX ux_drivers_id_document ON drivers (tenant_id, id_document_country, id_document_type, id_document_number);

ALTER TABLE driver_documents DROP CONSTRAINT IF EXISTS driver_documents_doc_type_check;
ALTER TABLE driver_documents ADD CONSTRAINT driver_documents_doc_type_check
    CHECK (doc_type IN ('cnh','foreign_license','id_document','mopp','selfie','aso','other'));

-- =====================================================================
-- 6. SEGURANÇA, AUDITORIA E PERMISSÕES DAS TABELAS NOVAS
-- =====================================================================

ALTER TABLE notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_templates
    USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON notification_templates FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON notification_templates FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();

GRANT SELECT ON locales TO app_runtime, app_readonly, app_auth;
GRANT SELECT ON notification_templates TO app_auth;
GRANT EXECUTE ON FUNCTION i18n(jsonb, text, text), render_template(text, text, text, uuid, jsonb) TO app_runtime, app_auth, app_readonly;

COMMIT;
