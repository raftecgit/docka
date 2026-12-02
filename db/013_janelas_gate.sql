-- =====================================================================
--  Migração 013 – Janelas do gate (capacidade por hora e tipo de operação)
--  Aplica-se sobre 001 a 012. Rodar como postgres (superusuário).
--
--   slot_templates        modelo semanal: dias, horário, tamanho da janela, capacidade (já existia; ganha controle)
--   time_slots            janelas concretas geradas a partir do modelo (já existia; ganha fechamento e ajuste manual)
--   capacity_constraints  restrições pontuais: fechamento, redução de capacidade, cota por transportadora
--   wanted_time_slots()   o que o modelo semanal pede para um período
--   sync_time_slots()     cria/atualiza/remove janelas futuras conforme o modelo (não mexe em janela com agendamento
--                         nem em ajuste manual)
--   v_time_slots          janela com a capacidade efetiva (restrições aplicadas) e vagas livres
--   appointments → time_slots.booked é mantido por gatilho
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'slot_templates' AND column_name = 'active') THEN
        RAISE EXCEPTION 'A migração 013 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'vessel_visits' AND column_name = 'phase') THEN
        RAISE EXCEPTION 'Aplique antes a migração 012.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 013 com um usuário superusuário (ex.: postgres).';
    END IF;
    IF EXISTS (SELECT 1 FROM slot_templates WHERE operation_type_id IS NULL)
       OR EXISTS (SELECT 1 FROM time_slots WHERE operation_type_id IS NULL) THEN
        RAISE EXCEPTION 'Há modelos ou janelas sem tipo de operação. Informe o tipo antes de aplicar a 013.';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Modelo semanal
