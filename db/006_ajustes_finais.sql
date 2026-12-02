-- =====================================================================
--  Migração 006 – Ajustes finais
--  Aplica-se sobre 001 a 005.
--   1. Endereço e contatos das empresas
--   2. Situação de gates, docas, baias e demais áreas (com histórico)
--   3. Reprovação de documentos e semelhança facial do motorista
--   4. Bloqueio de IP
--   5. Numeração de documentos (AG, EIR, tickets, ordens…)
--   6. Isolamento por cliente reforçado (RLS tolerante + FORCE + papéis de banco)
--   7. Gatilhos de updated_at e de auditoria automática
--   8. Dados iniciais (portos, tipos ISO, termos) e função de carga padrão por cliente
-- =====================================================================

BEGIN;

-- =====================================================================
-- 0. VERIFICAÇÃO INICIAL (mensagem clara em vez do erro genérico 25P02)
-- =====================================================================
DO $$
DECLARE v_missing text := '';
BEGIN
    IF to_regclass('public.company_contacts') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 006 já foi aplicada neste banco (a tabela company_contacts já existe). Siga para a 007.';
    END IF;
    IF current_setting('server_version_num')::int < 150000 THEN
        RAISE EXCEPTION 'É preciso PostgreSQL 15 ou mais novo (este servidor é %).', current_setting('server_version');
    END IF;
    IF NOT (SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 006 com um usuário superusuário (ex.: postgres): ela cria os papéis app_runtime, app_auth e app_readonly.';
    END IF;
    IF to_regclass('public.appointments')   IS NULL THEN v_missing := v_missing || E'\n - migração 001'; END IF;
    IF to_regclass('public.storage_units')  IS NULL THEN v_missing := v_missing || E'\n - migração 002'; END IF;
    IF to_regclass('public.trains')         IS NULL THEN v_missing := v_missing || E'\n - migração 003'; END IF;
    IF to_regclass('public.edi_partners')   IS NULL THEN v_missing := v_missing || E'\n - migração 004'; END IF;
    IF to_regclass('public.permissions')    IS NULL THEN v_missing := v_missing || E'\n - migração 005'; END IF;
    IF v_missing <> '' THEN
        RAISE EXCEPTION 'Aplique antes, na ordem:%', v_missing;
    END IF;
END $$;

-- =====================================================================
-- 1. EMPRESAS: ENDEREÇO E CONTATOS
-- =====================================================================

ALTER TABLE companies
    ADD COLUMN state_registration text,               -- inscrição estadual
    ADD COLUMN address_line  text,
    ADD COLUMN address_number text,
    ADD COLUMN complement    text,
    ADD COLUMN district      text,
    ADD COLUMN city          text,
    ADD COLUMN uf            char(2),
    ADD COLUMN postal_code   varchar(8),
    ADD COLUMN country_code  char(2) NOT NULL DEFAULT 'BR',
    ADD COLUMN website       text,
    ADD COLUMN notes         text,
    ADD COLUMN receita_status text,                   -- situação cadastral consultada (ATIVA, BAIXADA…)
    ADD COLUMN receita_checked_at timestamptz,
    ADD COLUMN updated_at    timestamptz NOT NULL DEFAULT now();

CREATE TABLE company_contacts (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name            text NOT NULL,
    role            text,                             -- operacional, financeiro, EDI, comercial
    email           text,
    phone           text,
    receives_alerts boolean NOT NULL DEFAULT false,   -- avisos de janela, bloqueios, deadlines
    is_primary      boolean NOT NULL DEFAULT false,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_company_primary_contact ON company_contacts (company_id) WHERE is_primary;

-- =====================================================================
-- 2. SITUAÇÃO DAS ÁREAS (gates, docas, baias, rampas, linhas…)
-- =====================================================================

ALTER TABLE facility_areas
    ADD COLUMN status        text NOT NULL DEFAULT 'available'
                             CHECK (status IN ('available','in_use','maintenance','blocked','inactive')),
    ADD COLUMN status_reason text,
    ADD COLUMN status_since  timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN expected_back_at timestamptz,
    ADD COLUMN attrs         jsonb NOT NULL DEFAULT '{}',   -- pistas com OCR, tipo de doca, bitola…
    ADD COLUMN updated_at    timestamptz NOT NULL DEFAULT now();
UPDATE facility_areas SET status = 'inactive' WHERE active = false;

CREATE TABLE area_status_events (
    id              bigserial PRIMARY KEY,
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    area_id         uuid NOT NULL REFERENCES facility_areas(id) ON DELETE CASCADE,
    from_status     text,
    to_status       text NOT NULL,
    reason          text,
    user_id         uuid REFERENCES users(id),
    occurred_at     timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION trg_area_status_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        NEW.status_since := now();
        INSERT INTO area_status_events (tenant_id, area_id, from_status, to_status, reason, user_id)
        VALUES (NEW.tenant_id, NEW.id, OLD.status, NEW.status, NEW.status_reason,
                NULLIF(current_setting('app.user_id', true), '')::uuid);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER area_status_history BEFORE UPDATE OF status ON facility_areas
    FOR EACH ROW EXECUTE FUNCTION trg_area_status_history();

-- =====================================================================
-- 3. DOCUMENTOS DO MOTORISTA: REPROVAÇÃO E BIOMETRIA
-- =====================================================================

ALTER TABLE driver_documents
    ADD COLUMN rejection_reason text CHECK (rejection_reason IN
               ('illegible','expired','data_mismatch','category_incompatible','selfie_mismatch','other')),
    ADD COLUMN rejection_note   text,                 -- texto enviado ao motorista no app
    ADD COLUMN face_match_score numeric(5,2),         -- selfie × foto da CNH (0–100)
    ADD COLUMN ocr_data         jsonb,                -- dados lidos do documento (nº, validade, categoria)
    ADD COLUMN superseded_by_id uuid REFERENCES driver_documents(id);

ALTER TABLE drivers
    ADD COLUMN face_match_score numeric(5,2),         -- último resultado aprovado
    ADD COLUMN approved_by      uuid REFERENCES users(id),
    ADD COLUMN approved_at      timestamptz,
    ADD COLUMN updated_at       timestamptz NOT NULL DEFAULT now();

-- =====================================================================
-- 4. BLOQUEIO DE IP
-- =====================================================================

CREATE TABLE ip_blocklist (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid REFERENCES tenants(id),      -- null = bloqueio global da plataforma
    ip_range        cidr NOT NULL,
    reason          text NOT NULL,
    source          text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','auto_bruteforce','threat_feed')),
    blocked_until   timestamptz,                      -- null = até remover
    created_by      uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    removed_by      uuid REFERENCES users(id),
    removed_at      timestamptz
);
CREATE INDEX ix_ip_blocklist_active ON ip_blocklist USING gist (ip_range inet_ops) WHERE removed_at IS NULL;

CREATE FUNCTION is_ip_blocked(p_ip inet, p_tenant uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM ip_blocklist b
        WHERE b.removed_at IS NULL
          AND (b.blocked_until IS NULL OR b.blocked_until > now())
          AND (b.tenant_id IS NULL OR b.tenant_id = p_tenant)
          AND p_ip <<= b.ip_range
    );
$$;

-- =====================================================================
-- 5. NUMERAÇÃO DE DOCUMENTOS
--    Formato com marcadores: {yyyy} {yy} {mm} {dd} {seq:N} (N = dígitos)
--    Ex.: 'AG-{seq:5}'  →  AG-30481     'EIR {yy}{mm}-{seq:5}'  →  EIR 2611-08813
-- =====================================================================

CREATE TABLE document_sequences (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid REFERENCES facilities(id),   -- null = única para o cliente
    doc_type        text NOT NULL,                    -- appointment, eir, weighbridge_ticket, meter_ticket, warehouse_job, …
    format          text NOT NULL,
    next_value      bigint NOT NULL DEFAULT 1,
    reset_policy    text NOT NULL DEFAULT 'never' CHECK (reset_policy IN ('never','yearly','monthly','daily')),
    last_reset_on   date,
    UNIQUE NULLS NOT DISTINCT (tenant_id, facility_id, doc_type)
);

-- Gera o próximo número sem repetir (trava a linha da sequência durante a transação).
CREATE FUNCTION next_document_number(p_tenant uuid, p_facility uuid, p_doc_type text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    v document_sequences%ROWTYPE;
    v_now timestamptz := now();
    v_val bigint;
    v_out text;
    v_digits int;
BEGIN
    SELECT * INTO v FROM document_sequences
     WHERE tenant_id = p_tenant AND facility_id IS NOT DISTINCT FROM p_facility AND doc_type = p_doc_type
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Sequência % não configurada para a instalação %', p_doc_type, p_facility;
    END IF;

    IF (v.reset_policy = 'yearly'  AND date_trunc('year',  v_now)::date > COALESCE(v.last_reset_on, '-infinity'))
    OR (v.reset_policy = 'monthly' AND date_trunc('month', v_now)::date > COALESCE(v.last_reset_on, '-infinity'))
    OR (v.reset_policy = 'daily'   AND v_now::date                    > COALESCE(v.last_reset_on, '-infinity')) THEN
        v.next_value := 1;
        v.last_reset_on := CASE v.reset_policy WHEN 'yearly' THEN date_trunc('year', v_now)::date
                                               WHEN 'monthly' THEN date_trunc('month', v_now)::date
                                               ELSE v_now::date END;
    END IF;

    v_val := v.next_value;
    UPDATE document_sequences SET next_value = v_val + 1, last_reset_on = v.last_reset_on WHERE id = v.id;

    v_out := v.format;
    v_out := replace(v_out, '{yyyy}', to_char(v_now, 'YYYY'));
    v_out := replace(v_out, '{yy}',   to_char(v_now, 'YY'));
    v_out := replace(v_out, '{mm}',   to_char(v_now, 'MM'));
    v_out := replace(v_out, '{dd}',   to_char(v_now, 'DD'));
    v_digits := COALESCE((regexp_match(v_out, '\{seq:(\d+)\}'))[1]::int, 0);
    v_out := regexp_replace(v_out, '\{seq(:\d+)?\}', lpad(v_val::text, GREATEST(v_digits, length(v_val::text)), '0'));
    RETURN v_out;
END $$;

-- =====================================================================
-- 7. GATILHOS: updated_at E AUDITORIA AUTOMÁTICA
-- =====================================================================

-- updated_at nas tabelas de cadastro que ainda não têm
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['facilities','users','roles','vehicles','trailers','products','storage_units','equipment',
                           'vessel_visits','bookings','edi_partners','integration_connectors','operation_types',
                           'slot_templates','tariffs','compliance_requirements','blocklist_entries','identity_providers',
                           'edi_code_mappings','wagons','rail_tracks','cargo_lots','cargo_vehicles']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=t AND column_name='updated_at') THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now()', t);
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION trg_set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.table_name FROM information_schema.columns c
           JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
           WHERE c.table_schema = 'public' AND c.column_name = 'updated_at' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at()', r.table_name);
  END LOOP;
END $$;

-- Auditoria: grava antes/depois no audit_log.
-- A aplicação informa quem é e de onde vem a cada transação:
--   SET LOCAL app.tenant_id = '…'; SET LOCAL app.user_id = '…'; SET LOCAL app.client_ip = '…';
-- Campos secretos nunca vão para a auditoria; campos técnicos de login não geram registro.
CREATE FUNCTION trg_audit_row() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_old jsonb := CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) END;
    v_new jsonb := CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) END;
    v_row jsonb := COALESCE(v_new, v_old);
    v_secret text[] := ARRAY['password_hash','mfa_secret_enc','secret_hash','client_secret_ref','refresh_token_hash','token_hash','code_hash','pin_hash'];
    v_noise  text[] := ARRAY['updated_at','last_login_at','last_login_ip','failed_attempts','last_seen_at','last_used_at','locked_until'];
    v_tenant uuid;
    v_id text;
    k text;
BEGIN
    FOREACH k IN ARRAY v_secret LOOP
        v_old := v_old - k; v_new := v_new - k;
    END LOOP;
    IF TG_OP = 'UPDATE' THEN
        IF (SELECT v_old - v_noise) = (SELECT v_new - v_noise) THEN RETURN NULL; END IF;
    END IF;
    v_tenant := COALESCE(NULLIF(v_row->>'tenant_id','')::uuid,
                         NULLIF(current_setting('app.tenant_id', true), '')::uuid,
                         '00000000-0000-0000-0000-000000000000'::uuid);
    v_id := COALESCE(v_row->>'id',
                     CASE TG_TABLE_NAME WHEN 'role_permissions' THEN (v_row->>'role_id') || ':' || (v_row->>'permission_code') END,
                     '?');
    INSERT INTO audit_log (tenant_id, actor_user_id, action, entity_type, entity_id, before_data, after_data, ip)
    VALUES (v_tenant,
            NULLIF(current_setting('app.user_id', true), '')::uuid,
            lower(TG_OP), TG_TABLE_NAME, v_id, v_old, v_new,
            NULLIF(current_setting('app.client_ip', true), '')::inet);
    RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','user_roles','roles','role_permissions','security_policies','identity_providers',
                           'companies','company_contacts','drivers','driver_documents','vehicles','trailers','blocklist_entries',
                           'facilities','facility_areas','storage_units','equipment','slot_templates','capacity_constraints','tariffs',
                           'vessel_visits','bookings','edi_partners','edi_code_mappings','integration_connectors','ip_blocklist',
                           'products','quality_specs','compliance_requirements','document_sequences']
  LOOP
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
  END LOOP;
