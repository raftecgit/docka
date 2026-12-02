-- =====================================================================
--  Migração 011 – Cadastros da operação, cargas, ferrovia e regras
--  Aplica-se sobre 001 a 010. Rodar como postgres (superusuário).
--  Acrescenta:
--   - auditoria (histórico de alterações) nas tabelas que ainda não tinham
--   - datas de cadastro onde faltavam
--   - dados de exemplo dos catálogos globais (portos e tipos de contêiner ISO) mais completos
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_row' AND tgrelid = 'operation_types'::regclass) THEN
        RAISE EXCEPTION 'A migração 011 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM permissions WHERE code = 'facilities.manage') THEN
        RAISE EXCEPTION 'Aplique antes a migração 010.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 011 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- 1. Histórico de alterações nos cadastros que ainda não tinham auditoria
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['operation_types', 'vessels', 'wagon_types', 'wagons', 'locomotives', 'rail_tracks', 'storage_units'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_row' AND tgrelid = t::regclass) THEN
      EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_audit_row()', t);
    END IF;
  END LOOP;
END $$;

-- 2. Data de cadastro (ordenação e "criado em" nas telas)
ALTER TABLE operation_types ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE vessels         ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE blocklist_entries ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- 3. Navio: IMO é único por cliente só quando informado (navios pequenos podem não ter)
--    (a restrição UNIQUE (tenant_id, imo_number) já trata nulos como diferentes)

-- 4. Portos e tipos de contêiner mais usados no Mercosul (catálogos do sistema, iguais para todos)
INSERT INTO ports (unlocode, name, country_code) VALUES
 ('BRSSZ', 'Santos', 'BR'), ('BRPNG', 'Paranaguá', 'BR'), ('BRRIG', 'Rio Grande', 'BR'), ('BRITJ', 'Itajaí', 'BR'),
 ('BRNVT', 'Navegantes', 'BR'), ('BRIOA', 'Itapoá', 'BR'), ('BRSFS', 'São Francisco do Sul', 'BR'), ('BRRIO', 'Rio de Janeiro', 'BR'),
 ('BRITG', 'Itaguaí', 'BR'), ('BRVIX', 'Vitória', 'BR'), ('BRSSA', 'Salvador', 'BR'), ('BRSUA', 'Suape', 'BR'),
 ('BRPEC', 'Pecém', 'BR'), ('BRMAO', 'Manaus', 'BR'), ('BRVDC', 'Vila do Conde', 'BR'), ('BRITQ', 'Itaqui', 'BR'),
 ('ARBUE', 'Buenos Aires', 'AR'), ('ARZAE', 'Zárate', 'AR'), ('ARROS', 'Rosario', 'AR'), ('UYMVD', 'Montevideo', 'UY'),
 ('PYASU', 'Asunción', 'PY'), ('CLSAI', 'San Antonio', 'CL'), ('CLVAP', 'Valparaíso', 'CL'), ('PECLL', 'Callao', 'PE'),
 ('USNYC', 'New York', 'US'), ('USHOU', 'Houston', 'US'), ('NLRTM', 'Rotterdam', 'NL'), ('BEANR', 'Antwerpen', 'BE'),
 ('DEHAM', 'Hamburg', 'DE'), ('ESVLC', 'Valencia', 'ES'), ('ESALG', 'Algeciras', 'ES'), ('CNSHA', 'Shanghai', 'CN'),
 ('CNNGB', 'Ningbo', 'CN'), ('SGSIN', 'Singapore', 'SG')
ON CONFLICT (unlocode) DO NOTHING;

INSERT INTO iso_container_types (code, description, length_ft, teu, is_reefer, is_tank, is_open) VALUES
 ('22G1', 'Dry 20''', 20, 1, false, false, false), ('42G1', 'Dry 40''', 40, 2, false, false, false),
 ('45G1', 'High cube 40''', 40, 2, false, false, false), ('L5G1', 'High cube 45''', 45, 2.25, false, false, false),
 ('22R1', 'Reefer 20''', 20, 1, true, false, false), ('45R1', 'Reefer high cube 40''', 40, 2, true, false, false),
 ('22T6', 'Tank 20''', 20, 1, false, true, false), ('22U1', 'Open top 20''', 20, 1, false, false, true),
 ('42U1', 'Open top 40''', 40, 2, false, false, true), ('22P1', 'Flat rack 20''', 20, 1, false, false, true),
 ('42P1', 'Flat rack 40''', 40, 2, false, false, true)
ON CONFLICT (code) DO NOTHING;

GRANT SELECT ON ports, iso_container_types TO app_runtime, app_readonly;

COMMIT;