-- ---------------------------------------------------------------------
ALTER TABLE slot_templates
    ALTER COLUMN operation_type_id SET NOT NULL,
    ALTER COLUMN valid_from SET DEFAULT current_date,
    ADD COLUMN active     boolean NOT NULL DEFAULT true,
    ADD COLUMN notes      text,
    ADD COLUMN created_by uuid REFERENCES users(id),
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
    -- '24:00' é aceito como fim do dia; janelas que viram a noite são dois modelos (22–24 e 00–06)
    ADD CONSTRAINT slot_templates_hours_check    CHECK (end_time > start_time),
    ADD CONSTRAINT slot_templates_minutes_check  CHECK (slot_minutes IN (15, 20, 30, 60, 90, 120, 180, 240)),
    ADD CONSTRAINT slot_templates_capacity_check CHECK (capacity BETWEEN 0 AND 999 AND priority_reserved BETWEEN 0 AND capacity),
    ADD CONSTRAINT slot_templates_days_check     CHECK (cardinality(weekdays) > 0 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
    ADD CONSTRAINT slot_templates_valid_check    CHECK (valid_to IS NULL OR valid_to >= valid_from);
CREATE INDEX ix_slot_templates_facility ON slot_templates (facility_id, operation_type_id) WHERE active;

-- ---------------------------------------------------------------------
-- 2. Janelas concretas
-- ---------------------------------------------------------------------
ALTER TABLE time_slots DROP CONSTRAINT time_slots_template_id_fkey;
ALTER TABLE time_slots
    ADD CONSTRAINT time_slots_template_id_fkey FOREIGN KEY (template_id) REFERENCES slot_templates(id) ON DELETE SET NULL,
    ALTER COLUMN operation_type_id SET NOT NULL,
    ADD COLUMN starts_at         timestamptz GENERATED ALWAYS AS (lower(period)) STORED,
    ADD COLUMN capacity_override boolean NOT NULL DEFAULT false,   -- capacidade mudada à mão: o modelo não sobrescreve
    ADD COLUMN closed_reason     text,
    ADD COLUMN closed_by         uuid REFERENCES users(id),
    ADD COLUMN closed_at         timestamptz,
    ADD COLUMN created_at        timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN updated_at        timestamptz NOT NULL DEFAULT now(),
    ADD CONSTRAINT time_slots_priority_check CHECK (priority_reserved BETWEEN 0 AND capacity),
    ADD CONSTRAINT time_slots_closed_check   CHECK (status <> 'closed' OR closed_reason IS NOT NULL);
CREATE UNIQUE INDEX ux_time_slots_start ON time_slots (facility_id, operation_type_id, starts_at);

-- ---------------------------------------------------------------------
-- 3. Restrições pontuais
-- ---------------------------------------------------------------------
ALTER TABLE capacity_constraints
    ADD COLUMN cancelled_at timestamptz,
    ADD COLUMN cancelled_by uuid REFERENCES users(id),
    ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now(),
    ADD CONSTRAINT capacity_constraints_value_check CHECK (
        (constraint_type = 'closure' AND value IS NULL)
     OR (constraint_type IN ('capacity_reduction', 'company_quota') AND value IS NOT NULL AND value >= 0)
     OR  constraint_type = 'vessel_cutoff'),
    ADD CONSTRAINT capacity_constraints_company_check CHECK (constraint_type <> 'company_quota' OR company_id IS NOT NULL),
    ADD CONSTRAINT capacity_constraints_period_check  CHECK (NOT isempty(period) AND NOT lower_inf(period) AND NOT upper_inf(period));
CREATE INDEX ix_capacity_constraints_lookup ON capacity_constraints USING gist (facility_id, period) WHERE cancelled_at IS NULL;

-- gatilhos de auditoria e updated_at que faltavam
CREATE TRIGGER set_updated_at BEFORE UPDATE ON time_slots           FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON capacity_constraints FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON time_slots FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- 4. Agendados por janela: mantido pelos agendamentos
-- ---------------------------------------------------------------------
CREATE FUNCTION trg_slot_booked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        UPDATE time_slots s SET booked = (SELECT count(*) FROM appointments a
                                           WHERE a.slot_id = s.id AND a.status NOT IN ('cancelled', 'rejected'))
         WHERE s.id = OLD.slot_id;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        UPDATE time_slots s SET booked = (SELECT count(*) FROM appointments a
                                           WHERE a.slot_id = s.id AND a.status NOT IN ('cancelled', 'rejected'))
         WHERE s.id = NEW.slot_id;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER slot_booked AFTER INSERT OR DELETE OR UPDATE OF slot_id, status ON appointments
    FOR EACH ROW EXECUTE FUNCTION trg_slot_booked();

-- ---------------------------------------------------------------------
-- 5. Geração das janelas a partir do modelo semanal
-- ---------------------------------------------------------------------
-- O que o modelo pede entre p_from e p_to (datas locais da instalação). Quando dois modelos do mesmo tipo
-- cobrem o mesmo horário, vale o de vigência mais recente.
CREATE FUNCTION wanted_time_slots(p_facility uuid, p_from date, p_to date)
RETURNS TABLE (tenant_id uuid, template_id uuid, area_id uuid, operation_type_id uuid,
               starts_at timestamptz, ends_at timestamptz, capacity int, priority_reserved int)
LANGUAGE sql STABLE AS $$
    SELECT DISTINCT ON (t.operation_type_id, s.st)
           t.tenant_id, t.id, t.area_id, t.operation_type_id, s.st, s.st + make_interval(mins => t.slot_minutes),
           t.capacity, t.priority_reserved
      FROM facilities f
      JOIN slot_templates t ON t.facility_id = f.id AND t.active
     CROSS JOIN generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d(day)
     CROSS JOIN LATERAL generate_series(d.day + t.start_time,
                                        d.day + t.end_time - make_interval(mins => t.slot_minutes),
                                        make_interval(mins => t.slot_minutes)) g(local_start)
     CROSS JOIN LATERAL (SELECT g.local_start AT TIME ZONE f.timezone AS st) s
     WHERE f.id = p_facility
       AND extract(dow FROM d.day)::smallint = ANY (t.weekdays)
       AND d.day::date >= t.valid_from
       AND (t.valid_to IS NULL OR d.day::date <= t.valid_to)
     ORDER BY t.operation_type_id, s.st, t.valid_from DESC, t.created_at DESC
$$;

-- Cria as janelas de hoje em diante e acerta ao modelo as que ainda não terminaram. Nunca mexe em janela com agendamento ativo
-- abaixo da capacidade nova, em capacidade ajustada à mão, nem em janela fechada à mão.
CREATE FUNCTION sync_time_slots(p_facility uuid, p_from date, p_to date)
RETURNS TABLE (created int, updated int, removed int)
LANGUAGE plpgsql AS $$
DECLARE
    v_tz text;
    v_start timestamptz;
    v_end timestamptz;
    c int := 0; u int := 0; r int := 0;
BEGIN
    SELECT timezone INTO v_tz FROM facilities WHERE id = p_facility;
    IF v_tz IS NULL THEN RETURN QUERY SELECT 0, 0, 0; RETURN; END IF;
    v_start := p_from::timestamp AT TIME ZONE v_tz;
    v_end   := (p_to + 1)::timestamp AT TIME ZONE v_tz;

    -- novas
    INSERT INTO time_slots (tenant_id, facility_id, area_id, operation_type_id, template_id, period, capacity, priority_reserved)
    SELECT w.tenant_id, p_facility, w.area_id, w.operation_type_id, w.template_id, tstzrange(w.starts_at, w.ends_at),
           w.capacity, w.priority_reserved
      FROM wanted_time_slots(p_facility, p_from, p_to) w
     WHERE w.ends_at > (date_trunc('day', now() AT TIME ZONE v_tz) AT TIME ZONE v_tz)   -- o dia de hoje inteiro, para a grade
    ON CONFLICT (facility_id, operation_type_id, starts_at) DO NOTHING;
    GET DIAGNOSTICS c = ROW_COUNT;

    -- mudanças do modelo em janelas que ainda não terminaram
    UPDATE time_slots x
       SET capacity = w.capacity, priority_reserved = w.priority_reserved, template_id = w.template_id,
           period = tstzrange(w.starts_at, w.ends_at), area_id = w.area_id
      FROM wanted_time_slots(p_facility, p_from, p_to) w
     WHERE x.facility_id = p_facility AND x.operation_type_id = w.operation_type_id AND x.starts_at = w.starts_at
       AND upper(x.period) > now()
       AND NOT x.capacity_override
       AND w.capacity >= x.booked
       AND (x.capacity, x.priority_reserved, x.template_id, upper(x.period), x.area_id)
           IS DISTINCT FROM (w.capacity, w.priority_reserved, w.template_id, w.ends_at, w.area_id);
    GET DIAGNOSTICS u = ROW_COUNT;

    -- janelas que o modelo não pede mais (sem agendamento, sem ajuste manual, abertas)
    DELETE FROM time_slots x
     WHERE x.facility_id = p_facility
       AND x.starts_at >= v_start AND x.starts_at < v_end
       AND upper(x.period) > now()
       AND x.status = 'open' AND NOT x.capacity_override
       AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = x.id)
       AND NOT EXISTS (SELECT 1 FROM wanted_time_slots(p_facility, p_from, p_to) w
                        WHERE w.operation_type_id = x.operation_type_id AND w.starts_at = x.starts_at);
    GET DIAGNOSTICS r = ROW_COUNT;

    RETURN QUERY SELECT c, u, r;
