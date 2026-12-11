-- =====================================================================
-- 034 · Ro-Ro R4 — Vistoria de avarias e inspeção PDI
--   • códigos de avaria no formato AIAG/ECG (área, tipo, gravidade): lista base do sistema + do cliente
--   • modelos de vistoria por montadora e momento, com itens condicionais
--   • vistoria por VIN (rascunho → enviada → aprovada), respostas consultáveis, assinaturas
--   • avarias estruturadas com fotos; bloqueio de avaria automático ao enviar
--   • casos de avaria (reparo, peças) até a liberação do veículo
-- =====================================================================
BEGIN;

CREATE TABLE roro_damage_codes (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid REFERENCES tenants(id),           -- NULL = lista base do sistema
    kind       text NOT NULL CHECK (kind IN ('area','type','severity')),
    code       text NOT NULL CHECK (code ~ '^[A-Z0-9]{1,4}$'),
    label_i18n jsonb NOT NULL,
    sort       smallint NOT NULL DEFAULT 0,
    active     boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX ux_roro_damage_codes ON roro_damage_codes (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, code);

CREATE TABLE roro_inspection_templates (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid REFERENCES tenants(id),          -- NULL = modelo padrão do sistema
    name        text NOT NULL,
    make        text,                                  -- montadora (NULL = qualquer uma)
    moments     text[] NOT NULL DEFAULT '{}',          -- vazio = todos os momentos
    items       jsonb NOT NULL,
    auto_hold   boolean NOT NULL DEFAULT true,         -- avaria registrada aplica bloqueio de avaria ao enviar
    active      boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE roro_inspections (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants(id),
    facility_id     uuid NOT NULL REFERENCES facilities(id),
    vehicle_id      uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    number          text NOT NULL,
    moment          text NOT NULL CHECK (moment IN ('discharge','yard','pdi','gate_in','gate_out','load')),
    template_id     uuid REFERENCES roro_inspection_templates(id),
    template_name   text NOT NULL,
    items           jsonb NOT NULL,                    -- cópia do modelo no início (o modelo pode mudar depois)
    auto_hold       boolean NOT NULL DEFAULT true,
    answers         jsonb NOT NULL DEFAULT '{}'::jsonb,
    status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved')),
    inspector_id    uuid REFERENCES users(id),
    started_at      timestamptz NOT NULL DEFAULT now(),
    submitted_at    timestamptz,
    reviewed_by     uuid REFERENCES users(id),
    reviewed_at     timestamptz,
    review_notes    text,
    returned_count  smallint NOT NULL DEFAULT 0,
    inspector_sign_key text,
    driver_name     text,
    driver_doc      text,
    driver_sign_key text,
    hold_applied    boolean NOT NULL DEFAULT false,
    UNIQUE (tenant_id, number)
);
CREATE INDEX ix_roro_inspections_vehicle ON roro_inspections (vehicle_id, started_at DESC);
CREATE INDEX ix_roro_inspections_facility ON roro_inspections (facility_id, status, started_at DESC);
-- um rascunho por veículo e momento
CREATE UNIQUE INDEX ux_roro_inspections_draft ON roro_inspections (vehicle_id, moment) WHERE status = 'draft';

CREATE TABLE roro_damage_cases (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants(id),
    facility_id   uuid NOT NULL REFERENCES facilities(id),
    vehicle_id    uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    number        text NOT NULL,
    status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_repair','closed')),
    description   text NOT NULL,
    repair        text,
    parts         jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{code, description, qty}]
    opened_by     uuid REFERENCES users(id),
    opened_at     timestamptz NOT NULL DEFAULT now(),
    repair_started_at timestamptz,
    closed_by     uuid REFERENCES users(id),
    closed_at     timestamptz,
    released_hold boolean NOT NULL DEFAULT false,
    UNIQUE (tenant_id, number)
);
CREATE INDEX ix_roro_damage_cases_facility ON roro_damage_cases (facility_id, status, opened_at DESC);

CREATE TABLE roro_inspection_damages (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants(id),
    inspection_id uuid NOT NULL REFERENCES roro_inspections(id) ON DELETE CASCADE,
    vehicle_id    uuid NOT NULL REFERENCES cargo_vehicles(id) ON DELETE CASCADE,
    area_code     text NOT NULL,
    type_code     text NOT NULL,
    severity_code text NOT NULL,
    size_cm       numeric(6,1) CHECK (size_cm > 0),
    notes         text,
    photos        jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{key, name}]
    case_id       uuid REFERENCES roro_damage_cases(id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_roro_inspection_damages_insp ON roro_inspection_damages (inspection_id);
CREATE INDEX ix_roro_inspection_damages_vehicle ON roro_inspection_damages (vehicle_id);

CREATE SEQUENCE roro_inspection_seq;
CREATE SEQUENCE roro_damage_case_seq;
GRANT USAGE, SELECT ON SEQUENCE roro_inspection_seq, roro_damage_case_seq TO app_runtime;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['roro_inspections','roro_damage_cases','roro_inspection_damages'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
    -- listas do sistema (tenant NULL) são lidas por todos; cada cliente só grava as suas
    FOREACH t IN ARRAY ARRAY['roro_damage_codes','roro_inspection_templates'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
                         WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_runtime', t);
        EXECUTE format('GRANT SELECT ON %I TO app_readonly', t);
    END LOOP;
END $$;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_inspections FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_damage_cases FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON roro_inspection_templates FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

ALTER TABLE vehicle_events DROP CONSTRAINT vehicle_events_event_type_check;
ALTER TABLE vehicle_events ADD CONSTRAINT vehicle_events_event_type_check
    CHECK (event_type IN ('advised','updated','cancelled','received','discharged','parked','moved','inspected','held','released',
                          'delivered','loaded','trouble','key','short_shipped','late_receipt','repair'));

-- ---------------------------------------------------------------------
-- Lista base de códigos (estrutura AIAG/ECG: área · tipo · gravidade).
-- Confira com a tabela oficial da montadora; o cliente pode acrescentar ou desativar códigos.
-- ---------------------------------------------------------------------
INSERT INTO roro_damage_codes (tenant_id, kind, code, sort, label_i18n)
SELECT NULL, 'area', c, n, jsonb_build_object('pt-BR', pt, 'es', es, 'en', en) FROM (VALUES
 ('01', 1, 'Para-choque dianteiro', 'Paragolpes delantero', 'Front bumper'),
 ('02', 2, 'Capô', 'Capó', 'Hood'),
 ('03', 3, 'Para-lama dianteiro esquerdo', 'Guardabarros delantero izquierdo', 'Left front fender'),
 ('04', 4, 'Para-lama dianteiro direito', 'Guardabarros delantero derecho', 'Right front fender'),
 ('05', 5, 'Porta dianteira esquerda', 'Puerta delantera izquierda', 'Left front door'),
 ('06', 6, 'Porta dianteira direita', 'Puerta delantera derecha', 'Right front door'),
 ('07', 7, 'Porta traseira esquerda', 'Puerta trasera izquierda', 'Left rear door'),
 ('08', 8, 'Porta traseira direita', 'Puerta trasera derecha', 'Right rear door'),
 ('09', 9, 'Lateral traseira esquerda', 'Lateral trasero izquierdo', 'Left quarter panel'),
 ('10', 10, 'Lateral traseira direita', 'Lateral trasero derecho', 'Right quarter panel'),
 ('11', 11, 'Tampa traseira / porta-malas', 'Portón / maletero', 'Tailgate / trunk lid'),
 ('12', 12, 'Para-choque traseiro', 'Paragolpes trasero', 'Rear bumper'),
 ('13', 13, 'Teto', 'Techo', 'Roof'),
 ('14', 14, 'Para-brisa', 'Parabrisas', 'Windshield'),
 ('15', 15, 'Vidro traseiro', 'Luneta trasera', 'Rear window'),
 ('16', 16, 'Vidros laterais', 'Vidrios laterales', 'Side windows'),
 ('17', 17, 'Faróis', 'Faros', 'Headlamps'),
 ('18', 18, 'Lanternas', 'Pilotos traseros', 'Tail lamps'),
 ('19', 19, 'Retrovisores', 'Retrovisores', 'Mirrors'),
 ('20', 20, 'Rodas', 'Llantas', 'Wheels'),
 ('21', 21, 'Pneus', 'Neumáticos', 'Tyres'),
 ('22', 22, 'Soleiras', 'Estribos', 'Rocker panels'),
 ('23', 23, 'Interior / bancos', 'Interior / asientos', 'Interior / seats'),
 ('24', 24, 'Painel de instrumentos', 'Tablero', 'Instrument panel'),
 ('25', 25, 'Assoalho / chassi', 'Piso / chasis', 'Underbody / chassis'),
 ('99', 99, 'Outra área', 'Otra área', 'Other area')
) x(c, n, pt, es, en);
INSERT INTO roro_damage_codes (tenant_id, kind, code, sort, label_i18n)
SELECT NULL, 'type', c, n, jsonb_build_object('pt-BR', pt, 'es', es, 'en', en) FROM (VALUES
 ('01', 1, 'Amassado', 'Abollado', 'Dented'),
 ('02', 2, 'Riscado', 'Rayado', 'Scratched'),
 ('03', 3, 'Pintura lascada', 'Pintura saltada', 'Paint chipped'),
 ('04', 4, 'Quebrado', 'Roto', 'Broken'),
 ('05', 5, 'Trincado', 'Agrietado', 'Cracked'),
 ('06', 6, 'Cortado / rasgado', 'Cortado / rasgado', 'Cut / torn'),
 ('07', 7, 'Faltante', 'Faltante', 'Missing'),
 ('08', 8, 'Sujo / manchado', 'Sucio / manchado', 'Soiled / stained'),
 ('09', 9, 'Torto / empenado', 'Doblado', 'Bent'),
 ('10', 10, 'Perfurado', 'Perforado', 'Punctured'),
 ('11', 11, 'Desalinhado', 'Desalineado', 'Misaligned'),
 ('99', 99, 'Outro tipo', 'Otro tipo', 'Other type')
) x(c, n, pt, es, en);
INSERT INTO roro_damage_codes (tenant_id, kind, code, sort, label_i18n)
SELECT NULL, 'severity', c, n, jsonb_build_object('pt-BR', pt, 'es', es, 'en', en) FROM (VALUES
 ('1', 1, 'Até 2,5 cm', 'Hasta 2,5 cm', 'Up to 2.5 cm'),
 ('2', 2, '2,5 a 7,5 cm', '2,5 a 7,5 cm', '2.5 to 7.5 cm'),
 ('3', 3, '7,5 a 15 cm', '7,5 a 15 cm', '7.5 to 15 cm'),
 ('4', 4, '15 a 30 cm', '15 a 30 cm', '15 to 30 cm'),
 ('5', 5, 'Acima de 30 cm', 'Más de 30 cm', 'Over 30 cm'),
 ('6', 6, 'Substituir peça', 'Reemplazar pieza', 'Replace part')
) x(c, n, pt, es, en);

-- modelo padrão (checklist PDI da especificação)
INSERT INTO roro_inspection_templates (id, tenant_id, name, make, moments, items, auto_hold) VALUES
('0e0e0000-0000-0000-0000-00000000aa01', NULL, 'Checklist padrão', NULL, '{}', '[
  {"key":"exterior","type":"okdamage","label":{"pt-BR":"Painéis exteriores","es":"Paneles exteriores","en":"Exterior panels"}},
  {"key":"glass","type":"okdamage","label":{"pt-BR":"Vidros e faróis","es":"Vidrios y faros","en":"Glass and lamps"}},
  {"key":"tyres","type":"okdamage","label":{"pt-BR":"Pneus e rodas","es":"Neumáticos y llantas","en":"Tyres and wheels"}},
  {"key":"interior","type":"okdamage","label":{"pt-BR":"Interior","es":"Interior","en":"Interior"}},
  {"key":"keys","type":"count","min":0,"max":9,"label":{"pt-BR":"Chaves presentes","es":"Llaves presentes","en":"Keys present"}},
  {"key":"odometer","type":"number","min":0,"max":999999,"unit":"km","label":{"pt-BR":"Hodômetro","es":"Odómetro","en":"Odometer"}},
  {"key":"marks","type":"choice","options":[
      {"value":"ok","label":{"pt-BR":"Presentes","es":"Presentes","en":"Present"}},
      {"value":"missing","label":{"pt-BR":"Ausentes","es":"Ausentes","en":"Missing"}},
      {"value":"wrong","label":{"pt-BR":"Divergentes","es":"Divergentes","en":"Mismatched"}}],
   "label":{"pt-BR":"Marcas de embarque","es":"Marcas de embarque","en":"Shipping marks"}},
  {"key":"marks_note","type":"text","showIf":{"key":"marks","in":["missing","wrong"]},"label":{"pt-BR":"O que há com as marcas","es":"Qué pasa con las marcas","en":"What is wrong with the marks"}}
]'::jsonb, true);

-- ---------------------------------------------------------------------
-- Permissões e perfil do vistoriador
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('roro.inspect', 'roro', 'Ro-Ro: fazer vistorias (checklist, avarias, fotos e assinaturas)',
  '{"pt-BR":"Ro-Ro: fazer vistorias (checklist, avarias, fotos e assinaturas)","es":"Ro-Ro: hacer inspecciones (checklist, daños, fotos y firmas)","en":"Ro-Ro: carry out inspections (checklist, damages, photos and signatures)"}'),
 ('roro.review', 'roro', 'Ro-Ro: aprovar vistorias e manter modelos e códigos de avaria',
  '{"pt-BR":"Ro-Ro: aprovar vistorias e manter modelos e códigos de avaria","es":"Ro-Ro: aprobar inspecciones y mantener plantillas y códigos de daño","en":"Ro-Ro: approve inspections and maintain templates and damage codes"}'),
 ('roro.repair', 'roro', 'Ro-Ro: casos de avaria (reparo e peças)',
  '{"pt-BR":"Ro-Ro: casos de avaria (reparo e peças)","es":"Ro-Ro: casos de daño (reparación y piezas)","en":"Ro-Ro: damage cases (repair and parts)"}');

INSERT INTO roles (tenant_id, code, name, description, is_system, home_screen, name_i18n, description_i18n) VALUES
 (NULL, 'roro_surveyor', 'Vistoriador PDI', 'Terminal de veículos: vistorias, avarias e reparos', true, 'RoRo',
  '{"pt-BR":"Vistoriador PDI","es":"Inspector PDI","en":"PDI surveyor"}',
  '{"pt-BR":"Terminal de veículos: vistorias, avarias e reparos","es":"Terminal de vehículos: inspecciones, daños y reparaciones","en":"Vehicle terminal: inspections, damages and repairs"}')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.code FROM roles r JOIN (VALUES
    ('admin', 'roro.inspect'), ('admin', 'roro.review'), ('admin', 'roro.repair'),
    ('supervisor', 'roro.inspect'), ('supervisor', 'roro.review'), ('supervisor', 'roro.repair'),
    ('roro_supervisor', 'roro.inspect'), ('roro_supervisor', 'roro.review'), ('roro_supervisor', 'roro.repair'),
    ('roro_clerk', 'roro.inspect'),
    ('roro_surveyor', 'roro.view'), ('roro_surveyor', 'roro.inspect'), ('roro_surveyor', 'roro.repair'), ('roro_surveyor', 'roro.hold.damage')
  ) p(role, code) ON r.code = p.role AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

COMMIT;
