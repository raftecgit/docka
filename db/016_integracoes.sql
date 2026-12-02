-- =====================================================================
--  Migração 016 – Integrações e EDI
--  Aplica-se sobre 001 a 015. Rodar como postgres (superusuário).
--
--   edi_partners.out_seq         número de controle (UNB 0020) dos arquivos que o terminal envia
--   edi_partners.last_codeco_at  até quando as passagens de gate já foram enviadas em CODECO
--   edi_files.partner_id …       índice para a lista de arquivos e checagem de duplicado (sha256)
--   edi_poll_targets()           clientes com pasta de entrada EDI ativa (para a leitura automática)
--   edi_next_out_ref(partner)    próximo número de controle de saída do parceiro
-- =====================================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'edi_partners' AND column_name = 'out_seq') THEN
        RAISE EXCEPTION 'A migração 016 já foi aplicada neste banco. Não é preciso rodar de novo.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'truck_visits' AND column_name = 'company_id') THEN
        RAISE EXCEPTION 'Aplique antes a migração 015.';
    END IF;
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Rode a 016 com um usuário superusuário (ex.: postgres).';
    END IF;
END $$;

ALTER TABLE edi_partners
    ADD COLUMN out_seq        integer NOT NULL DEFAULT 0,
    ADD COLUMN last_codeco_at timestamptz;

-- o último EDI do booking é a mensagem EDI (edi_messages), não a fila de integração
UPDATE bookings SET last_edi_message_id = NULL WHERE last_edi_message_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM edi_messages m WHERE m.id = bookings.last_edi_message_id);
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_last_edi_message_id_fkey;
ALTER TABLE bookings ADD CONSTRAINT bookings_last_edi_message_id_fkey FOREIGN KEY (last_edi_message_id) REFERENCES edi_messages(id) ON DELETE SET NULL;

-- valores do erro (porto, navio…) para a mensagem traduzida na tela
ALTER TABLE edi_errors ADD COLUMN IF NOT EXISTS error_values jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS ix_edi_files_list ON edi_files (tenant_id, (COALESCE(received_at, sent_at, created_at)) DESC);
CREATE INDEX IF NOT EXISTS ix_edi_files_sha ON edi_files (tenant_id, sha256);
CREATE INDEX IF NOT EXISTS ix_edi_messages_booking ON edi_messages (booking_id);
CREATE INDEX IF NOT EXISTS ix_integration_messages_list ON integration_messages (tenant_id, created_at DESC);

-- Próximo número de controle de saída (UNB 0020), sem buraco nem repetição.
CREATE OR REPLACE FUNCTION edi_next_out_ref(p_partner uuid) RETURNS integer
LANGUAGE sql AS $$
    UPDATE edi_partners SET out_seq = out_seq + 1 WHERE id = p_partner RETURNING out_seq;
$$;

-- Clientes que têm parceiro EDI ativo com pasta de entrada ou saída num conector ativo e não pausado.
-- Usada pela leitura automática, que roda fora de uma sessão (enxerga todos os clientes, mas só devolve o id).
CREATE OR REPLACE FUNCTION edi_poll_targets() RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT DISTINCT p.tenant_id
      FROM edi_partners p
      JOIN integration_connectors c ON c.id = p.connector_id
     WHERE p.active AND c.active AND NOT c.paused
       AND (p.inbound_path IS NOT NULL OR p.outbound_path IS NOT NULL);
$$;
REVOKE ALL ON FUNCTION edi_poll_targets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION edi_poll_targets() TO app_runtime;
GRANT EXECUTE ON FUNCTION edi_next_out_ref(uuid) TO app_runtime;

-- sequências usadas pelas novas tabelas de log (bigserial) também para o papel da aplicação
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;

COMMIT;
