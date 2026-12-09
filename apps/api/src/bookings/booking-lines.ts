import type { PoolClient } from 'pg';

/** Tabelas que apontam para uma linha de booking (contêiner no pátio, item de agendamento, veículo, carga de vagão). */
const REFS = ['yard_inventory', 'appointment_items', 'cargo_vehicles', 'wagon_loads'] as const;

/**
 * Trocar as linhas de um booking (tela de bookings ou COPARN) sem perder quem já está ligado a elas.
 * Antes, apagar as linhas falhava (chave estrangeira) assim que um contêiner, agendamento ou vagão
 * apontava para uma delas. Agora: solta os vínculos, troca as linhas e religa cada um à linha nova
 * do mesmo tipo ISO (ou à primeira linha, se o tipo saiu do booking).
 */
export async function replaceBookingLines(db: PoolClient, bookingId: string, insertNew: () => Promise<void>) {
  const saved: { table: string; ids: string[]; isos: (string | null)[] }[] = [];
  for (const table of REFS) {
    const r = await db.query(
      `UPDATE ${table} t SET booking_line_id = NULL FROM booking_lines bl
        WHERE t.booking_line_id = bl.id AND bl.booking_id = $1 RETURNING t.id, bl.iso_type`,
      [bookingId],
    );
    if (r.rowCount) saved.push({ table, ids: r.rows.map((x) => x.id), isos: r.rows.map((x) => x.iso_type) });
  }
  await db.query(`DELETE FROM booking_lines WHERE booking_id = $1`, [bookingId]);
  await insertNew();
  for (const s of saved) {
    await db.query(
      `UPDATE ${s.table} t SET booking_line_id = (
          SELECT nl.id FROM booking_lines nl WHERE nl.booking_id = $1 ORDER BY (nl.iso_type IS NOT DISTINCT FROM x.iso) DESC, nl.id LIMIT 1)
         FROM unnest($2::uuid[], $3::text[]) x(id, iso) WHERE t.id = x.id`,
      [bookingId, s.ids, s.isos],
    );
  }
}
