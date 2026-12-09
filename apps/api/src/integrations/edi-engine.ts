import { replaceBookingLines } from '../bookings/booking-lines';
import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { containerGroup } from '@docka/shared';
import { AppError } from '../common/errors';
import type { FileStorage } from '../common/storage';
import type { I18nService } from '../common/i18n.service';
import { aperakMessage, codecoMessage, el, interchange, parseInterchange, readCoparn, type CodecoItem, type EdiMessage, type EdiProblem } from './edifact';
import type { EdiExchange } from './exchange';

const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
export const fileNotFound = () => new AppError('integrations.errors.fileNotFound', HttpStatus.NOT_FOUND);

type Partner = {
  id: string;
  name: string;
  company_id: string | null;
  connector_id: string;
  facility_id: string | null;
  unb_sender_id: string;
  unb_receiver_id: string;
  inbound_path: string | null;
  outbound_path: string | null;
  last_codeco_at: string | null;
  outbound_types: string[];
  locode: string | null;
  facility_code: string | null;
  timezone: string;
};

type MsgOutcome = { action: string; result: 'ok' | 'error' | 'skipped'; summary: string | null; bookingId: string | null; visitId: string | null; parsed: unknown; problems: EdiProblem[] };

/**
 * Leitura, processamento e geração de arquivos EDI de um cliente (sempre dentro da transação do TenantDb).
 */
export class EdiEngine {
  constructor(
    private readonly db: PoolClient,
    private readonly tenantId: string,
    private readonly userId: string | null,
    private readonly storage: FileStorage,
    private readonly exchange: EdiExchange,
    private readonly i18n: I18nService,
  ) {}

  async partner(id: string): Promise<Partner> {
    const r = await this.db.query(
      `SELECT p.id, p.name, p.company_id, p.connector_id, c.facility_id, p.unb_sender_id, p.unb_receiver_id, p.inbound_path, p.outbound_path,
              p.last_codeco_at::text AS last_codeco_at, p.outbound_types, c.config->>'locode' AS locode, f.code AS facility_code, COALESCE(f.timezone, 'America/Sao_Paulo') AS timezone
         FROM edi_partners p JOIN integration_connectors c ON c.id = p.connector_id LEFT JOIN facilities f ON f.id = c.facility_id
        WHERE p.id = $1`,
      [id],
    );
    if (!r.rowCount) throw new AppError('integrations.errors.partnerNotFound', HttpStatus.NOT_FOUND);
    return r.rows[0];
  }

  /* ---------------------------------------------------------------- */
  /* Entrada                                                           */
  /* ---------------------------------------------------------------- */

