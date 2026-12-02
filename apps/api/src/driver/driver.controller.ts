import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import {
  UPLOAD_MAX_BYTES,
  checkInSchema,
  documentMetaSchema,
  driverCodeSchema,
  driverVerifySchema,
  localeSchema,
  markReadSchema,
  pushSubscriptionSchema,
  type DriverCodeSent,
  type DriverDocument,
  type DriverHome,
  type DriverTrip,
  type DriverTripState,
  type DriverVerifyResult,
  type Inbox,
} from '@docka/shared';
import { clientIp, Ctx, Public, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { FileStorage, toFileUrl, type UploadedFile as Upload } from '../common/storage';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { setSessionCookie } from '../auth/session-token';
import { DriversRepository } from '../drivers/drivers.repository';
import { WebPushService } from '../notifications/web-push';
import { DriverAuthService, maskPhone } from './driver-auth.service';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const tripNotFound = () => new AppError('driverApp.errors.tripNotFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => tripNotFound() });
const ACTIVE = ['requested', 'pending_release', 'confirmed', 'en_route'];

/** Distância em metros entre dois pontos (fórmula de haversine). */
function meters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (x: number) => (x * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return Math.round(6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

const TRIPS = `
  SELECT a.id, a.reference, a.status, a.cancel_reason, a.qr_token, s.starts_at, upper(s.period) AS ends_at,
         f.code AS f_code, f.name AS f_name, f.address AS f_address, f.timezone AS f_tz, f.latitude, f.longitude,
         COALESCE(o.name_i18n->>$2, o.name) AS op_name, o.direction,
         COALESCE(c.trade_name, c.legal_name) AS company, ve.plate, tr.plate AS trailer_plate,
         v.status AS visit_status, v.pre_gate_at, v.gate_in_at, v.gate_out_at, v.called_at, cl.name AS called_lane, v.reject_reason,
         (SELECT n.payload->>'destino' FROM notifications n
           WHERE n.template_code = 'gate_in' AND n.payload->>'appointmentId' = a.id::text ORDER BY n.created_at DESC LIMIT 1) AS destination
    FROM appointments a
    JOIN drivers d ON d.id = a.driver_id AND d.user_id = $1
    JOIN time_slots s ON s.id = a.slot_id
    JOIN facilities f ON f.id = a.facility_id
    JOIN operation_types o ON o.id = s.operation_type_id
    JOIN companies c ON c.id = a.company_id
    LEFT JOIN vehicles ve ON ve.id = a.vehicle_id
    LEFT JOIN trailers tr ON tr.id = a.trailer_id
    LEFT JOIN LATERAL (SELECT * FROM truck_visits tv WHERE tv.appointment_id = a.id ORDER BY tv.created_at DESC LIMIT 1) v ON true
    LEFT JOIN facility_areas cl ON cl.id = v.called_lane_id`;

/**
 * App do motorista (web app para celular). Tudo aqui vale só para o motorista da sessão:
 * as viagens dele, os avisos dele e os documentos dele.
 */
@Controller('driver')
export class DriverController {
  constructor(
    private readonly tdb: TenantDb,
    private readonly auth: DriverAuthService,
    private readonly push: WebPushService,
    private readonly storage: FileStorage,
  ) {}

  /* ---------------- entrada ---------------- */

  @Public()
  @Post('login/code')
  @HttpCode(HttpStatus.OK)
  code(@Req() req: Request, @Body() body: unknown): Promise<DriverCodeSent> {
    return this.auth.sendCode(parse(driverCodeSchema, body).document, clientIp(req));
  }

  @Public()
  @Post('login/verify')
  @HttpCode(HttpStatus.OK)
  async verify(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown): Promise<DriverVerifyResult> {
    const x = parse(driverVerifySchema, body);
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
    const out = await this.auth.verify(x.document, x.code, x.tenantId, clientIp(req), ua);
    if (out.token) setSessionCookie(res, out.token, out.maxAge);
    return out.result;
  }

  /* ---------------- viagens ---------------- */

  @RequirePermission('driver.app')
  @Get()
  home(@Ctx() ctx: RequestContext): Promise<DriverHome> {
    return this.tdb.run(ctx, async (db) => {
      const d = await this.me(db, ctx.userId!);
      const [trips, unread, pushKey] = await Promise.all([
        this.trips(db, ctx, `WHERE upper(s.period) > now() - interval '12 hours' AND s.starts_at < now() + interval '7 days'`),
        db.query(
          `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND channel IN ('push', 'in_app') AND status IN ('delivered', 'sent') AND read_at IS NULL`,
          [ctx.userId],
        ),
        this.push.publicKey(db).catch(() => null),
      ]);
      return {
        driver: {
          name: d.full_name,
          document: d.cpf ? String(d.cpf).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : `${d.id_document_type} ${d.id_document_number}`,
          phoneMasked: maskPhone(d.phone),
          tenant: d.tenant,
          companies: d.companies ?? [],
          cnhExpiresOn: d.cnh_expires_on,
          identityStatus: d.identity_status,
          locale: d.locale,
        },
        trips,
        unread: unread.rows[0].n,
        pushKey,
      };
    });
  }

  /** "Estou a caminho": o terminal e a transportadora veem que o caminhão saiu. */
  @RequirePermission('driver.app')
  @Post('trips/:id/en-route')
  @HttpCode(HttpStatus.OK)
  enRoute(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<DriverTrip> {
    return this.tdb.run(ctx, async (db) => {
      const t = await this.trip(db, ctx, id);
      if (!t.canEnRoute) throw new AppError('driverApp.errors.notNow', HttpStatus.CONFLICT);
      await db.query(`SELECT set_config('app.event_source', 'app', true)`);
      await db.query(`UPDATE appointments SET status = 'en_route' WHERE id = $1 AND status = 'confirmed'`, [id]);
      return this.trip(db, ctx, id);
    });
  }

  /**
   * "Cheguei": entra na fila do pré-gate, como se o QR tivesse sido lido na portaria.
   * A localização é opcional; quando vem, guarda só a distância até o terminal (não a posição).
   */
  @RequirePermission('driver.app')
  @Post('trips/:id/check-in')
  @HttpCode(HttpStatus.OK)
  checkIn(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string, @Body() body: unknown): Promise<DriverTrip> {
    const loc = parse(checkInSchema, body ?? {});
    return this.tdb.run(ctx, async (db) => {
      const t = await this.trip(db, ctx, id);
      if (!t.canCheckIn) throw new AppError('driverApp.errors.notNow', HttpStatus.CONFLICT);
      const f = (
        await db.query(
          `SELECT f.id, f.latitude, f.longitude,
                  (SELECT max(g.radius_m) FROM geofences g WHERE g.facility_id = f.id AND g.active AND g.purpose IN ('pre_gate', 'facility', 'approach')) AS radius
             FROM appointments a JOIN facilities f ON f.id = a.facility_id WHERE a.id = $1`,
          [id],
        )
      ).rows[0];
      const dist =
        loc.lat !== undefined && loc.lon !== undefined && f.latitude !== null && f.longitude !== null ? meters(loc.lat, loc.lon, Number(f.latitude), Number(f.longitude)) : null;
      const method = dist !== null && f.radius && dist <= Number(f.radius) ? 'geofence' : 'app';
      await db.query(`SELECT set_config('app.event_source', 'app', true)`);
      const open = await db.query(`SELECT id FROM truck_visits WHERE appointment_id = $1 AND status IN ('pre_gate', 'in_yard', 'troubled')`, [id]);
      if (!open.rowCount) {
        await db.query(
          `INSERT INTO truck_visits (tenant_id, facility_id, appointment_id, company_id, driver_id, vehicle_plate, trailer_plate, arrival_method, pre_gate_at, status, checkin_distance_m)
           SELECT a.tenant_id, a.facility_id, a.id, a.company_id, a.driver_id, ve.plate, tr.plate, $2, now(), 'pre_gate', $3
             FROM appointments a LEFT JOIN vehicles ve ON ve.id = a.vehicle_id LEFT JOIN trailers tr ON tr.id = a.trailer_id
            WHERE a.id = $1`,
          [id, method, dist],
        );
        await db.query(`UPDATE appointments SET status = 'arrived', arrived_at = now() WHERE id = $1 AND status <> 'arrived'`, [id]);
      }
      return this.trip(db, ctx, id);
    });
  }

  /* ---------------- avisos ---------------- */

  @RequirePermission('driver.app')
  @Get('inbox')
  inbox(@Ctx() ctx: RequestContext): Promise<Inbox> {
    return this.tdb.run(ctx, async (db) => {
      const [items, unread] = await Promise.all([
        db.query(
          `SELECT id, template_code, subject, body, created_at, read_at FROM notifications
            WHERE user_id = $1 AND channel IN ('push', 'in_app') AND status IN ('delivered', 'sent', 'read')
            ORDER BY created_at DESC LIMIT 30`,
          [ctx.userId],
        ),
        db.query(
          `SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND channel IN ('push', 'in_app') AND status IN ('delivered', 'sent') AND read_at IS NULL`,
          [ctx.userId],
        ),
      ]);
      return {
        unread: unread.rows[0].n,
        items: items.rows.map((r) => ({
          id: r.id,
          event: r.template_code,
          subject: r.subject ?? '',
          body: r.body ?? '',
          createdAt: iso(r.created_at)!,
          readAt: iso(r.read_at),
          href: null,
        })),
      };
    });
  }

  @RequirePermission('driver.app')
  @Post('inbox/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async read(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    const x = parse(markReadSchema, body);
    await this.tdb.run(ctx, (db) =>
      db.query(
        `UPDATE notifications SET read_at = now()
          WHERE user_id = $1 AND channel IN ('push', 'in_app') AND read_at IS NULL AND ($2::boolean OR id = ANY($3::uuid[]))`,
        [ctx.userId, !!x.all, x.ids ?? []],
      ),
    );
  }

  /** Inscreve este celular para receber notificações (o navegador gera a inscrição). */
  @RequirePermission('driver.app')
  @Post('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  async subscribe(@Req() req: Request, @Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    const sub = parse(pushSubscriptionSchema, body);
    if (!/^https:\/\//.test(sub.endpoint)) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { endpoint: 'validation.url' });
    const ua = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
    await this.tdb.run(ctx, (db) =>
      db.query(
        `INSERT INTO web_push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth, user_agent)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent
           WHERE web_push_subscriptions.tenant_id = EXCLUDED.tenant_id`,
        [ctx.userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, ua],
      ),
    );
  }

  @RequirePermission('driver.app')
  @Delete('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unsubscribe(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    const endpoint = typeof (body as { endpoint?: unknown })?.endpoint === 'string' ? (body as { endpoint: string }).endpoint : null;
    await this.tdb.run(ctx, (db) =>
      db.query(`DELETE FROM web_push_subscriptions WHERE user_id = $1 AND ($2::text IS NULL OR endpoint = $2)`, [ctx.userId, endpoint]),
    );
  }

  /* ---------------- perfil e documentos ---------------- */

  @RequirePermission('driver.app')
  @Get('documents')
  documents(@Ctx() ctx: RequestContext): Promise<DriverDocument[]> {
    return this.tdb.run(ctx, async (db) => new DriversRepository(db).documents((await this.me(db, ctx.userId!)).id));
  }

  /** Foto da CNH, do documento ou do MOPP, tirada no celular: fica pendente de conferência pelo terminal. */
  @RequirePermission('driver.app')
  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES, files: 1, fields: 5 } }))
  upload(@Ctx() ctx: RequestContext, @UploadedFile() file: Upload | undefined, @Body() body: unknown): Promise<DriverDocument[]> {
    const meta = parse(documentMetaSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const d = await this.me(db, ctx.userId!);
      const stored = await this.storage.save(ctx.tenantId, `drivers/${d.id}`, file);
      const repo = new DriversRepository(db);
      await repo.addDocument(d.id, meta.docType, meta.expiresOn ?? null, { ...stored, url: toFileUrl(stored.key) }, ctx.userId);
      return repo.documents(d.id);
    });
  }

  @RequirePermission('driver.app')
  @Patch('locale')
  @HttpCode(HttpStatus.NO_CONTENT)
  async locale(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<void> {
    const { locale } = parse(localeSchema, body);
    await this.tdb.run(ctx, async (db) => {
      await db.query(`UPDATE users SET locale = $2 WHERE id = $1`, [ctx.userId, locale]);
      await db.query(`UPDATE drivers SET locale = $2 WHERE user_id = $1`, [ctx.userId, locale]);
    });
  }

  /* ------------------------------------------------------------------ */

  private async me(db: PoolClient, userId: string) {
    const r = await db.query(
      `SELECT d.*, t.name AS tenant,
              (SELECT array_agg(COALESCE(c.trade_name, c.legal_name) ORDER BY 1) FROM driver_companies dc JOIN companies c ON c.id = dc.company_id
                WHERE dc.driver_id = d.id) AS companies
         FROM drivers d JOIN tenants t ON t.id = d.tenant_id WHERE d.user_id = $1 AND d.deleted_at IS NULL`,
      [userId],
    );
    if (!r.rows[0]) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
    return r.rows[0];
  }

  private async trip(db: PoolClient, ctx: RequestContext, id: string): Promise<DriverTrip> {
    const t = (await this.trips(db, ctx, `WHERE a.id = $3`, [id]))[0];
    if (!t) throw tripNotFound();
    return t;
  }

  private async trips(db: PoolClient, ctx: RequestContext, where: string, extra: unknown[] = []): Promise<DriverTrip[]> {
    const r = await db.query(`${TRIPS} ${where} ORDER BY s.starts_at, a.reference LIMIT 30`, [ctx.userId, ctx.locale, ...extra]);
    if (!r.rowCount) return [];
    const items = await db.query(
      `SELECT appointment_id, item_kind, container_number, iso_type, booking_number, cargo_description
         FROM appointment_items WHERE appointment_id = ANY($1::uuid[]) ORDER BY container_number NULLS LAST, id`,
      [r.rows.map((x) => x.id)],
    );
    const now = Date.now();
    return r.rows.map((x) => {
      const starts = Date.parse(x.starts_at);
      const ends = Date.parse(x.ends_at);
      let state: DriverTripState;
      if (x.status === 'cancelled') state = 'cancelled';
      else if (x.status === 'no_show') state = 'no_show';
      else if (x.visit_status === 'rejected') state = 'rejected';
      else if (x.visit_status === 'in_yard') state = 'in_terminal';
      else if (x.visit_status === 'completed' || x.gate_out_at || x.status === 'completed') state = 'done';
      else if (x.visit_status === 'pre_gate' || x.visit_status === 'troubled') state = x.called_at ? 'called' : 'waiting';
      else if (x.status === 'en_route') state = 'en_route';
      else state = 'scheduled';
      const active = ACTIVE.includes(x.status) && !x.visit_status;
      const mapsUrl =
        x.latitude !== null && x.longitude !== null
          ? `https://www.google.com/maps/dir/?api=1&destination=${x.latitude},${x.longitude}`
          : x.f_address
            ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(x.f_address)}`
            : null;
      return {
        id: x.id,
        reference: x.reference,
        state,
        facility: { code: x.f_code, name: x.f_name, address: x.f_address, timezone: x.f_tz, mapsUrl },
        startsAt: iso(x.starts_at)!,
        endsAt: iso(x.ends_at)!,
        operationName: x.op_name,
        direction: x.direction,
        companyName: x.company,
        plate: x.plate,
        trailerPlate: x.trailer_plate,
        items: items.rows
          .filter((i) => i.appointment_id === x.id)
          .map((i) => ({ kind: i.item_kind, containerNumber: i.container_number, isoType: i.iso_type, bookingNumber: i.booking_number, description: i.cargo_description })),
        qr: x.qr_token && !['cancelled', 'no_show', 'completed'].includes(x.status) ? `DOCKA:${x.qr_token}` : null,
        preGateAt: iso(x.pre_gate_at),
        calledAt: iso(x.called_at),
        calledLane: x.called_lane,
        gateInAt: iso(x.gate_in_at),
        gateOutAt: iso(x.gate_out_at),
        destination: x.destination,
        reason: state === 'cancelled' ? x.cancel_reason : state === 'rejected' ? x.reject_reason : null,
        // a caminho: de 12 h antes do início até o fim da janela; cheguei: de 4 h antes até 2 h depois do fim
        canEnRoute: active && x.status === 'confirmed' && now > starts - 12 * 3600_000 && now < ends,
        canCheckIn: active && ['confirmed', 'en_route'].includes(x.status) && now > starts - 4 * 3600_000 && now < ends + 2 * 3600_000,
      };
    });
  }
}
