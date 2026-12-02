-- =====================================================================
--  Migração 015 – Gate (console do operador)
--  Aplica-se sobre 001 a 014. Rodar como postgres (superusuário).
--
--   truck_visits        a visita do caminhão: pré-gate → no pátio → concluída (ou recusada / no balcão)
--   gate_transactions   cada passagem (entrada/saída) de cada contêiner: lido, lacre, avarias, balança, VGM, ressalva
--   eir_documents       EIR por contêiner em cada passagem
--   gate_settings()     tolerâncias do terminal (facilities.settings → gate.*), com padrão
--   mark_no_shows()     agendamento que passou da tolerância de atraso sem chegar vira no-show
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'truck_visits' AND column_name = 'company_id') THEN
        RAISE EXCEPTION 'A migração 015 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'appointments' AND column_name = 'cancelled_at') THEN
        RAISE EXCEPTION 'Aplique antes a migração 014.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 015 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1. Visita do caminhão
-- ---------------------------------------------------------------------
ALTER TABLE truck_visits
    ADD COLUMN company_id      uuid REFERENCES companies(id),
    ADD COLUMN counter_type    text CHECK (counter_type IN ('standard', 'customs', 'dangerous_goods')),
    ADD COLUMN counter_reason  text,
    ADD COLUMN reject_reason   text,
    ADD COLUMN override_reason text,
    ADD COLUMN override_by     uuid REFERENCES users(id),
    ADD COLUMN created_by      uuid REFERENCES users(id),
    ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN updated_at      timestamptz NOT NULL DEFAULT now(),
    ADD CONSTRAINT truck_visits_reject_check CHECK (status <> 'rejected' OR reject_reason IS NOT NULL);
-- um agendamento tem no máximo uma visita em andamento
CREATE UNIQUE INDEX ux_truck_visits_open ON truck_visits (appointment_id) WHERE status IN ('pre_gate', 'in_yard', 'troubled');
CREATE INDEX ix_truck_visits_facility ON truck_visits (facility_id, status, pre_gate_at);
CREATE INDEX ix_truck_visits_gate_in ON truck_visits (facility_id, gate_in_at DESC);

ALTER TABLE gate_transactions
    ADD COLUMN lane_id         uuid REFERENCES facility_areas(id),
    ADD COLUMN damages         text[] NOT NULL DEFAULT '{}',
    ADD COLUMN scale_weight_kg numeric(10, 1),
    ADD COLUMN vgm_kg          numeric(10, 1),
    ADD COLUMN overridden      boolean NOT NULL DEFAULT false,
    ALTER COLUMN processed_at SET DEFAULT now();
CREATE INDEX ix_gate_tx_visit ON gate_transactions (truck_visit_id, processed_at);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON truck_visits FOR EACH ROW EXECUTE FUNCTION trg_set_updated_at();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON truck_visits FOR EACH ROW EXECUTE FUNCTION trg_audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON gate_transactions FOR EACH ROW EXECUTE FUNCTION trg_audit_row();

-- lacre esperado (exportação: informado no agendamento; importação: o do pátio)
ALTER TABLE appointment_items ADD COLUMN vgm_kg numeric(10, 1);

-- ---------------------------------------------------------------------
-- 2. Tolerâncias do terminal (facilities.settings → {"gate": {...}})
-- ---------------------------------------------------------------------
CREATE FUNCTION gate_settings(p_facility uuid)
RETURNS TABLE (early_min int, late_min int, vgm_pct numeric)
LANGUAGE sql STABLE AS $$
    SELECT COALESCE((f.settings #>> '{gate,earlyToleranceMin}')::int, 60),
           COALESCE((f.settings #>> '{gate,lateToleranceMin}')::int, 30),
           COALESCE((f.settings #>> '{gate,vgmTolerancePct}')::numeric, 5)
      FROM facilities f WHERE f.id = p_facility
$$;

-- ---------------------------------------------------------------------
-- 3. No-show automático: janela terminou há mais que a tolerância de atraso e o caminhão não chegou
-- ---------------------------------------------------------------------
CREATE FUNCTION mark_no_shows(p_facility uuid) RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
    PERFORM set_config('app.event_source', 'system', true);
    UPDATE appointments a SET status = 'no_show', no_show_at = now()
      FROM time_slots s, gate_settings(p_facility) g
     WHERE s.id = a.slot_id AND a.facility_id = p_facility
       AND a.status IN ('requested', 'pending_release', 'confirmed', 'en_route')
       AND upper(s.period) + make_interval(mins => g.late_min) < now()
       AND NOT EXISTS (SELECT 1 FROM truck_visits v WHERE v.appointment_id = a.id AND v.status <> 'rejected');
    GET DIAGNOSTICS n = ROW_COUNT;
    PERFORM set_config('app.event_source', '', true);
    RETURN n;
END $$;

-- ---------------------------------------------------------------------
-- 4. Sequências de documentos (EIR etc.) para instalações criadas antes da 006
-- ---------------------------------------------------------------------
SELECT seed_facility_sequences(f.tenant_id, f.id) FROM facilities f
 WHERE NOT EXISTS (SELECT 1 FROM document_sequences d WHERE d.facility_id = f.id AND d.doc_type = 'eir');

GRANT EXECUTE ON FUNCTION gate_settings(uuid), mark_no_shows(uuid) TO app_runtime;
GRANT EXECUTE ON FUNCTION gate_settings(uuid) TO app_readonly;

-- ---------------------------------------------------------------------
-- 5. Mensagem para o app do motorista
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (tenant_id, code, channel, locale, subject, body) VALUES
 (NULL, 'gate_in',     'push', 'pt-BR', 'Entrada liberada', '{ref}: siga para {destino}.'),
 (NULL, 'gate_in',     'push', 'es',    'Entrada liberada', '{ref}: siga hacia {destino}.'),
 (NULL, 'gate_in',     'push', 'en',    'Entry cleared', '{ref}: go to {destino}.'),
 (NULL, 'gate_reject', 'push', 'pt-BR', 'Entrada recusada', '{ref}: {motivo}.'),
 (NULL, 'gate_reject', 'push', 'es',    'Entrada rechazada', '{ref}: {motivo}.'),
 (NULL, 'gate_reject', 'push', 'en',    'Entry refused', '{ref}: {motivo}.')
ON CONFLICT DO NOTHING;

COMMIT;
