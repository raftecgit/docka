-- =====================================================================
--  Migração 014 – Agendamentos
--  Aplica-se sobre 001 a 013. Rodar como postgres (superusuário).
--
--   appointments            ganha remarcação, cancelamento, no-show e observações
--   appointment_events      preenchido por gatilho a cada mudança de situação ou de janela
--   next_appointment_ref()  número AG-000001 único por cliente (não por instalação)
--   slot_availability()     a janela aceita mais um caminhão desta transportadora?
--                           (fechada, já passou, lotada, só prioritários, cota da transportadora)
--   appointment_holds()     bloqueios de carga ativos dos contêineres de um agendamento
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'appointments' AND column_name = 'cancelled_at') THEN
        RAISE EXCEPTION 'A migração 014 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'slot_templates' AND column_name = 'active') THEN
        RAISE EXCEPTION 'Aplique antes a migração 013.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 014 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Agendamento
-- ---------------------------------------------------------------------
ALTER TABLE appointments
    ADD COLUMN notes             text,
    ADD COLUMN reschedule_count  int NOT NULL DEFAULT 0,
    ADD COLUMN cancelled_at      timestamptz,
    ADD COLUMN cancelled_by      uuid REFERENCES users(id),
    ADD COLUMN no_show_at        timestamptz,
    ADD COLUMN qr_sent_at        timestamptz,
    ADD CONSTRAINT appointments_cancel_check CHECK (status <> 'cancelled' OR cancel_reason IS NOT NULL);
CREATE INDEX ix_appt_company ON appointments (company_id, created_at DESC);
CREATE INDEX ix_appt_facility_eta ON appointments (facility_id, eta);

CREATE INDEX ix_appt_items_container ON appointment_items (container_number) WHERE container_number IS NOT NULL;
CREATE INDEX ix_appt_items_booking ON appointment_items (booking_number) WHERE booking_number IS NOT NULL;
ALTER TABLE appointment_items ADD CONSTRAINT appointment_items_container_check
    CHECK (container_number IS NULL OR container_number ~ '^[A-Z]{4}[0-9]{7}$');

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON appointments FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- ---------------------------------------------------------------------
-- 2. Histórico automático
--    origem: app.event_source (web, app, api, gate, system); autor: app.user_id
-- ---------------------------------------------------------------------
CREATE FUNCTION trg_appointment_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_source text := COALESCE(NULLIF(current_setting('app.event_source', true), ''), 'web');
    v_actor  uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
    v_details jsonb := '{}';
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO appointment_events (tenant_id, appointment_id, from_status, to_status, source, actor_id, details)
        VALUES (NEW.tenant_id, NEW.id, NULL, NEW.status, v_source, v_actor,
                jsonb_build_object('event', 'created', 'via', NEW.created_via));
        RETURN NULL;
    END IF;
    IF NEW.slot_id IS DISTINCT FROM OLD.slot_id THEN
        v_details := jsonb_build_object('event', 'rescheduled',
            'from', (SELECT lower(period) FROM time_slots WHERE id = OLD.slot_id),
            'to',   (SELECT lower(period) FROM time_slots WHERE id = NEW.slot_id));
    ELSIF NEW.status = 'cancelled' THEN
        v_details := jsonb_build_object('event', 'cancelled', 'reason', NEW.cancel_reason);
    ELSIF NEW.qr_sent_at IS DISTINCT FROM OLD.qr_sent_at AND NEW.status = OLD.status THEN
        v_details := jsonb_build_object('event', 'qrSent');
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
        v_details := jsonb_build_object('event', 'status');
    ELSE
        RETURN NULL;
    END IF;
    INSERT INTO appointment_events (tenant_id, appointment_id, from_status, to_status, source, actor_id, details)
    VALUES (NEW.tenant_id, NEW.id, OLD.status, NEW.status, v_source, v_actor, v_details);
    RETURN NULL;
END $$;
CREATE TRIGGER appointment_event AFTER INSERT OR UPDATE OF status, slot_id, qr_sent_at ON appointments
    FOR EACH ROW EXECUTE FUNCTION trg_appointment_event();

-- ---------------------------------------------------------------------
-- 3. Número do agendamento: um contador por cliente
-- ---------------------------------------------------------------------
CREATE FUNCTION next_appointment_ref(p_tenant uuid) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO document_sequences (tenant_id, facility_id, doc_type, format, reset_policy)
    VALUES (p_tenant, NULL, 'appointment', 'AG-{seq:6}', 'never')
    ON CONFLICT DO NOTHING;
    RETURN next_document_number(p_tenant, NULL, 'appointment');
END $$;