END $$;

-- =====================================================================
-- 8. DADOS INICIAIS
-- =====================================================================

INSERT INTO ports (unlocode, name, country_code) VALUES
 ('BRSSZ','Santos','BR'), ('BRPNG','Paranaguá','BR'), ('BRRIG','Rio Grande','BR'), ('BRITJ','Itajaí','BR'),
 ('BRNVT','Navegantes','BR'), ('BRIOA','Itapoá','BR'), ('BRSUA','Suape','BR'), ('BRRIO','Rio de Janeiro','BR'),
 ('BRVIX','Vitória','BR'), ('BRSSA','Salvador','BR'), ('BRPEC','Pecém','BR'), ('BRMAO','Manaus','BR'),
 ('NLRTM','Roterdã','NL'), ('BEANR','Antuérpia','BE'), ('BEZEE','Zeebrugge','BE'), ('DEHAM','Hamburgo','DE'),
 ('ESVLC','Valência','ES'), ('ESALG','Algeciras','ES'), ('GBSOU','Southampton','GB'),
 ('USHOU','Houston','US'), ('USSAV','Savannah','US'), ('USNYC','Nova York','US'),
 ('MXVER','Veracruz','MX'), ('COCTG','Cartagena','CO'), ('PECLL','Callao','PE'), ('CLSAI','San Antonio','CL'),
 ('ARBUE','Buenos Aires','AR'), ('UYMVD','Montevidéu','UY'),
 ('CNSHA','Xangai','CN'), ('CNNGB','Ningbo','CN'), ('SGSIN','Singapura','SG'), ('KRPUS','Busan','KR'),
 ('AEJEA','Jebel Ali','AE'), ('ZADUR','Durban','ZA')
