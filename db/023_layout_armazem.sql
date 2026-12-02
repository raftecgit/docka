-- =====================================================================
--  Migração 023 – Desenho do armazém (2D) e visualização 3D
--  Aplica-se sobre 001 a 022. Rodar como postgres (superusuário).
--
--  warehouse_layouts     um desenho por armazém (facility_areas do tipo 'warehouse'): prédio, elementos e fluxos.
--                        O desenho É a estrutura do armazém: ao salvar, a função layout_sync cria/ajusta
--                          - os endereços (storage_units) de cada posição de prateleira e de cada área de chão;
--                          - as docas (facility_areas 'dock'), com o sentido: entrada, saída ou as duas.
--  cargo_lot_positions   em quais endereços está cada lote e quantos paletes em cada um
--                        (um lote de 20 paletes pode ocupar 20 posições). cargo_lots.storage_unit_id
--                        continua sendo o endereço principal.
--
--  Códigos dos endereços (gerados aqui, numa função só):
--    prateleira (porta-paletes)  R{rua}-{módulo}{lado}-{nível}-{posição}   ex.: R01-03-2-1, R02-05B-4-2
--    área de chão (blocado…)     {prefixo}{faixa}                          ex.: RUA-A-01 … RUA-A-12, QUA-01
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.warehouse_layouts') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 023 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF to_regclass('public.web_push_subscriptions') IS NULL THEN
        RAISE EXCEPTION 'Aplique antes a migração 022.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Desenho
-- ---------------------------------------------------------------------
CREATE TABLE warehouse_layouts (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id),
    facility_id  uuid NOT NULL REFERENCES facilities(id),
    area_id      uuid NOT NULL UNIQUE REFERENCES facility_areas(id),   -- o armazém desenhado
    width_m      numeric(7,2) NOT NULL CHECK (width_m BETWEEN 5 AND 1000),
    depth_m      numeric(7,2) NOT NULL CHECK (depth_m BETWEEN 5 AND 1000),
    height_m     numeric(5,2) NOT NULL CHECK (height_m BETWEEN 3 AND 60),
    elements     jsonb NOT NULL DEFAULT '[]',
    flows        jsonb NOT NULL DEFAULT '[]',
    version      int NOT NULL DEFAULT 1,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    updated_by   uuid REFERENCES users(id)
);
ALTER TABLE warehouse_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON warehouse_layouts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON warehouse_layouts FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON warehouse_layouts FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- 2. Lote em várias posições
-- ---------------------------------------------------------------------
CREATE TABLE cargo_lot_positions (
    tenant_id        uuid NOT NULL REFERENCES tenants(id),
    lot_id           uuid NOT NULL REFERENCES cargo_lots(id) ON DELETE CASCADE,
    storage_unit_id  uuid NOT NULL REFERENCES storage_units(id),
    pallets          int NOT NULL DEFAULT 1 CHECK (pallets > 0),
    packages         int CHECK (packages >= 0),
    placed_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (lot_id, storage_unit_id)
);
CREATE INDEX ix_lot_positions_unit ON cargo_lot_positions (storage_unit_id);
ALTER TABLE cargo_lot_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cargo_lot_positions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cargo_lot_positions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON cargo_lot_positions FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

GRANT SELECT, INSERT, UPDATE, DELETE ON warehouse_layouts, cargo_lot_positions TO app_runtime;
GRANT SELECT ON warehouse_layouts, cargo_lot_positions TO app_readonly;

-- ---------------------------------------------------------------------
-- 3. Endereços de um desenho (fonte única dos códigos)
-- ---------------------------------------------------------------------
CREATE FUNCTION layout_positions(p_elements jsonb)
RETURNS TABLE (code text, element_id text, kind text, street int, module int, side text, level int, pos int, lane int, capacity int)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    e jsonb;
    v_street int; v_mod int; v_lvl int; v_pos int; v_sides int; v_side text; v_lane int; v_prefix text;
