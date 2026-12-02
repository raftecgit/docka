import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  EDI_FILE_TABS,
  FILE_PROTOCOLS,
  MESSAGE_TABS,
  type ConnectorCard,
  type ConnectorInput,
  type ConnectorState,
  type EdiFileDetail,
  type EdiFilePage,
  type EdiFileRow,
  type EdiFileTab,
  type IntegrationMessageDetail,
  type IntegrationMessagePage,
  type IntegrationMessageRow,
  type IntegrationOverview,
  type MessageTab,
  type QueueRow,
} from '@docka/shared';
import { AppError } from '../common/errors';
import type { EdiExchange } from './exchange';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const TENANT = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;
export const connectorNotFound = () => new AppError('integrations.errors.connectorNotFound', HttpStatus.NOT_FOUND);
export const messageNotFound = () => new AppError('integrations.errors.messageNotFound', HttpStatus.NOT_FOUND);

const FILE_TAB_SQL: Record<EdiFileTab, string> = {
  all: 'true',
  COPARN: `f.message_type = 'COPARN'`,
  CODECO: `f.message_type = 'CODECO'`,
  APERAK: `f.message_type = 'APERAK'`,
  problem: `f.status IN ('partial', 'error', 'rejected')`,
};
const MSG_TAB_SQL: Record<MessageTab, string> = {
  all: 'true',
  problem: `m.status IN ('failed', 'dead_letter')`,
  dead_letter: `m.status = 'dead_letter'`,
  pending: `m.status IN ('pending', 'paused')`,
};

export class IntegrationsRepository {
  constructor(
    private readonly db: PoolClient,
    private readonly tenantId: string,
    private readonly exchange: EdiExchange,
  ) {}

  /* ---------------------------------------------------------------- */
  /* Visão geral                                                       */
  /* ---------------------------------------------------------------- */

  async overview(facilityId: string | null, pollSeconds: number): Promise<IntegrationOverview> {
    const [k, connectors, queues] = await Promise.all([
      this.db.query(
        `SELECT
           (SELECT count(*) FROM integration_messages WHERE created_at >= date_trunc('day', now()))::int
             + (SELECT count(*) FROM edi_messages m JOIN edi_files f ON f.id = m.edi_file_id WHERE COALESCE(f.received_at, f.sent_at, f.created_at) >= date_trunc('day', now()))::int AS msgs,
           (SELECT count(*) FILTER (WHERE status = 'acked') FROM integration_messages WHERE created_at >= date_trunc('day', now()))::int AS acked,
           (SELECT count(*) FILTER (WHERE status IN ('acked', 'failed', 'dead_letter')) FROM integration_messages WHERE created_at >= date_trunc('day', now()))::int AS settled,
           (SELECT count(*) FROM integration_messages WHERE status = 'dead_letter')::int AS dlq,
           (SELECT count(*) FROM edi_files WHERE COALESCE(received_at, sent_at, created_at) >= date_trunc('day', now()))::int AS files,
           (SELECT count(*) FROM edi_files WHERE COALESCE(received_at, sent_at, created_at) >= date_trunc('day', now()) AND status IN ('partial', 'error', 'rejected'))::int AS bad_files,
           (SELECT count(*) FILTER (WHERE m.action = 'create') FROM edi_messages m JOIN edi_files f ON f.id = m.edi_file_id
             WHERE f.message_type = 'COPARN' AND m.result = 'ok' AND m.processed_at >= date_trunc('day', now()))::int AS created,
           (SELECT count(*) FILTER (WHERE m.action = 'update') FROM edi_messages m JOIN edi_files f ON f.id = m.edi_file_id
             WHERE f.message_type = 'COPARN' AND m.result = 'ok' AND m.processed_at >= date_trunc('day', now()))::int AS updated,
           (SELECT count(*) FILTER (WHERE m.action = 'cancel') FROM edi_messages m JOIN edi_files f ON f.id = m.edi_file_id
             WHERE f.message_type = 'COPARN' AND m.result = 'ok' AND m.processed_at >= date_trunc('day', now()))::int AS cancelled,
           (SELECT count(*) FROM edi_errors WHERE status = 'open' AND severity <> 'warning')::int AS open_errors`,
      ),
      this.connectors(facilityId),
      this.db.query(
        `SELECT DISTINCT ON (broker, queue_name) broker, queue_name, pending, consumers, dequeued_total, dlq_count, sampled_at
           FROM broker_queue_metrics WHERE sampled_at > now() - interval '1 hour' ORDER BY broker, queue_name, sampled_at DESC`,
      ),
    ]);
    const x = k.rows[0];
    return {
      generatedAt: new Date().toISOString(),
      kpis: {
        messagesToday: x.msgs,
        successPct: x.settled ? Math.round((x.acked / x.settled) * 1000) / 10 : null,
        dlq: x.dlq,
        filesToday: x.files,
        filesWithErrors: x.bad_files,
        bookingsCreated: x.created,
        bookingsUpdated: x.updated,
        bookingsCancelled: x.cancelled,
        openErrors: x.open_errors,
      },
      connectors,
      queues: queues.rows.map(
        (q): QueueRow => ({ broker: q.broker, queue: q.queue_name, pending: q.pending, consumers: q.consumers, today: q.dequeued_total === null ? null : Number(q.dequeued_total), dlq: q.dlq_count, sampledAt: iso(q.sampled_at)! }),
      ),
      exchangeDir: this.exchange.tenantDir(this.tenantId),
      pollSeconds,
    };
  }

