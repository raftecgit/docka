import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { bookingInputSchema, bookingStatusSchema, type BookingDetail, type ExportVesselCard, type ExportVesselDetail } from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { BookingsRepository, bookingNotFound, visitNotFound } from './bookings.repository';

const listQuery = z.object({ facilityId: z.string().uuid() });
const bookingId = new ParseUUIDPipe({ exceptionFactory: () => bookingNotFound() });
const visitId = new ParseUUIDPipe({ exceptionFactory: () => visitNotFound() });

/** Recebimento de exportação por navio: o que está em booking × o que já entrou pelo gate. */
@Controller('vessel-export')
export class VesselExportController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('bookings.view')
  @Get()
  list(@Ctx() ctx: RequestContext, @Query() q: unknown): Promise<ExportVesselCard[]> {
    const { facilityId } = parse(listQuery, q);
    return this.tdb.run(ctx, (db) => new BookingsRepository(db).vessels(facilityId));
  }

  @RequirePermission('bookings.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', visitId) id: string): Promise<ExportVesselDetail> {
    return this.tdb.run(ctx, async (db) => {
      const d = await new BookingsRepository(db).vessel(id);
      if (!d) throw visitNotFound();
      return d;
    });
  }
}

/** Bookings de exportação (manuais; os do EDI chegam pela integração). */
@Controller('bookings')
export class BookingsController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('bookings.view')
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', bookingId) id: string): Promise<BookingDetail> {
    return this.tdb.run(ctx, (db) => new BookingsRepository(db).booking(id));
  }

  @RequirePermission('bookings.manage')
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<BookingDetail> {
    const b = parse(bookingInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new BookingsRepository(db);
      return repo.booking(await repo.create(b));
    });
  }

  @RequirePermission('bookings.manage')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', bookingId) id: string, @Body() body: unknown): Promise<BookingDetail> {
    const b = parse(bookingInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new BookingsRepository(db);
      await repo.update(id, b);
      return repo.booking(id);
    });
  }

  @RequirePermission('bookings.manage')
  @Post(':id/status')
  status(@Ctx() ctx: RequestContext, @Param('id', bookingId) id: string, @Body() body: unknown): Promise<BookingDetail> {
    const { status } = parse(bookingStatusSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new BookingsRepository(db);
      await repo.setStatus(id, status);
      return repo.booking(id);
    });
  }
}