BEGIN
    FOR e IN SELECT jsonb_array_elements(COALESCE(p_elements, '[]')) LOOP
        IF e->>'type' = 'rack' THEN
            v_street := (e->>'street')::int;
            v_sides  := COALESCE((e->>'sides')::int, 1);
            FOR v_mod IN 1 .. (e->>'modules')::int LOOP
                FOREACH v_side IN ARRAY CASE WHEN v_sides = 2 THEN ARRAY['A', 'B'] ELSE ARRAY[''] END LOOP
                    FOR v_lvl IN 1 .. (e->>'levels')::int LOOP
                        FOR v_pos IN 1 .. (e->>'perLevel')::int LOOP
                            code := format('R%s-%s%s-%s-%s', lpad(v_street::text, 2, '0'), lpad(v_mod::text, 2, '0'), v_side, v_lvl, v_pos);
                            element_id := e->>'id'; kind := 'rack'; street := v_street; module := v_mod;
                            side := NULLIF(v_side, ''); level := v_lvl; pos := v_pos; lane := NULL; capacity := 1;
                            RETURN NEXT;
                        END LOOP;
                    END LOOP;
                END LOOP;
            END LOOP;
        ELSIF e->>'type' = 'floor' THEN
            v_prefix := upper(e->>'prefix');
            FOR v_lane IN 1 .. COALESCE((e->>'lanes')::int, 1) LOOP
                code := v_prefix || lpad(v_lane::text, 2, '0');
                element_id := e->>'id'; kind := 'floor'; street := NULL; module := NULL;
                side := NULL; level := NULL; pos := NULL; lane := v_lane; capacity := (e->>'capacity')::int;
                RETURN NEXT;
            END LOOP;
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 4. Aplicar o desenho à estrutura do armazém
--    Erros com código próprio (a API traduz):
--      DK001 endereço com carga sairia do desenho     DK002 endereço repetido no desenho
--      DK003 código já usado por outro tipo de lugar  DK004 doca com código de outro tipo de área
-- ---------------------------------------------------------------------
CREATE FUNCTION layout_sync(p_layout uuid)
RETURNS TABLE (created int, linked int, removed int, docks int)
LANGUAGE plpgsql AS $$
DECLARE
    l   warehouse_layouts%ROWTYPE;
    v_dup text; v_busy text; v_other text; v_new int;
    d   jsonb;
