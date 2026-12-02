import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { LOW_RISK_PERMISSIONS, roleInputSchema, roleUpdateSchema, type Permission, type RoleSummary } from '@docka/shared';
import { Ctx, CurrentSession, RequirePermission } from '../common/context';
import { AppError, parse } from '../common/errors';
import { TenantDb, type RequestContext } from '../db/tenant-db.service';
import type { Session } from '../auth/auth.service';

const notFound = () => new AppError('roles.notFound', HttpStatus.NOT_FOUND);
const uuid = new ParseUUIDPipe({ exceptionFactory: () => notFound() });

/** "Conferente do Armazém 2" → "conferente_do_armazem_2" (código interno do perfil próprio). */
const slug = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'perfil';

/**
 * Perfis e permissões.
 * Perfis do sistema (iguais para todos os clientes) só podem ser lidos ou copiados.
 * Perfis próprios são do cliente; ninguém cria perfil com permissão que ele mesmo não tem.
 */
@Controller('roles')
export class RolesController {
  constructor(private readonly tdb: TenantDb) {}

  /** Lista de perfis: usada também nos seletores da tela de usuários. */
  @RequirePermission('users.manage')
  @Get()
  list(@Ctx() ctx: RequestContext): Promise<RoleSummary[]> {
    return this.tdb.run(ctx, (db) => this.all(db));
  }

  @RequirePermission('users.manage')
  @Get('permissions')
  async permissions(@Ctx() ctx: RequestContext): Promise<Permission[]> {
    const r = await this.tdb.run(ctx, (db) => db.query(`SELECT code, module FROM permissions ORDER BY module, code`));
    return r.rows;
  }

  @RequirePermission('users.manage')
  @Post()
  create(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Body() body: unknown): Promise<RoleSummary> {
    const input = parse(roleInputSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const perms = await this.checkPermissions(db, s, input.permissions);
      const code = `custom_${slug(input.name)}`;
      const r = await db.query(
        `INSERT INTO roles (tenant_id, code, name, description, is_system)
         VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2, $3, false) RETURNING id`,
        [code, input.name, input.description ?? null],
      );
      await this.setPermissions(db, r.rows[0].id, perms);
      return this.one(db, r.rows[0].id);
    });
  }

  @RequirePermission('users.manage')
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @CurrentSession() s: Session, @Param('id', uuid) id: string, @Body() body: unknown): Promise<RoleSummary> {
    const input = parse(roleUpdateSchema, body);
    return this.tdb.run(ctx, async (db) => {
      const role = await this.one(db, id);
      if (role.isSystem) throw new AppError('roles.systemReadOnly', HttpStatus.FORBIDDEN);
      if (input.name !== undefined || input.description !== undefined) {
        await db.query(`UPDATE roles SET name = COALESCE($2, name), description = CASE WHEN $4 THEN $3 ELSE description END WHERE id = $1`, [
          id,
          input.name ?? null,
          input.description ?? null,
          input.description !== undefined,
        ]);
      }
      if (input.permissions) {
        // tirar permissões é sempre permitido; acrescentar exige tê-las
        const added = input.permissions.filter((p) => !role.permissions.includes(p));
        await this.checkPermissions(db, s, added);
        await this.setPermissions(db, id, await this.checkPermissions(db, s, input.permissions, true));
      }
      return this.one(db, id);
    });
  }

  @RequirePermission('users.manage')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Ctx() ctx: RequestContext, @Param('id', uuid) id: string): Promise<void> {
    return this.tdb.run(ctx, async (db) => {
      const role = await this.one(db, id);
      if (role.isSystem) throw new AppError('roles.systemReadOnly', HttpStatus.FORBIDDEN);
      if (role.userCount > 0) throw new AppError('roles.inUse', HttpStatus.CONFLICT, undefined, { count: role.userCount });
      await db.query(`DELETE FROM role_permissions WHERE role_id = $1`, [id]);
      await db.query(`UPDATE user_sessions SET role_id = NULL WHERE role_id = $1`, [id]);
      await db.query(`DELETE FROM roles WHERE id = $1`, [id]);
    });
  }

  /* ------------------------------------------------------------------ */

  private async all(db: PoolClient, id?: string): Promise<RoleSummary[]> {
    const r = await db.query(
      `SELECT r.id, r.code, r.name, r.description, (r.tenant_id IS NULL) AS is_system, r.home_screen,
              COALESCE((SELECT array_agg(rp.permission_code ORDER BY rp.permission_code) FROM role_permissions rp WHERE rp.role_id = r.id), '{}') AS permissions,
              (SELECT count(DISTINCT ur.user_id) FROM user_roles ur JOIN users u ON u.id = ur.user_id
                WHERE ur.role_id = r.id AND u.deleted_at IS NULL)::int AS user_count
         FROM roles r
        WHERE ($1::uuid IS NULL OR r.id = $1)
          AND r.code NOT IN ('driver')
        ORDER BY (r.tenant_id IS NULL) DESC, r.name`,
      [id ?? null],
    );
    return r.rows.map((x) => ({
      id: x.id,
      code: x.code,
      name: x.name,
      description: x.description,
      isSystem: x.is_system,
      homeScreen: x.home_screen,
      permissions: x.permissions,
      userCount: x.user_count,
    }));
  }

  private async one(db: PoolClient, id: string): Promise<RoleSummary> {
    const [r] = await this.all(db, id);
    if (!r) throw notFound();
    return r;
  }

  /** Confere que as permissões existem e (salvo as de acesso externo) que quem está criando também as tem. */
  private async checkPermissions(db: PoolClient, s: Session, perms: string[], skipEscalation = false): Promise<string[]> {
    const unique = [...new Set(perms)];
    const r = await db.query(`SELECT code FROM permissions WHERE code = ANY($1::text[])`, [unique]);
    if (r.rowCount !== unique.length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { permissions: 'roles.invalidPermission' });
    if (!skipEscalation) {
      const missing = unique.filter((p) => !s.permissions.includes(p) && !LOW_RISK_PERMISSIONS.includes(p));
      if (missing.length) throw new AppError('users.escalation', HttpStatus.FORBIDDEN, { permissions: 'users.escalation' });
    }
    return unique;
  }

  private async setPermissions(db: PoolClient, roleId: string, perms: string[]) {
    await db.query(`DELETE FROM role_permissions WHERE role_id = $1 AND NOT (permission_code = ANY($2::text[]))`, [roleId, perms]);
    await db.query(
      `INSERT INTO role_permissions (role_id, permission_code) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [roleId, perms],
    );
  }
}