  async connectors(facilityId: string | null, id?: string): Promise<ConnectorCard[]> {
    const r = await this.db.query(
      `SELECT c.*, t.messages_today, t.errors_today, t.last_success_at AS msg_last_ok,
              p.id AS partner_id, p.company_id, COALESCE(co.trade_name, co.legal_name) AS company_name, p.unb_sender_id, p.unb_receiver_id,
              p.inbound_path, p.outbound_path, p.outbound_types, p.last_codeco_at,
              (SELECT count(*) FROM edi_files f WHERE f.connector_id = c.id AND COALESCE(f.received_at, f.sent_at, f.created_at) >= date_trunc('day', now()))::int AS files_today,
              (SELECT count(*) FROM edi_files f WHERE f.connector_id = c.id AND COALESCE(f.received_at, f.sent_at, f.created_at) >= date_trunc('day', now())
                  AND f.status IN ('partial', 'error', 'rejected'))::int AS files_bad,
              (SELECT max(COALESCE(f.processed_at, f.sent_at)) FROM edi_files f WHERE f.connector_id = c.id AND f.status IN ('processed', 'sent', 'acknowledged', 'partial')) AS file_last_ok
         FROM integration_connectors c
         LEFT JOIN v_connector_today t ON t.connector_id = c.id
         LEFT JOIN edi_partners p ON p.connector_id = c.id
         LEFT JOIN companies co ON co.id = p.company_id
        WHERE ($1::uuid IS NULL OR c.facility_id IS NULL OR c.facility_id = $1) AND ($2::uuid IS NULL OR c.id = $2)
        ORDER BY c.system_type = 'EDI', COALESCE(c.name, c.vendor)`,
      [facilityId, id ?? null],
    );
    const out: ConnectorCard[] = [];
    for (const c of r.rows) {
      const today = Number(c.messages_today ?? 0) + c.files_today;
      const errorsToday = Number(c.errors_today ?? 0) + c.files_bad;
      const lastOk = [c.msg_last_ok, c.file_last_ok, c.last_success_at].filter(Boolean).map((d) => new Date(d).getTime());
      const lastOkAt = lastOk.length ? new Date(Math.max(...lastOk)).toISOString() : null;
      const stale = c.stale_after_min && (!lastOkAt || Date.now() - new Date(lastOkAt).getTime() > c.stale_after_min * 60000);
      const state: ConnectorState = !c.active
        ? 'inactive'
        : c.paused
          ? 'paused'
          : c.health === 'down'
            ? 'down'
            : errorsToday > 0
              ? 'errors'
              : stale
                ? 'stale'
                : lastOkAt || c.health === 'ok'
                  ? 'ok'
                  : 'unknown';
      let waiting: number | null = null;
      if (c.partner_id && c.inbound_path) {
        try {
          waiting = (await this.exchange.waiting(this.tenantId, c.inbound_path)).length;
        } catch {
          waiting = null;
        }
      }
      out.push({
        id: c.id,
        name: c.name ?? c.vendor ?? '—',
        facilityId: c.facility_id,
        systemType: c.system_type,
        protocol: c.protocol,
        vendor: c.vendor,
        baseUrl: c.base_url,
        credentialsRef: c.credentials_ref,
        staleAfterMin: c.stale_after_min,
        active: c.active,
        paused: c.paused,
        state,
        today,
        errorsToday,
        lastOkAt,
        lastTestAt: iso(c.last_test_at),
        lastTestOk: c.last_test_ok,
        edi: c.partner_id
          ? {
              partnerId: c.partner_id,
              companyId: c.company_id,
              companyName: c.company_name,
              unbSenderId: c.unb_sender_id,
              unbReceiverId: c.unb_receiver_id,
              inboundPath: c.inbound_path,
              outboundPath: c.outbound_path,
              locode: c.config?.locode ?? null,
              sendCodeco: (c.outbound_types ?? []).includes('CODECO'),
              waiting,
              lastCodecoAt: iso(c.last_codeco_at),
            }
          : null,
      });
    }
    return out;
  }