END $$;

-- ---------------------------------------------------------------------
-- 6. Janela com capacidade efetiva
--    fechamento (janela ou restrição) → 0 · redução → menor valor entre capacidade e restrição
-- ---------------------------------------------------------------------
CREATE VIEW v_time_slots WITH (security_invoker = true) AS
SELECT s.*,
       k.closure_reason,
       k.reduced_to,
       k.constraint_ids,
       (s.status = 'closed' OR k.closure_reason IS NOT NULL) AS is_closed,
       CASE WHEN s.status = 'closed' OR k.closure_reason IS NOT NULL THEN 0
            ELSE LEAST(s.capacity, COALESCE(k.reduced_to, s.capacity)) END AS effective_capacity,
       GREATEST(0, CASE WHEN s.status = 'closed' OR k.closure_reason IS NOT NULL THEN 0
                        ELSE LEAST(s.capacity, COALESCE(k.reduced_to, s.capacity)) END - s.booked) AS free
  FROM time_slots s
  LEFT JOIN LATERAL (
        SELECT min(c.reason) FILTER (WHERE c.constraint_type = 'closure')            AS closure_reason,
               min(c.value)  FILTER (WHERE c.constraint_type = 'capacity_reduction') AS reduced_to,
               array_agg(c.id)                                                       AS constraint_ids
          FROM capacity_constraints c
         WHERE c.facility_id = s.facility_id
           AND c.cancelled_at IS NULL
           AND c.constraint_type IN ('closure', 'capacity_reduction')
           AND c.period && s.period
           AND (c.operation_type_id IS NULL OR c.operation_type_id = s.operation_type_id)
           AND (c.area_id IS NULL OR s.area_id IS NULL OR c.area_id = s.area_id)
  ) k ON true;

GRANT SELECT ON v_time_slots TO app_runtime, app_readonly;
GRANT EXECUTE ON FUNCTION wanted_time_slots(uuid, date, date), sync_time_slots(uuid, date, date) TO app_runtime;

-- ---------------------------------------------------------------------
-- 7. Modelo de aviso às transportadoras
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'slot_notice', 'in_app', 'pt-BR', 'Aviso do terminal', 'Janela {janela} em {terminal}: {mensagem}'),
 (NULL, 'slot_notice', 'in_app', 'es',    'Aviso de la terminal', 'Ventana {janela} en {terminal}: {mensagem}'),
 (NULL, 'slot_notice', 'in_app', 'en',    'Terminal notice', 'Slot {janela} at {terminal}: {mensagem}');

COMMIT;
