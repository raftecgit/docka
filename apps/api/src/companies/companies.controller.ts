import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import {
  COMPANY_TYPES,
  STATUS_FILTERS,
  companyInputSchema,
  companyUpdateSchema,
  contactInputSchema,
  type CompanyDetail,
  type CompanyPage,
  type Contact,
  type HistoryEntry,
} from '@docka/shared';
import { Ctx, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import { CompaniesRepository } from './companies.repository';

const listQuery = z.object({
  q: z.string().trim().max(100).optional().default(''),
  type: z.enum(COMPANY_TYPES).optional(),
  status: z.enum(STATUS_FILTERS).optional().default('active'),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const notFound = () => new AppError('companies.notFound', HttpStatus.NOT_FOUND);

@Controller('companies')
export class CompaniesController {
  constructor(private readonly tdb: TenantDb) {}

  @RequirePermission('registry.view')
  @Get()
  async list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<CompanyPage> {
    const q = parse(listQuery, query);
    return this.tdb.run(ctx, async (db) => {
      const r = await new CompaniesRepository(db).list({ ...q, type: q.type ?? null });
      return { ...r, page: q.page, pageSize: q.pageSize };
    });
  }

  /** Lista curta para seletores (ex.: transportadoras de um motorista ou veículo). */
  @RequirePermission('registry.view')
  @Get('options')
  options(@Ctx() ctx: RequestContext, @Query('type') type?: string): Promise<{ id: string; name: string; cnpj: string }[]> {
    const t = z.enum(COMPANY_TYPES).optional().parse(type || undefined);
    return this.tdb.run(ctx, async (db) => {
      const r = await db.query(
        `SELECT id, COALESCE(trade_name, legal_name) AS name, cnpj FROM companies
          WHERE status <> 'suspended' AND ($1::text IS NULL OR company_type = $1)
          ORDER BY 2 LIMIT 500`,
        [t ?? null],
      );
      return r.rows;
    });
  }

  @RequirePermission('registry.view')
  @Get(':id')
  async get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<CompanyDetail> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new CompaniesRepository(db);
      const company = await repo.find(id);
      if (!company) throw notFound();
      return { ...company, contacts: await repo.contacts(id) };
    });
  }

  @RequirePermission('registry.manage')
  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<CompanyDetail> {
    const data = parse(companyInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const company = await new CompaniesRepository(db).create({ status: 'pending', locale: 'pt-BR', ...data });
      return { ...company, contacts: [] };
    });
  }

  @RequirePermission('registry.manage')
  @Patch(':id')
  async update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<CompanyDetail> {
    const data = parse(companyUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new CompaniesRepository(db);
      const company = await repo.update(id, data);
      if (!company) throw notFound();
      return { ...company, contacts: await repo.contacts(id) };
    });
  }

  @RequirePermission('registry.view')
  @Get(':id/history')
  async history(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<HistoryEntry[]> {
    return this.tdb.run(ctx, async (db) => {
      const repo = new CompaniesRepository(db);
      if (!(await repo.find(id))) throw notFound();
      return repo.history(id);
    });
  }

  @RequirePermission('registry.manage')
  @Post(':id/contacts')
  async addContact(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<Contact> {
    const data = parse(contactInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const repo = new CompaniesRepository(db);
      if (!(await repo.find(id))) throw notFound();
      return repo.addContact(id, data);
    });
  }

  @RequirePermission('registry.manage')
  @Patch(':id/contacts/:contactId')
  async updateContact(
    @Ctx() ctx: RequestContext,
    @Param('id') id: string,
    @Param('contactId') contactId: string,
    @Body() body: unknown,
  ): Promise<Contact> {
    const data = parse(contactInputSchema.partial(), body);
    return this.tdb.run(ctx, async (db) => {
      const contact = await new CompaniesRepository(db).updateContact(id, contactId, data);
      if (!contact) throw notFound();
      return contact;
    });
  }

  @RequirePermission('registry.manage')
  @Delete(':id/contacts/:contactId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteContact(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('contactId') contactId: string): Promise<void> {
    await this.tdb.run(ctx, async (db) => {
      if (!(await new CompaniesRepository(db).deleteContact(id, contactId))) throw notFound();
    });
  }
}