  async connector(id: string): Promise<ConnectorCard> {
    const [c] = await this.connectors(null, id);
    if (!c) throw connectorNotFound();
    return c;
  }

  private async checkCompany(companyId: string) {
    const ok = (await this.db.query(`SELECT 1 FROM companies WHERE id = $1 AND company_type = 'shipping_line'`, [companyId])).rowCount;
    if (!ok) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { 'edi.companyId': 'catalog.invalidRef' });
  }

  async saveConnector(id: string | null, c: ConnectorInput): Promise<string> {
    if (c.facilityId && !(await this.db.query(`SELECT 1 FROM facilities WHERE id = $1`, [c.facilityId])).rowCount) {
      throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { facilityId: 'catalog.invalidRef' });
    }
    const config = c.edi?.locode ? { locode: c.edi.locode } : {};
    let cid = id;
    if (id) {
      const old = (await this.db.query(`SELECT system_type FROM integration_connectors WHERE id = $1`, [id])).rows[0];
      if (!old) throw connectorNotFound();
      await this.db.query(
        `UPDATE integration_connectors SET facility_id = $2, name = $3, system_type = $4, protocol = $5, vendor = $6, base_url = $7, credentials_ref = $8,
                stale_after_min = $9, active = $10, config = config || $11::jsonb
          WHERE id = $1`,
        [id, c.facilityId, c.name, c.systemType, c.protocol, c.vendor ?? c.name, c.baseUrl, c.credentialsRef, c.staleAfterMin ?? null, c.active, JSON.stringify(config)],
      );
      await this.db.query(
        `INSERT INTO connector_events (tenant_id, connector_id, event_type, detail, user_id) VALUES (${TENANT}, $1, 'config_changed', NULL, NULLIF(current_setting('app.user_id', true), '')::uuid)`,
        [id],
      );
    } else {
      cid = (
        await this.db.query(
          `INSERT INTO integration_connectors (tenant_id, facility_id, name, system_type, protocol, vendor, base_url, credentials_ref, stale_after_min, active, config)
           VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [c.facilityId, c.name, c.systemType, c.protocol, c.vendor ?? c.name, c.baseUrl, c.credentialsRef, c.staleAfterMin ?? null, c.active, JSON.stringify(config)],
        )
      ).rows[0].id;
    }
    if (c.systemType === 'EDI' && c.edi) {
      await this.checkCompany(c.edi.companyId);
      const out = c.edi.sendCodeco ? ['CODECO', 'APERAK'] : ['APERAK'];
      try {
        await this.db.query('SAVEPOINT partner');
        await this.db.query(
          `INSERT INTO edi_partners (tenant_id, company_id, connector_id, name, unb_sender_id, unb_receiver_id, inbound_types, outbound_types, message_version, inbound_path, outbound_path, active)
           VALUES (${TENANT}, $1, $2, $3, $4, $5, '{COPARN}', $6, 'D:00B:UN:SMDG20', $7, $8, true)
           ON CONFLICT (tenant_id, unb_sender_id, unb_receiver_id) DO UPDATE
             SET company_id = EXCLUDED.company_id, name = EXCLUDED.name, outbound_types = EXCLUDED.outbound_types,
                 inbound_path = EXCLUDED.inbound_path, outbound_path = EXCLUDED.outbound_path, active = true
             WHERE edi_partners.connector_id = EXCLUDED.connector_id`,
          [c.edi.companyId, cid, c.name, c.edi.unbSenderId, c.edi.unbReceiverId, out, c.edi.inboundPath, c.edi.outboundPath],
        );
        const mine = (await this.db.query(`SELECT connector_id FROM edi_partners WHERE unb_sender_id = $1 AND unb_receiver_id = $2`, [c.edi.unbSenderId, c.edi.unbReceiverId])).rows[0];
        if (mine?.connector_id !== cid) throw Object.assign(new Error('dup'), { code: '23505' });
        // se mudou o par remetente/destinatário, o parceiro antigo do conector sai
        await this.db.query(`DELETE FROM edi_partners WHERE connector_id = $1 AND NOT (unb_sender_id = $2 AND unb_receiver_id = $3) AND NOT EXISTS (SELECT 1 FROM edi_files f WHERE f.partner_id = edi_partners.id)`, [
          cid,
          c.edi.unbSenderId,
          c.edi.unbReceiverId,
        ]);
        await this.db.query(`UPDATE edi_partners SET active = false WHERE connector_id = $1 AND NOT (unb_sender_id = $2 AND unb_receiver_id = $3)`, [cid, c.edi.unbSenderId, c.edi.unbReceiverId]);
      } catch (e) {
        await this.db.query('ROLLBACK TO SAVEPOINT partner');
        if ((e as { code?: string }).code === '23505') throw new AppError('integrations.errors.partnerDuplicate', HttpStatus.CONFLICT, { 'edi.unbSenderId': 'integrations.errors.partnerDuplicate' });
        throw e;
      }
      if (FILE_PROTOCOLS.includes(c.protocol)) {
        await this.exchange.ensure(this.tenantId, c.edi.inboundPath);
        await this.exchange.ensure(this.tenantId, c.edi.outboundPath);
      }
    }
    return cid!;
  }

  async setPaused(id: string, paused: boolean) {
    const r = await this.db.query(
      `UPDATE integration_connectors SET paused = $2, paused_at = CASE WHEN $2 THEN now() END, paused_by = CASE WHEN $2 THEN NULLIF(current_setting('app.user_id', true), '')::uuid END
        WHERE id = $1 RETURNING id`,
      [id, paused],
    );
    if (!r.rowCount) throw connectorNotFound();
    // pausado: o que ainda não saiu fica represado; retomado: volta para a fila
    await this.db.query(`UPDATE integration_messages SET status = $2 WHERE connector_id = $1 AND status = $3`, [id, paused ? 'paused' : 'pending', paused ? 'pending' : 'paused']);
    await this.db.query(
      `INSERT INTO connector_events (tenant_id, connector_id, event_type, user_id) VALUES (${TENANT}, $1, $2, NULLIF(current_setting('app.user_id', true), '')::uuid)`,
      [id, paused ? 'paused' : 'resumed'],
    );
  }

  async recordTest(id: string, ok: boolean | null, latency: number | null, detail: string) {
    if (ok !== null) {
      await this.db.query(`UPDATE integration_connectors SET last_test_at = now(), last_test_ok = $2, health = $3 WHERE id = $1`, [id, ok, ok ? 'ok' : 'down']);
    }
    await this.db.query(
      `INSERT INTO connector_events (tenant_id, connector_id, event_type, ok, latency_ms, detail, user_id)
       VALUES (${TENANT}, $1, 'test', $2, $3, $4, NULLIF(current_setting('app.user_id', true), '')::uuid)`,
      [id, ok, latency, detail.slice(0, 500)],
    );
  }

  /** Parceiros EDI ativos com pasta de entrada (para "buscar agora" e para a leitura automática). */
  async pollPartners(connectorId?: string): Promise<{ id: string; connector_id: string; inbound_path: string | null; outbound_path: string | null; send_codeco: boolean }[]> {
    return (
      await this.db.query(
        `SELECT p.id, p.connector_id, p.inbound_path, p.outbound_path, 'CODECO' = ANY (p.outbound_types) AS send_codeco
           FROM edi_partners p JOIN integration_connectors c ON c.id = p.connector_id
          WHERE p.active AND c.active AND NOT c.paused AND c.protocol IN ('sftp_edi', 'ftp_edi') AND ($1::uuid IS NULL OR c.id = $1)
          ORDER BY p.name`,
        [connectorId ?? null],
      )
    ).rows;
  }

  async logPoll(connectorId: string, manual: boolean, ms: number, found: number, fresh: number, error: string | null) {
    await this.db.query(
      `INSERT INTO channel_polls (tenant_id, connector_id, trigger, duration_ms, files_found, files_new, ok, error, triggered_by)
       VALUES (${TENANT}, $1, $2, $3, $4, $5, $6, $7, NULLIF(current_setting('app.user_id', true), '')::uuid)`,
      [connectorId, manual ? 'manual' : 'schedule', ms, found, fresh, !error, error],
    );
  }

  /* ---------------------------------------------------------------- */
  /* Arquivos EDI                                                      */
  /* ---------------------------------------------------------------- */

  private fileRow = (f: Record<string, any>): EdiFileRow => ({
    id: f.edi_file_id,
    fileName: f.file_name,
    messageType: f.message_type,
    direction: f.direction,
    partnerId: f.partner_id,
    partner: f.partner,
    channelPath: f.channel_path,
    at: iso(f.at)!,
    status: f.status,
    total: f.messages_total ?? 0,
    created: f.messages_created ?? 0,
    updated: f.messages_updated ?? 0,
    cancelled: f.messages_cancelled ?? 0,
    errors: f.messages_error ?? 0,
    openErrors: Number(f.open_errors ?? 0),
    reprocessCount: f.reprocess_count ?? 0,
    lastAck: f.last_ack,
  });

  async files(tab: EdiFileTab, q: string, connectorId: string | null): Promise<EdiFilePage> {
    const where = `($1 = '' OR f.file_name ILIKE '%' || $1 || '%' OR EXISTS (SELECT 1 FROM edi_messages m WHERE m.edi_file_id = f.id AND m.business_key ILIKE '%' || $1 || '%'))
                   AND ($2::uuid IS NULL OR f.connector_id = $2)`;
    const [rows, counts] = await Promise.all([
      this.db.query(
        `SELECT s.*, f.partner_id FROM v_edi_file_summary s JOIN edi_files f ON f.id = s.edi_file_id
          WHERE ${FILE_TAB_SQL[tab]} AND ${where} ORDER BY s.at DESC LIMIT 200`,
        [q, connectorId],
      ),
      this.db.query(`SELECT ${EDI_FILE_TABS.map((t) => `count(*) FILTER (WHERE ${FILE_TAB_SQL[t]})::int AS "${t}"`).join(', ')} FROM edi_files f WHERE ${where}`, [q, connectorId]),
    ]);
    return { rows: rows.rows.map(this.fileRow), counts: counts.rows[0] };
  }

  async file(id: string, lines: string[]): Promise<EdiFileDetail> {
    const r = await this.db.query(`SELECT s.*, f.partner_id, f.size_bytes, f.interchange_ref, f.unb_sender_id, f.unb_receiver_id FROM v_edi_file_summary s JOIN edi_files f ON f.id = s.edi_file_id WHERE s.edi_file_id = $1`, [id]);
    if (!r.rowCount) throw new AppError('integrations.errors.fileNotFound', HttpStatus.NOT_FOUND);
    const f = r.rows[0];
    const [msgs, errs, runs, acks] = await Promise.all([
      this.db.query(`SELECT * FROM edi_messages WHERE edi_file_id = $1 ORDER BY seq`, [id]),
      this.db.query(`SELECT * FROM edi_errors WHERE edi_file_id = $1 ORDER BY status = 'open' DESC, line_no NULLS FIRST, created_at`, [id]),
      this.db.query(`SELECT * FROM edi_processing_runs WHERE edi_file_id = $1 ORDER BY run_no DESC LIMIT 10`, [id]),
      this.db.query(`SELECT * FROM edi_acknowledgements WHERE edi_file_id = $1 OR ack_file_id = $1 ORDER BY at DESC`, [id]),
    ]);
    const row = this.fileRow(f);
    const open = errs.rows.filter((e) => e.status === 'open' && e.severity !== 'warning').length;
    return {
      ...row,
      sizeBytes: f.size_bytes,
      interchangeRef: f.interchange_ref,
      sender: f.unb_sender_id,
      receiver: f.unb_receiver_id,
      lines,
      messages: msgs.rows.map((m) => ({
        seq: m.seq,
        ref: m.message_ref,
        businessKey: m.business_key,
        action: m.action,
        result: m.result,
        summary: m.summary,
        lineStart: m.line_start,
        lineEnd: m.line_end,
        bookingId: m.booking_id,
      })),
      problems: errs.rows.map((e) => ({
        id: e.id,
        lineNo: e.line_no,
        segment: e.raw_segment,
        code: e.error_code,
        values: e.error_values ?? {},
        status: e.status,
        mapping:
          e.status === 'open' && (e.error_code === 'edi.errors.unknownLocode' || e.error_code === 'edi.errors.badIso')
            ? { codeList: e.error_code === 'edi.errors.unknownLocode' ? 'locode' : 'iso_type', externalCode: String(e.error_values?.code ?? '') }
            : null,
      })),
      runs: runs.rows.map((x) => ({ runNo: x.run_no, trigger: x.trigger, outcome: x.outcome, at: iso(x.started_at)!, ok: x.messages_ok, error: x.messages_error })),
      acks: acks.rows.map((a) => ({ type: a.ack_type, direction: a.direction, result: a.result, at: iso(a.at)!, fileId: a.edi_file_id === id ? a.ack_file_id : a.edi_file_id })),
      canReprocess: row.direction === 'in',
      canAperak: row.direction === 'in' && open > 0,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Mensagens com TOS, WMS, GOS…                                      */
  /* ---------------------------------------------------------------- */

  async messages(tab: MessageTab, system: string | null): Promise<IntegrationMessagePage> {
    const where = `($1::text IS NULL OR c.system_type = $1)`;
    const [rows, counts] = await Promise.all([
      this.db.query(
        `SELECT m.*, c.system_type, COALESCE(c.name, c.vendor) AS connector FROM integration_messages m JOIN integration_connectors c ON c.id = m.connector_id
          WHERE ${MSG_TAB_SQL[tab]} AND ${where} ORDER BY m.created_at DESC LIMIT 200`,
        [system],
      ),
      this.db.query(
        `SELECT ${MESSAGE_TABS.map((t) => `count(*) FILTER (WHERE ${MSG_TAB_SQL[t]})::int AS "${t}"`).join(', ')}
           FROM integration_messages m JOIN integration_connectors c ON c.id = m.connector_id WHERE ${where}`,
        [system],
      ),
    ]);
    return { rows: rows.rows.map(msgRow), counts: counts.rows[0] };
  }

  async message(id: string): Promise<IntegrationMessageDetail> {
    const r = await this.db.query(
      `SELECT m.*, c.system_type, COALESCE(c.name, c.vendor) AS connector FROM integration_messages m JOIN integration_connectors c ON c.id = m.connector_id WHERE m.id = $1`,
      [id],
    );
    if (!r.rowCount) throw messageNotFound();
    const [att, act] = await Promise.all([
      this.db.query(`SELECT * FROM integration_message_attempts WHERE message_id = $1 ORDER BY attempt_no`, [id]),
      this.db.query(`SELECT a.*, u.name AS full_name FROM integration_message_actions a LEFT JOIN users u ON u.id = a.user_id WHERE a.message_id = $1 ORDER BY a.at DESC`, [id]),
    ]);
    const m = r.rows[0];
    return {
      ...msgRow(m),
      payload: m.payload ?? m.raw_payload,
      attemptsLog: att.rows.map((a) => ({ no: a.attempt_no, at: iso(a.started_at)!, ok: a.ok, httpStatus: a.http_status, error: a.error, latencyMs: a.latency_ms })),
      actions: act.rows.map((a) => ({ action: a.action, at: iso(a.at)!, user: a.full_name, note: a.note })),
    };
  }

  /** Recoloca na fila (sai da DLQ) ou descarta. O registro fica, com quem fez e quando. */
  async messageAction(id: string, action: 'retry' | 'discard', note: string | null) {
    const m = (await this.db.query(`SELECT status FROM integration_messages WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!m) throw messageNotFound();
    if (action === 'retry' && !['failed', 'dead_letter'].includes(m.status)) throw new AppError('integrations.errors.cannotRetry', HttpStatus.CONFLICT);
    if (action === 'discard' && !['failed', 'dead_letter', 'pending', 'paused'].includes(m.status)) throw new AppError('integrations.errors.cannotDiscard', HttpStatus.CONFLICT);
    const kind = action === 'retry' ? (m.status === 'dead_letter' ? 'move_from_dlq' : 'retry') : 'discard';
    if (action === 'retry') await this.db.query(`UPDATE integration_messages SET status = 'pending', next_retry_at = now() WHERE id = $1`, [id]);
    else await this.db.query(`UPDATE integration_messages SET status = 'discarded', discarded_at = now(), discarded_by = NULLIF(current_setting('app.user_id', true), '')::uuid WHERE id = $1`, [id]);
    await this.db.query(
      `INSERT INTO integration_message_actions (tenant_id, message_id, action, note, user_id) VALUES (${TENANT}, $1, $2, $3, NULLIF(current_setting('app.user_id', true), '')::uuid)`,
      [id, kind, note],
    );
  }
}

const msgRow = (m: Record<string, any>): IntegrationMessageRow => ({
  id: m.id,
  createdAt: iso(m.created_at)!,
  direction: m.direction,
  systemType: m.system_type,
  connector: m.connector,
  messageType: m.message_type,
  correlationId: m.correlation_id,
  queue: m.queue_name,
  attempts: m.attempts,
  status: m.status,
  lastError: m.last_error,
});