ON CONFLICT (unlocode) DO NOTHING;

CREATE TABLE iso_container_types (               -- ISO 6346 (códigos mais comuns)
    code            varchar(4) PRIMARY KEY,
    description     text NOT NULL,
    length_ft       smallint NOT NULL,
    teu             numeric(3,1) NOT NULL,
    is_reefer       boolean NOT NULL DEFAULT false,
    is_tank         boolean NOT NULL DEFAULT false,
    is_open         boolean NOT NULL DEFAULT false
);
INSERT INTO iso_container_types VALUES
 ('22G1','20 pés dry (padrão)',20,1,false,false,false),
 ('22R1','20 pés reefer',20,1,true,false,false),
 ('22U1','20 pés open top',20,1,false,false,true),
 ('22P1','20 pés flat rack',20,1,false,false,true),
 ('22T1','20 pés tanque',20,1,false,true,false),
 ('42G1','40 pés dry',40,2,false,false,false),
 ('45G1','40 pés high cube',40,2,false,false,false),
 ('45R1','40 pés high cube reefer',40,2,true,false,false),
 ('42U1','40 pés open top',40,2,false,false,true),
 ('42P1','40 pés flat rack',40,2,false,false,true),
 ('L5G1','45 pés high cube',45,2.25,false,false,false);