BEGIN
    SELECT * INTO l FROM warehouse_layouts WHERE id = p_layout;
    IF NOT FOUND THEN RAISE EXCEPTION 'layout % não encontrado', p_layout; END IF;

    DROP TABLE IF EXISTS _pos;
    CREATE TEMP TABLE _pos ON COMMIT DROP AS SELECT * FROM layout_positions(l.elements);

    SELECT string_agg(code, ', ') INTO v_dup FROM (SELECT code FROM _pos GROUP BY code HAVING count(*) > 1 LIMIT 10) x;
    IF v_dup IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'DK002', MESSAGE = v_dup; END IF;

    SELECT string_agg(p.code, ', ') INTO v_other FROM (
        SELECT p.code FROM _pos p JOIN storage_units su ON su.facility_id = l.facility_id AND su.code = p.code
         WHERE su.unit_type NOT IN ('warehouse_location', 'cold_room_location') LIMIT 10) p;
    IF v_other IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'DK003', MESSAGE = v_other; END IF;

    -- endereços que estavam no desenho e saem dele: não podem ter carga
    SELECT string_agg(su.code, ', ' ORDER BY su.code) INTO v_busy FROM (
        SELECT su.code FROM storage_units su
         WHERE su.facility_id = l.facility_id AND su.attrs->>'layout' = l.id::text
           AND NOT EXISTS (SELECT 1 FROM _pos p WHERE p.code = su.code)
           AND (EXISTS (SELECT 1 FROM cargo_lot_positions lp WHERE lp.storage_unit_id = su.id)
                OR EXISTS (SELECT 1 FROM cargo_lots cl WHERE cl.storage_unit_id = su.id AND cl.packages_on_hand > 0))
         ORDER BY su.code LIMIT 10) su;
    IF v_busy IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'DK001', MESSAGE = v_busy; END IF;

    -- saem do desenho: os criados por ele ficam inativos; os que já existiam antes só perdem a marca
    WITH gone AS (
        UPDATE storage_units su
           SET status = CASE WHEN su.attrs ? 'createdByLayout' THEN 'inactive' ELSE su.status END,
               attrs = su.attrs - 'layout' - 'element' - 'street' - 'module' - 'side' - 'level' - 'pos' - 'lane'
         WHERE su.facility_id = l.facility_id AND su.attrs->>'layout' = l.id::text
           AND NOT EXISTS (SELECT 1 FROM _pos p WHERE p.code = su.code)
        RETURNING 1)
    SELECT count(*) INTO removed FROM gone;

    -- já existem mas ainda não estavam neste desenho (ou estavam inativos): contam como novos endereços
    SELECT count(*) INTO v_new FROM storage_units su JOIN _pos p ON p.code = su.code
     WHERE su.facility_id = l.facility_id
       AND (su.attrs->>'layout' IS DISTINCT FROM l.id::text OR su.status = 'inactive');

    -- já existem (inclusive os de antes do desenho): ligam ao desenho e ajustam a capacidade
    WITH upd AS (
        UPDATE storage_units su
           SET area_id = COALESCE(su.area_id, l.area_id),
               capacity = p.capacity, uom = 'pallet',
               status = CASE WHEN su.status = 'inactive' THEN 'active' ELSE su.status END,
               attrs = su.attrs || jsonb_strip_nulls(jsonb_build_object(
                   'layout', l.id::text, 'element', p.element_id, 'street', p.street, 'module', p.module,
                   'side', p.side, 'level', p.level, 'pos', p.pos, 'lane', p.lane))
          FROM _pos p
         WHERE su.facility_id = l.facility_id AND su.code = p.code
        RETURNING 1)
    SELECT count(*) INTO linked FROM upd;

    WITH ins AS (
        INSERT INTO storage_units (tenant_id, facility_id, area_id, code, unit_type, capacity, uom, status, attrs)
        SELECT l.tenant_id, l.facility_id, l.area_id, p.code, 'warehouse_location', p.capacity, 'pallet', 'active',
               jsonb_strip_nulls(jsonb_build_object(
                   'layout', l.id::text, 'createdByLayout', true, 'element', p.element_id, 'street', p.street,
                   'module', p.module, 'side', p.side, 'level', p.level, 'pos', p.pos, 'lane', p.lane))
          FROM _pos p
         WHERE NOT EXISTS (SELECT 1 FROM storage_units su WHERE su.facility_id = l.facility_id AND su.code = p.code)
        RETURNING 1)
    SELECT count(*) + v_new INTO created FROM ins;

    -- docas
    docks := 0;
    FOR d IN SELECT x FROM jsonb_array_elements(l.elements) x WHERE x->>'type' = 'dock' LOOP
        IF EXISTS (SELECT 1 FROM facility_areas fa WHERE fa.facility_id = l.facility_id AND fa.code = d->>'code' AND fa.area_type <> 'dock') THEN
            RAISE EXCEPTION USING ERRCODE = 'DK004', MESSAGE = d->>'code';
        END IF;
        INSERT INTO facility_areas (tenant_id, facility_id, code, name, area_type, attrs)
        VALUES (l.tenant_id, l.facility_id, d->>'code', COALESCE(NULLIF(d->>'label', ''), d->>'code'), 'dock',
                jsonb_build_object('kind', COALESCE(d->>'dockKind', 'truck'), 'short', COALESCE(NULLIF(d->>'short', ''), d->>'code'),
                                   'direction', COALESCE(d->>'direction', 'both'), 'layout', l.id::text, 'warehouseAreaId', l.area_id::text))
        ON CONFLICT (facility_id, code) DO UPDATE
           SET name = EXCLUDED.name,
               active = true,
               attrs = facility_areas.attrs || jsonb_build_object(
                   'kind', COALESCE(d->>'dockKind', facility_areas.attrs->>'kind', 'truck'),
                   'short', COALESCE(NULLIF(d->>'short', ''), facility_areas.attrs->>'short', d->>'code'),
                   'direction', COALESCE(d->>'direction', 'both'), 'layout', l.id::text, 'warehouseAreaId', l.area_id::text);
        docks := docks + 1;
    END LOOP;
    -- docas que saíram do desenho continuam existindo (podem ter trabalhos), só perdem a marca
    UPDATE facility_areas fa SET attrs = fa.attrs - 'layout'
     WHERE fa.facility_id = l.facility_id AND fa.area_type = 'dock' AND fa.attrs->>'layout' = l.id::text
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(l.elements) x WHERE x->>'type' = 'dock' AND x->>'code' = fa.code);

    RETURN NEXT;
END $$;

GRANT EXECUTE ON FUNCTION layout_positions(jsonb), layout_sync(uuid) TO app_runtime;

-- ---------------------------------------------------------------------
-- 5. Permissão: desenhar o armazém (ver o 3D vale para quem opera o armazém)
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description, description_i18n) VALUES
 ('warehouse.layout', 'armazem', 'Desenhar o armazém (ruas, prateleiras, áreas e docas)',
  '{"pt-BR":"Desenhar o armazém (ruas, prateleiras, áreas e docas)","es":"Diseñar el depósito (calles, estanterías, áreas y muelles)","en":"Design the warehouse (aisles, racks, areas and docks)"}');
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'warehouse.layout' FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'admin';

COMMIT;