  /** Recebe um arquivo do parceiro: guarda o original, registra e processa. Mesmo conteúdo já recebido → duplicado. */
  async ingest(partnerId: string, fileName: string, buffer: Buffer, channelPath: string | null): Promise<{ fileId: string; duplicate: boolean }> {
    const p = await this.partner(partnerId);
    const stored = await this.storage.saveRaw(this.tenantId, 'edi', 'edi', buffer);
    const dup = await this.db.query(`SELECT id FROM edi_files WHERE sha256 = $1 AND direction = 'in' AND partner_id = $2 ORDER BY created_at LIMIT 1`, [stored.sha256, p.id]);
    if (dup.rowCount) return { fileId: dup.rows[0].id, duplicate: true };
    const text = buffer.toString('latin1');
    const type = /UNH\+[^+']*\+([A-Z]{6})/.exec(text)?.[1] ?? 'OTHER';
    const known = ['COPARN', 'CODECO', 'COARRI', 'COPRAR', 'BAPLIE', 'MOVINS', 'IFTMIN', 'IFTSTA', 'CONTRL', 'APERAK', 'VERMAS'];
    const r = await this.db.query(
      `INSERT INTO edi_files (tenant_id, connector_id, partner_id, direction, message_type, file_name, storage_url, status, size_bytes, sha256, channel_path, received_at)
       VALUES (${TENANT}, $1, $2, 'in', $3, $4, $5, 'received', $6, $7, $8, now()) RETURNING id`,
      [p.connector_id, p.id, known.includes(type) ? type : 'OTHER', fileName.replace(/[\r\n/\\]/g, '_').slice(0, 200), `storage:${stored.key}`, stored.sizeBytes, stored.sha256, channelPath],
    );
    const fileId = r.rows[0].id;
    await this.process(fileId, 'auto');
    await this.db.query(`UPDATE integration_connectors SET last_success_at = now() WHERE id = $1`, [p.connector_id]);
    return { fileId, duplicate: false };
  }

  async raw(fileId: string): Promise<{ name: string; buffer: Buffer }> {
    const f = (await this.db.query(`SELECT file_name, storage_url FROM edi_files WHERE id = $1`, [fileId])).rows[0];
    if (!f?.storage_url?.startsWith('storage:')) throw fileNotFound();
    return { name: f.file_name, buffer: await this.storage.readRaw(this.tenantId, f.storage_url.slice(8)) };
  }

  /** (Re)processa um arquivo de entrada a partir do original guardado. */
  async process(fileId: string, trigger: 'auto' | 'manual_reprocess' | 'mapping_change'): Promise<void> {
    const f = (await this.db.query(`SELECT * FROM edi_files WHERE id = $1 FOR UPDATE`, [fileId])).rows[0];
    if (!f) throw fileNotFound();
    if (f.direction !== 'in') throw new AppError('integrations.errors.notInbound', HttpStatus.CONFLICT);
    const p = await this.partner(f.partner_id);
    const { buffer } = await this.raw(fileId);
    const ix = parseInterchange(buffer.toString('latin1'));

    // limpa o resultado anterior (erros já resolvidos ficam como histórico)
    await this.db.query(`UPDATE bookings SET last_edi_message_id = NULL WHERE last_edi_message_id IN (SELECT id FROM edi_messages WHERE edi_file_id = $1)`, [fileId]);
    await this.db.query(`DELETE FROM edi_errors WHERE edi_file_id = $1 AND status = 'open'`, [fileId]);
    await this.db.query(`UPDATE edi_errors SET edi_message_id = NULL WHERE edi_file_id = $1`, [fileId]);
    await this.db.query(`UPDATE integration_messages SET edi_message_id = NULL WHERE edi_message_id IN (SELECT id FROM edi_messages WHERE edi_file_id = $1)`, [fileId]);
    await this.db.query(`DELETE FROM edi_messages WHERE edi_file_id = $1`, [fileId]);
    const run = (
      await this.db.query(
        `INSERT INTO edi_processing_runs (tenant_id, edi_file_id, run_no, trigger, parser_version, triggered_by)
         VALUES (${TENANT}, $1, (SELECT COALESCE(max(run_no), 0) + 1 FROM edi_processing_runs WHERE edi_file_id = $1), $2, 'docka-edifact-1', $3) RETURNING id`,
        [fileId, trigger, this.userId],
      )
    ).rows[0].id;

    const fileError = async (x: EdiProblem) =>
      this.db.query(
        `INSERT INTO edi_errors (tenant_id, edi_file_id, line_no, segment_tag, raw_segment, error_code, message, severity, error_values)
         VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, 'fatal', $7)`,
        [fileId, x.line, x.segment?.slice(0, 3) ?? null, x.segment ?? null, x.code, this.i18n.t('pt-BR', x.code, x.values), JSON.stringify(x.values ?? {})],
      );

    let fatal = ix.fatal;
    if (!fatal && ix.sender && ix.sender.toUpperCase() !== p.unb_sender_id.toUpperCase()) {
      fatal = { code: 'edi.errors.wrongSender', line: 1, segment: ix.segments[0]?.raw, values: { sender: ix.sender, expected: p.unb_sender_id } };
    }
    const counts = { total: ix.messages.length, created: 0, updated: 0, cancelled: 0, error: 0 };
    if (fatal) {
      await fileError(fatal);
    } else {
      for (const w of ix.warnings) {
        await this.db.query(
          `INSERT INTO edi_errors (tenant_id, edi_file_id, line_no, error_code, message, severity, error_values) VALUES (${TENANT}, $1, $2, $3, $4, 'warning', $5)`,
          [fileId, w.line, w.code, this.i18n.t('pt-BR', w.code, w.values), JSON.stringify(w.values ?? {})],
        );
      }
      for (const [i, m] of ix.messages.entries()) {
        const o = m.type === 'COPARN' ? await this.coparn(m, p) : ({ action: 'none', result: 'skipped', summary: null, bookingId: null, visitId: null, parsed: null, problems: [{ code: 'edi.errors.unsupportedType', line: m.start, values: { type: m.type || '?' } }] } as MsgOutcome);
        const bk = m.type === 'COPARN' ? readCoparnKey(m) : null;
        const msgId = (
          await this.db.query(
            `INSERT INTO edi_messages (tenant_id, edi_file_id, seq, message_ref, message_type, function_code, business_key, action, result, line_start, line_end, summary, parsed, booking_id, vessel_visit_id, processed_at)
             VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now()) RETURNING id`,
            [fileId, i + 1, m.ref || null, ['COPARN', 'CODECO', 'APERAK'].includes(m.type) ? m.type : 'OTHER', el(m.segs.find((x) => x.tag === 'BGM'), 2) || null, bk, o.action, o.result, m.start, m.end, o.summary, o.parsed ? JSON.stringify(o.parsed) : null, o.bookingId, o.visitId],
          )
        ).rows[0].id;
        if (o.bookingId && o.result === 'ok') await this.db.query(`UPDATE bookings SET last_edi_message_id = $2, last_edi_at = now() WHERE id = $1`, [o.bookingId, msgId]);
        for (const x of o.problems) {
          await this.db.query(
            `INSERT INTO edi_errors (tenant_id, edi_file_id, edi_message_id, line_no, segment_tag, raw_segment, error_code, message, severity, error_values)
             VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [fileId, msgId, x.line, x.segment?.slice(0, 3) ?? null, x.segment ?? null, x.code, this.i18n.t('pt-BR', x.code, x.values), o.result === 'skipped' ? 'warning' : 'error', JSON.stringify(x.values ?? {})],
          );
        }
        if (o.result === 'error') counts.error++;
        else if (o.result === 'ok' && o.action === 'create') counts.created++;
        else if (o.result === 'ok' && o.action === 'update') counts.updated++;
        else if (o.result === 'ok' && o.action === 'cancel') counts.cancelled++;
      }
    }
    const ok = counts.total - counts.error;
    const status = fatal ? 'rejected' : counts.error === 0 ? 'processed' : ok > 0 ? 'partial' : 'error';
    await this.db.query(
      `UPDATE edi_files SET status = $2, interchange_ref = $3, unb_sender_id = $4, unb_receiver_id = $5, segment_count = $6,
              messages_total = $7, messages_created = $8, messages_updated = $9, messages_cancelled = $10, messages_error = $11,
              processed_at = now(), reprocess_count = reprocess_count + $12
        WHERE id = $1`,
      [fileId, status, ix.controlRef, ix.sender, ix.receiver, ix.segments.length, counts.total, counts.created, counts.updated, counts.cancelled, fatal ? 0 : counts.error, trigger === 'auto' ? 0 : 1],
    );
    await this.db.query(`UPDATE edi_processing_runs SET finished_at = now(), outcome = $2, messages_ok = $3, messages_error = $4 WHERE id = $1`, [
      run,
      status === 'processed' ? 'processed' : status === 'partial' ? 'partial' : status === 'rejected' ? 'rejected' : 'error',
      fatal ? 0 : ok,
      fatal ? 0 : counts.error,
    ]);
  }

  /** De-para do parceiro (ou geral) para porto e tipo ISO. */
  private async mapped(partnerId: string, list: 'locode' | 'iso_type', code: string): Promise<string> {
    const r = await this.db.query(
      `SELECT internal_value FROM edi_code_mappings WHERE active AND code_list = $2 AND external_code = $3 AND (partner_id = $1 OR partner_id IS NULL)
        ORDER BY partner_id NULLS LAST LIMIT 1`,
      [partnerId, list, code],
    );
    return r.rows[0]?.internal_value ?? code;
  }

  /** COPARN: cria, altera ou cancela o booking do armador do parceiro. Com qualquer erro, nada é aplicado. */
  private async coparn(m: EdiMessage, p: Partner): Promise<MsgOutcome> {
    const c = readCoparn(m);
    const problems: EdiProblem[] = [];
    const out: MsgOutcome = { action: c.action, result: 'error', summary: null, bookingId: null, visitId: null, parsed: c, problems };
    if (!p.company_id) {
      problems.push({ code: 'edi.errors.partnerNoLine', line: m.start });
      return out;
    }
    if (!c.bookingNumber || !/^[A-Z0-9][A-Z0-9-]{2,29}$/.test(c.bookingNumber)) {
      problems.push({ code: 'edi.errors.noBooking', line: c.bookingLine ?? m.start, values: { booking: c.bookingNumber ?? '' } });
      return out;
    }
    const existing = (
      await this.db.query(`SELECT id, status, vessel_visit_id FROM bookings WHERE shipping_line_id = $1 AND booking_number = $2`, [p.company_id, c.bookingNumber])
    ).rows[0] as { id: string; status: string; vessel_visit_id: string | null } | undefined;

    if (c.action === 'cancel') {
      if (!existing) {
        problems.push({ code: 'edi.errors.bookingNotFound', line: c.bookingLine, values: { booking: c.bookingNumber } });
        return out;
      }
      await this.db.query(`UPDATE bookings SET status = 'cancelled' WHERE id = $1`, [existing.id]);
      const linked = (
        await this.db.query(
          `SELECT count(*)::int AS n FROM appointment_items i JOIN appointments a ON a.id = i.appointment_id
            WHERE i.booking_number = $1 AND a.status IN ('requested', 'pending_release', 'confirmed', 'en_route', 'arrived')`,
          [c.bookingNumber],
        )
      ).rows[0].n;
      return { ...out, result: 'ok', bookingId: existing.id, visitId: existing.vessel_visit_id, summary: linked ? `${c.bookingNumber} · ${linked} agend.` : c.bookingNumber };
    }

    // navio: IMO + viagem (de saída ou de chegada), na instalação do conector
    let visitId: string | null = null;
    if (!c.imo || !c.voyage) {
      problems.push({ code: 'edi.errors.noVessel', line: c.tdtLine ?? m.start });
    } else {
      const v = await this.db.query(
        `SELECT v.id FROM vessel_visits v JOIN vessels s ON s.id = v.vessel_id
          WHERE s.imo_number = $1 AND (upper(v.voyage_out) = upper($2) OR upper(v.voyage_in) = upper($2)) AND ($3::uuid IS NULL OR v.facility_id = $3)
            AND v.phase NOT IN ('canceled', 'archived')
          ORDER BY (upper(v.voyage_out) = upper($2)) DESC, v.eta DESC NULLS LAST LIMIT 1`,
        [c.imo, c.voyage, p.facility_id],
      );
      visitId = v.rows[0]?.id ?? null;
      if (!visitId) problems.push({ code: 'edi.errors.vesselNotFound', line: c.tdtLine, values: { imo: c.imo, voyage: c.voyage, vessel: c.vesselName ?? '' } });
    }
    if (!c.lines.length) problems.push({ code: 'edi.errors.noEquipment', line: m.start });
    const lines: { pod: string; iso: string; qty: number; dangerous: boolean; imoClass: string | null; commodity: string | null }[] = [];
    for (const l of c.lines) {
      const iso = await this.mapped(p.id, 'iso_type', l.iso);
      if (!/^[0-9A-Z]{4}$/.test(iso)) problems.push({ code: 'edi.errors.badIso', line: l.isoLine, segment: segAt(m, l.isoLine), values: { code: l.iso || '—' } });
      if (!l.pod) problems.push({ code: 'edi.errors.noPod', line: l.isoLine });
      let pod = '';
      if (l.pod) {
        pod = await this.mapped(p.id, 'locode', l.pod);
        const known = (await this.db.query(`SELECT 1 FROM ports WHERE unlocode = $1`, [pod])).rowCount;
        if (!known) problems.push({ code: 'edi.errors.unknownLocode', line: l.podLine, segment: segAt(m, l.podLine), values: { code: l.pod } });
      }
      if (!(l.qty >= 1 && l.qty <= 999)) problems.push({ code: 'edi.errors.badQuantity', line: l.isoLine, values: { qty: String(l.qty) } });
      lines.push({ pod, iso, qty: l.qty, dangerous: l.dangerous, imoClass: l.imoClass, commodity: l.commodity });
    }
    out.summary = lines.map((l) => `${l.qty}×${l.iso}${l.pod ? ` ${l.pod}` : ''}`).join(' · ') || null;
    if (problems.length) return out;

    let id = existing?.id;
    if (existing) {
      await this.db.query(
        `UPDATE bookings SET vessel_visit_id = $2, shipper_name = CASE WHEN shipper_company_id IS NULL THEN COALESCE($3, shipper_name) ELSE shipper_name END,
                status = CASE WHEN status = 'cancelled' THEN 'active' ELSE status END
          WHERE id = $1`,
        [existing.id, visitId, c.shipperName],
      );
    } else {
      id = (
        await this.db.query(
          `INSERT INTO bookings (tenant_id, vessel_visit_id, shipping_line_id, booking_number, shipper_name, status, source)
           VALUES (${TENANT}, $1, $2, $3, $4, 'active', 'edi') RETURNING id`,
          [visitId, p.company_id, c.bookingNumber, c.shipperName],
        )
      ).rows[0].id;
    }
    // linhas novas no lugar das antigas, sem soltar contêineres e agendamentos já ligados
    await replaceBookingLines(this.db, id!, async () => {
      for (const l of lines) {
        await this.db.query(
          `INSERT INTO booking_lines (tenant_id, booking_id, pod_unlocode, iso_type, cargo_kind, quantity, is_reefer, is_dangerous, imo_class, commodity)
           VALUES (${TENANT}, $1, $2, $3, 'container', $4, $5, $6, $7, $8)`,
          [id, l.pod, l.iso, l.qty, containerGroup(l.iso).endsWith('RF'), l.dangerous, l.dangerous ? l.imoClass : null, l.commodity],
        );
      }
    });
    const moved = existing && existing.vessel_visit_id !== visitId;
    return { ...out, action: existing ? 'update' : 'create', result: 'ok', bookingId: id!, visitId, summary: (out.summary ?? '') + (moved ? ' · rolagem' : '') };
  }

  /* ---------------------------------------------------------------- */
  /* Correção: de-para e reprocessamento                               */
  /* ---------------------------------------------------------------- */

  async addMapping(errorId: string, internalValue: string): Promise<string> {
    const e = (
      await this.db.query(
        `SELECT e.id, e.edi_file_id, e.error_code, e.error_values, f.partner_id FROM edi_errors e JOIN edi_files f ON f.id = e.edi_file_id WHERE e.id = $1 AND e.status = 'open'`,
        [errorId],
      )
    ).rows[0];
    if (!e) throw new AppError('integrations.errors.errorNotFound', HttpStatus.NOT_FOUND);
    const list = e.error_code === 'edi.errors.unknownLocode' ? 'locode' : e.error_code === 'edi.errors.badIso' ? 'iso_type' : null;
    if (!list) throw new AppError('integrations.errors.notMappable', HttpStatus.CONFLICT);
    const external = String(e.error_values?.code ?? '');
    if (list === 'locode') {
      if (!(await this.db.query(`SELECT 1 FROM ports WHERE unlocode = $1`, [internalValue])).rowCount) {
        throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { internalValue: 'integrations.errors.unknownPort' });
      }
    } else if (!/^[0-9A-Z]{4}$/.test(internalValue)) {
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { internalValue: 'appointments.errors.isoType' });
    }
    const m = await this.db.query(
      `INSERT INTO edi_code_mappings (tenant_id, partner_id, code_list, external_code, internal_value, created_by, notes)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, 'corrigido na tela de integrações')
       ON CONFLICT (tenant_id, partner_id, code_list, external_code) DO UPDATE SET internal_value = EXCLUDED.internal_value, active = true
       RETURNING id`,
      [e.partner_id, list, external, internalValue, this.userId],
    );
    await this.db.query(
      `UPDATE edi_errors SET status = 'resolved', resolution = 'mapping_added', mapping_id = $3, resolved_by = $4, resolved_at = now()
        WHERE edi_file_id = $1 AND error_code = $2 AND error_values->>'code' = $5 AND status = 'open'`,
      [e.edi_file_id, e.error_code, m.rows[0].id, this.userId, external],
    );
    await this.process(e.edi_file_id, 'mapping_change');
    return e.edi_file_id;
  }

  /* ---------------------------------------------------------------- */
  /* Saída: APERAK e CODECO                                            */
  /* ---------------------------------------------------------------- */

  private async outFile(p: Partner, type: 'CODECO' | 'APERAK', content: string, total: number): Promise<{ fileId: string; name: string }> {
    const ref = String((await this.db.query(`SELECT edi_next_out_ref($1) AS n`, [p.id])).rows[0].n).padStart(6, '0');
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 12);
    const name = `${type}_${(p.facility_code ?? 'DOCKA').replace(/[^A-Z0-9]/gi, '')}_${p.unb_sender_id.replace(/[^A-Z0-9]/gi, '')}_${stamp}_${ref}.edi`;
    const body = content.replace(/__REF__/g, ref);
    const stored = await this.storage.saveRaw(this.tenantId, 'edi', 'edi', Buffer.from(body, 'latin1'));
    let channel: string | null = null;
    if (p.outbound_path) {
      await this.exchange.write(this.tenantId, p.outbound_path, name, body);
      channel = p.outbound_path;
    }
    const r = await this.db.query(
      `INSERT INTO edi_files (tenant_id, connector_id, partner_id, direction, message_type, file_name, storage_url, status, size_bytes, sha256, channel_path,
                              interchange_ref, unb_sender_id, unb_receiver_id, segment_count, messages_total, sent_at, processed_at)
       VALUES (${TENANT}, $1, $2, 'out', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $9::text IS NULL THEN NULL ELSE now() END, now()) RETURNING id`,
      [p.connector_id, p.id, type, name, `storage:${stored.key}`, channel ? 'sent' : 'queued_out', stored.sizeBytes, stored.sha256, channel, ref, p.unb_receiver_id, p.unb_sender_id, body.split("'").length - 1, total],
    );
    return { fileId: r.rows[0].id, name };
  }

  /** APERAK ao parceiro com as mensagens recusadas de um arquivo recebido. */
  async aperak(fileId: string): Promise<string> {
    const f = (await this.db.query(`SELECT * FROM edi_files WHERE id = $1`, [fileId])).rows[0];
    if (!f) throw fileNotFound();
    if (f.direction !== 'in') throw new AppError('integrations.errors.notInbound', HttpStatus.CONFLICT);
    const p = await this.partner(f.partner_id);
    const errs = (
      await this.db.query(
        `SELECT e.error_code, e.error_values, m.message_ref, m.business_key, m.seq FROM edi_errors e LEFT JOIN edi_messages m ON m.id = e.edi_message_id
          WHERE e.edi_file_id = $1 AND e.status = 'open' AND e.severity <> 'warning' ORDER BY m.seq NULLS FIRST, e.line_no`,
        [fileId],
      )
    ).rows;
    if (!errs.length) throw new AppError('integrations.errors.nothingToReport', HttpStatus.CONFLICT);
    const groups = new Map<string, { ref: string; key: string | null; errors: { code: string; text: string }[] }>();
    for (const e of errs) {
      const k = e.message_ref ?? f.interchange_ref ?? '0';
      const g = groups.get(k) ?? { ref: k, key: e.business_key as string | null, errors: [] as { code: string; text: string }[] };
      g.errors.push({ code: String(e.error_code).replace(/^edi\.errors\./, ''), text: this.i18n.t('en', e.error_code, e.error_values) });
      groups.set(k, g);
    }
    const msgs = [...groups.values()].map((g, i) => aperakMessage(i + 1, g.ref, f.file_name, g.key, g.errors));
    const content = interchange(p.unb_receiver_id, p.unb_sender_id, '__REF__', new Date(), p.timezone, msgs);
    const out = await this.outFile(p, 'APERAK', content, msgs.length);
    await this.db.query(
      `INSERT INTO edi_acknowledgements (tenant_id, edi_file_id, ack_file_id, ack_type, direction, result, details)
       VALUES (${TENANT}, $1, $2, 'APERAK', 'out', $3, $4)`,
      [fileId, out.fileId, f.status === 'partial' ? 'partially_accepted' : 'rejected', JSON.stringify({ messages: msgs.length })],
    );
    return out.fileId;
  }

  /** CODECO: passagens no gate (entrada e saída) dos contêineres do armador desde o último envio. */
  async codeco(partnerId: string): Promise<{ fileId: string | null; messages: number }> {
    const p = await this.partner(partnerId);
    if (!p.company_id) throw new AppError('integrations.errors.partnerNoLine', HttpStatus.CONFLICT);
    const rows = (
      await this.db.query(
        `SELECT g.stage, g.processed_at, g.processed_at::text AS at_raw, COALESCE(g.container_number, i.container_number) AS container, COALESCE(i.iso_type, y.iso_type) AS iso,
                i.item_kind, o.code AS op, i.booking_number, COALESCE(g.seal_read, i.seal_expected) AS seal, COALESCE(g.vgm_kg, i.vgm_kg) AS vgm,
                e.eir_number, tv.vehicle_plate, vv.voyage_out, vv.voyage_in, s.imo_number, s.name AS vessel
           FROM gate_transactions g
           JOIN appointment_items i ON i.id = g.appointment_item_id
           JOIN operation_types o ON o.id = i.operation_type_id
           JOIN truck_visits tv ON tv.id = g.truck_visit_id
           LEFT JOIN eir_documents e ON e.gate_transaction_id = g.id
           LEFT JOIN bookings b ON b.booking_number = i.booking_number AND b.shipping_line_id = $1
           LEFT JOIN vessel_visits vv ON vv.id = COALESCE(b.vessel_visit_id, i.vessel_visit_id)
           LEFT JOIN vessels s ON s.id = vv.vessel_id
           LEFT JOIN LATERAL (SELECT iso_type FROM yard_inventory y WHERE y.container_number = i.container_number ORDER BY arrived_at DESC LIMIT 1) y ON true
          WHERE g.stage IN ('gate_in', 'gate_out') AND g.result <> 'rejected'
            AND COALESCE(g.container_number, i.container_number) IS NOT NULL
            AND COALESCE(i.shipping_line_id, b.shipping_line_id) = $1
            AND tv.facility_id = COALESCE($2, tv.facility_id)
            AND g.processed_at > COALESCE($3, now() - interval '24 hours') AND g.processed_at <= now()
          ORDER BY g.processed_at`,
        [p.company_id, p.facility_id, p.last_codeco_at],
      )
    ).rows;
    if (!rows.length) return { fileId: null, messages: 0 };
    const items: CodecoItem[] = rows.map((r) => ({
      stage: r.stage,
      container: r.container,
      iso: r.iso,
      full: r.item_kind === 'container',
      export: /^EXP|EMPTY_PICKUP/.test(r.op),
      booking: r.booking_number,
      seal: r.seal,
      vgmKg: r.vgm ? Number(r.vgm) : null,
      at: new Date(r.processed_at),
      eir: r.eir_number,
      voyage: /^EXP|EMPTY_PICKUP/.test(r.op) ? r.voyage_out : r.voyage_in,
      imo: r.imo_number,
      vesselName: r.vessel,
      plate: r.vehicle_plate,
    }));
    const msgs = items.map((x, i) => codecoMessage(i + 1, x, p.unb_sender_id, p.locode, p.facility_code ?? p.unb_receiver_id, p.timezone));
    const content = interchange(p.unb_receiver_id, p.unb_sender_id, '__REF__', new Date(), p.timezone, msgs);
    const out = await this.outFile(p, 'CODECO', content, msgs.length);
    let line = 2;
    for (const [i, x] of items.entries()) {
      await this.db.query(
        `INSERT INTO edi_messages (tenant_id, edi_file_id, seq, message_ref, message_type, function_code, business_key, action, result, line_start, line_end, summary, processed_at)
         VALUES (${TENANT}, $1, $2, $3, 'CODECO', '9', $4, $5, 'ok', $6, $7, $8, now())`,
        [out.fileId, i + 1, String(i + 1), x.container, x.stage, line, line + msgs[i].length - 1, [x.iso, x.booking, x.eir].filter(Boolean).join(' · ')],
      );
      line += msgs[i].length;
    }
    await this.db.query(`UPDATE edi_partners SET last_codeco_at = $2 WHERE id = $1`, [p.id, rows[rows.length - 1].at_raw]);
    await this.db.query(`UPDATE edi_files SET messages_created = 0 WHERE id = $1`, [out.fileId]);
    return { fileId: out.fileId, messages: items.length };
  }
}

const segAt = (m: EdiMessage, line: number | null) => (line ? (m.segs.find((s) => s.line === line)?.raw ?? null) : null);
const readCoparnKey = (m: EdiMessage) => {
  const rff = m.segs.find((x) => x.tag === 'RFF' && el(x, 0, 0) === 'BN');
  return (el(rff, 0, 1) || el(m.segs.find((x) => x.tag === 'BGM'), 1) || '').toUpperCase() || null;
};