INSERT INTO legal_documents (tenant_id, doc_type, version, content_url) VALUES
 (NULL, 'terms_of_use',        '1.0', '/legal/termos-de-uso-v1.pdf'),
 (NULL, 'privacy_policy',      '1.0', '/legal/politica-de-privacidade-v1.pdf'),
 (NULL, 'driver_data_policy',  '1.0', '/legal/dados-do-motorista-v1.pdf');

-- Carga padrão de um cliente novo: política de segurança, tipos de operação, tipos de vagão,
-- produtos e limites de classificação (ilustrativos: conferir com o padrão oficial e contratos).
CREATE FUNCTION seed_tenant_defaults(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO security_policies (tenant_id) VALUES (p_tenant) ON CONFLICT DO NOTHING;

    INSERT INTO operation_types (tenant_id, code, name, direction, cargo_kind, requires_release, avg_service_min) VALUES
     (p_tenant,'IMP_FULL',       'Importação cheio',          'out','container',   true, 35),
     (p_tenant,'EXP_FULL',       'Exportação cheio',          'in', 'container',   true, 30),
     (p_tenant,'EMPTY_PICKUP',   'Vazio retirada',            'out','container',   false,25),
     (p_tenant,'EMPTY_RETURN',   'Vazio devolução',           'in', 'container',   false,20),
     (p_tenant,'BREAKBULK_IN',   'Carga solta – entrega',     'in', 'breakbulk',   false,45),
     (p_tenant,'BREAKBULK_OUT',  'Carga solta – retirada',    'out','breakbulk',   true, 45),
     (p_tenant,'CFS_STUFF',      'Ova de contêiner',          'in_out','breakbulk',false,90),
     (p_tenant,'CFS_UNSTUFF',    'Desova de contêiner',       'in_out','breakbulk',true, 90),
     (p_tenant,'VEHICLE_IN',     'Veículos – descarga',       'in', 'vehicle',     false,40),
     (p_tenant,'VEHICLE_OUT',    'Veículos – carga',          'out','vehicle',     true, 40),
     (p_tenant,'LIQUID_LOAD',    'Granel líquido – carregar', 'out','liquid_bulk', true, 50),
     (p_tenant,'LIQUID_UNLOAD',  'Granel líquido – descarregar','in','liquid_bulk',false,50),
     (p_tenant,'GRAIN_RECEIVE',  'Grãos – recebimento',       'in', 'dry_bulk',    false,25),
     (p_tenant,'GRAIN_DISPATCH', 'Grãos – expedição',         'out','dry_bulk',    true, 30)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    INSERT INTO wagon_types (tenant_id, code, name, category, default_tare_t, capacity, uom, teu_capacity, max_gross_t) VALUES
     (p_tenant,'PQD','Plataforma porta-contêiner','platform',22,2,'teu',2,100),
     (p_tenant,'HFE','Hopper graneleiro','hopper',26,100,'t',NULL,130),
     (p_tenant,'TCT','Vagão-tanque','tank',30,90,'m3',NULL,110),
     (p_tenant,'FHD','Fechado (carga geral)','boxcar',24,70,'t',NULL,100)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    INSERT INTO products (tenant_id, code, name, cargo_kind, default_uom, density_20c, un_number) VALUES
     (p_tenant,'SOJA','Soja em grãos','dry_bulk','t',NULL,NULL),
     (p_tenant,'MILHO','Milho em grãos','dry_bulk','t',NULL,NULL),
     (p_tenant,'FARELO_SOJA','Farelo de soja','dry_bulk','t',NULL,NULL),
     (p_tenant,'TRIGO','Trigo','dry_bulk','t',NULL,NULL),
     (p_tenant,'DIESEL_S10','Óleo diesel S10','liquid_bulk','m3',0.8420,'1202'),
     (p_tenant,'DIESEL_S500','Óleo diesel S500','liquid_bulk','m3',0.8510,'1202'),
     (p_tenant,'GASOLINA_A','Gasolina A','liquid_bulk','m3',0.7450,'1203'),
     (p_tenant,'ETANOL_HID','Etanol hidratado','liquid_bulk','m3',0.8090,'1170'),
     (p_tenant,'ETANOL_ANI','Etanol anidro','liquid_bulk','m3',0.7910,'1170'),
     (p_tenant,'BIODIESEL','Biodiesel B100','liquid_bulk','m3',0.8800,NULL)
    ON CONFLICT (tenant_id, code) DO NOTHING;

    INSERT INTO quality_specs (tenant_id, product_id, parameter, max_value, discount_rule)
    SELECT p_tenant, p.id, x.param, x.maxv, x.rule::jsonb
    FROM products p
    JOIN (VALUES ('SOJA','moisture',14,'{"per_point_pct":1.5,"above":"send_to_dryer"}'), ('SOJA','impurity',1,NULL), ('SOJA','damaged',8,NULL),
                 ('MILHO','moisture',14,'{"per_point_pct":1.5,"above":"send_to_dryer"}'), ('MILHO','impurity',1,NULL), ('MILHO','damaged',6,NULL)) AS x(code,param,maxv,rule)
      ON x.code = p.code
    WHERE p.tenant_id = p_tenant
      AND NOT EXISTS (SELECT 1 FROM quality_specs q WHERE q.tenant_id = p_tenant AND q.product_id = p.id AND q.parameter = x.param);
END $$;

-- Sequências padrão de uma instalação nova
CREATE FUNCTION seed_facility_sequences(p_tenant uuid, p_facility uuid) RETURNS void LANGUAGE sql AS $$
    INSERT INTO document_sequences (tenant_id, facility_id, doc_type, format, reset_policy) VALUES
     (p_tenant, p_facility, 'appointment',        'AG-{seq:5}',            'never'),
     (p_tenant, p_facility, 'eir',                'EIR {yy}{mm}-{seq:5}',  'monthly'),
     (p_tenant, p_facility, 'weighbridge_ticket', 'PES-{yy}{mm}{dd}-{seq:4}','daily'),
     (p_tenant, p_facility, 'meter_ticket',       'MED-{yyyy}-{seq:6}',    'yearly'),
     (p_tenant, p_facility, 'warehouse_job',      'T-{seq:4}',             'never'),
     (p_tenant, p_facility, 'release_order',      'LIB-{yyyy}-{seq:6}',    'yearly'),
     (p_tenant, p_facility, 'cargo_lot',          'LOTE-{yy}-{seq:5}',     'yearly'),
     (p_tenant, p_facility, 'gate_pass',          'GP-{seq:6}',            'never')
    ON CONFLICT DO NOTHING;
$$;

-- =====================================================================
-- 6. ISOLAMENTO POR CLIENTE REFORÇADO
--    a) políticas tolerantes: sem app.tenant_id definido, nenhuma linha aparece (em vez de erro)
--    b) FORCE ROW LEVEL SECURITY: nem o dono das tabelas escapa
--    c) papéis de banco:
--       app_runtime  → usado pela API (sujeito ao RLS)
--       app_auth     → serviço de login: precisa achar o usuário pelo e-mail antes de saber o cliente
--       app_readonly → relatórios e BI (só leitura, sujeito ao RLS)
-- =====================================================================

