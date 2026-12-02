-- =====================================================================
--  Migração 020 – Relatórios
--  Aplica-se sobre 001 a 019. Rodar como postgres (superusuário).
--  Só índices: os relatórios e o portal da transportadora buscam a visita do gate de cada agendamento
--  e as janelas de um período.
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF to_regclass('public.ix_truck_visits_appointment') IS NOT NULL THEN
        RAISE EXCEPTION 'A migração 020 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'yard_inventory' AND column_name = 'planned_train_id') THEN
        RAISE EXCEPTION 'Aplique antes a migração 019.';
    END IF;
END $$;

CREATE INDEX ix_truck_visits_appointment ON truck_visits (appointment_id, created_at DESC);
CREATE INDEX ix_time_slots_facility_start ON time_slots (facility_id, starts_at);
CREATE INDEX ix_stock_movements_facility_time ON stock_movements (facility_id, occurred_at);

COMMIT;