-- ---------------------------------------------------------------------
-- 4. A janela aceita mais um caminhão?
--    Retorna as vagas que esta transportadora ainda pode usar e o motivo quando não pode.
--    Motivos: closed, past, full, priorityOnly, quota
-- ---------------------------------------------------------------------
CREATE FUNCTION slot_availability(p_slot uuid, p_company uuid, p_priority boolean DEFAULT false, p_ignore_appointment uuid DEFAULT NULL)
RETURNS TABLE (free int, reason text, quota int, quota_used int)
LANGUAGE plpgsql STABLE AS $$
DECLARE
    s record;
    v_used int;
    v_free int;
    v_quota int;
    v_quota_used int;
BEGIN
    SELECT * INTO s FROM v_time_slots WHERE id = p_slot;
    IF NOT FOUND THEN RETURN QUERY SELECT 0, 'notFound'::text, NULL::int, NULL::int; RETURN; END IF;
    IF upper(s.period) <= now() THEN RETURN QUERY SELECT 0, 'past'::text, NULL::int, NULL::int; RETURN; END IF;
    IF s.is_closed THEN RETURN QUERY SELECT 0, 'closed'::text, NULL::int, NULL::int; RETURN; END IF;

    SELECT count(*) INTO v_used FROM appointments a
     WHERE a.slot_id = p_slot AND a.status NOT IN ('cancelled', 'rejected') AND a.id IS DISTINCT FROM p_ignore_appointment;
    -- prioritários usam toda a capacidade; os demais deixam as vagas reservadas
    v_free := s.effective_capacity - v_used - CASE WHEN p_priority THEN 0 ELSE s.priority_reserved END;

    SELECT min(c.value) INTO v_quota FROM capacity_constraints c
     WHERE c.facility_id = s.facility_id AND c.cancelled_at IS NULL AND c.constraint_type = 'company_quota'
       AND c.company_id = p_company AND c.period && s.period
       AND (c.operation_type_id IS NULL OR c.operation_type_id = s.operation_type_id);
    IF v_quota IS NOT NULL THEN
        SELECT count(*) INTO v_quota_used FROM appointments a
         WHERE a.slot_id = p_slot AND a.company_id = p_company AND a.status NOT IN ('cancelled', 'rejected')
           AND a.id IS DISTINCT FROM p_ignore_appointment;
    END IF;

    IF v_free <= 0 THEN
        RETURN QUERY SELECT 0,
            CASE WHEN NOT p_priority AND s.effective_capacity - v_used > 0 THEN 'priorityOnly' ELSE 'full' END,
            v_quota, v_quota_used;
        RETURN;
    END IF;
    IF v_quota IS NOT NULL AND v_quota_used >= v_quota THEN
        RETURN QUERY SELECT 0, 'quota'::text, v_quota, v_quota_used; RETURN;
    END IF;
    RETURN QUERY SELECT CASE WHEN v_quota IS NULL THEN v_free ELSE LEAST(v_free, v_quota - v_quota_used) END, NULL::text, v_quota, v_quota_used;
END $$;

-- ---------------------------------------------------------------------
-- 5. Bloqueios de carga ativos (aduana, armador, pagamento…) dos contêineres do agendamento
-- ---------------------------------------------------------------------
CREATE FUNCTION container_holds(p_facility uuid, p_containers text[])
RETURNS TABLE (container_number text, hold_type text, external_ref text, applied_at timestamptz)
LANGUAGE sql STABLE AS $$
    SELECT h.container_number, h.hold_type, h.external_ref, h.applied_at
      FROM cargo_holds h
     WHERE h.facility_id = p_facility AND h.active AND h.container_number = ANY (p_containers)
     ORDER BY h.applied_at
$$;

GRANT EXECUTE ON FUNCTION next_appointment_ref(uuid), slot_availability(uuid, uuid, boolean, uuid), container_holds(uuid, text[]) TO app_runtime;
GRANT EXECUTE ON FUNCTION slot_availability(uuid, uuid, boolean, uuid), container_holds(uuid, text[]) TO app_readonly;

-- ---------------------------------------------------------------------
-- 6. Modelos de mensagem
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'appointment_rescheduled', 'push', 'pt-BR', 'Agendamento remarcado', '{ref}: nova janela {janela} em {terminal}. O QR Code continua o mesmo.'),
 (NULL, 'appointment_rescheduled', 'push', 'es',    'Turno reprogramado', '{ref}: nueva ventana {janela} en {terminal}. El código QR sigue siendo el mismo.'),
 (NULL, 'appointment_rescheduled', 'push', 'en',    'Appointment rescheduled', '{ref}: new slot {janela} at {terminal}. Your QR code stays the same.'),
 (NULL, 'appointment_cancelled',   'push', 'pt-BR', 'Agendamento cancelado', '{ref} ({janela}) foi cancelado: {motivo}.'),
 (NULL, 'appointment_cancelled',   'push', 'es',    'Turno cancelado', '{ref} ({janela}) fue cancelado: {motivo}.'),
 (NULL, 'appointment_cancelled',   'push', 'en',    'Appointment cancelled', '{ref} ({janela}) was cancelled: {motivo}.')
ON CONFLICT DO NOTHING;

COMMIT;