DO $$
DECLARE r record; v_expr text;
BEGIN
  FOR r IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
      AND c.table_name NOT IN ('login_attempts')
  LOOP
    v_expr := CASE WHEN r.table_name IN ('roles','legal_documents','ip_blocklist')
                   THEN 'tenant_id IS NULL OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid'
                   ELSE 'tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid' END;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', r.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', r.table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (%s) WITH CHECK (%s)', r.table_name, v_expr, v_expr);
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime')  THEN CREATE ROLE app_runtime  NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_readonly') THEN CREATE ROLE app_readonly NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth')     THEN CREATE ROLE app_auth     NOLOGIN BYPASSRLS; END IF;
END $$;

GRANT USAGE ON SCHEMA public TO app_runtime, app_readonly, app_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime, app_auth;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_readonly;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime, app_auth;
-- o serviço de login só toca o que precisa
GRANT SELECT, UPDATE ON users, user_roles, roles, role_permissions, permissions, security_policies,
                       identity_providers, user_identities, trusted_devices, facilities TO app_auth;
GRANT SELECT, INSERT, UPDATE ON user_sessions, auth_tokens, mfa_recovery_codes, password_history,
                                login_attempts, security_alerts, user_consents, ip_blocklist TO app_auth;
GRANT SELECT ON legal_documents TO app_auth;
-- a auditoria não pode ser apagada nem alterada pela aplicação
REVOKE UPDATE, DELETE ON audit_log FROM app_runtime;
-- tabelas criadas no futuro herdam as permissões
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO app_readonly;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;

COMMIT;
