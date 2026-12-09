import type { PoolClient } from 'pg';
import type { HistoryEntry, UserDetail, UserFilter, UserListItem, UserRole } from '@docka/shared';
import { auditHistory, FOLD, foldJs, setClause } from '../common/audit-history';

export const USER_COLUMNS: Record<string, string> = {
  name: 'name',
  email: 'email',
  phone: 'phone',
  locale: 'locale',
  userType: 'user_type',
  companyId: 'company_id',
  status: 'status',
};

const HISTORY_COLUMNS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(USER_COLUMNS).map(([c, s]) => [s, c])),
  must_change_password: 'mustChangePassword',
  role_id: 'roleId',
  facility_id: 'facilityId',
  valid_until: 'validUntil',
};

/** Usuários de pessoas (motoristas usam o app com código; integrações usam credenciais de API). */
const BASE = `
  SELECT u.*, COALESCE(c.trade_name, c.legal_name) AS company_name, ui.name AS invited_by_name,
         (u.locked_until IS NOT NULL AND u.locked_until > now()) AS locked,
         COALESCE((SELECT json_agg(json_build_object('roleCode', r.code, 'roleName', r.name, 'facility', f.code) ORDER BY r.name, f.code)
                     FROM user_roles ur JOIN roles r ON r.id = ur.role_id LEFT JOIN facilities f ON f.id = ur.facility_id
                    WHERE ur.user_id = u.id AND (ur.valid_until IS NULL OR ur.valid_until > now())), '[]') AS role_list,
         (SELECT count(*) FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now())::int AS active_sessions,
         (SELECT max(t.expires_at) FROM auth_tokens t WHERE t.user_id = u.id AND t.purpose = 'invite' AND t.used_at IS NULL AND t.expires_at > now()) AS invite_expires_at
    FROM users u
    LEFT JOIN companies c ON c.id = u.company_id
    LEFT JOIN users ui ON ui.id = u.invited_by
   WHERE u.deleted_at IS NULL AND u.user_type IN ('staff', 'carrier', 'customer', 'authority')`;

const FILTER_SQL: Record<UserFilter, string> = {
  active: `status = 'active'`,
  firstAccess: `status = 'active' AND must_change_password`,
  locked: `locked`,
  disabled: `status <> 'active'`,
  all: 'true',
};

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function toItem(r: Record<string, any>): UserListItem {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    userType: r.user_type,
    companyName: r.company_name,
    status: r.status === 'active' ? 'active' : 'disabled',
    locked: r.locked,
    mustChangePassword: r.must_change_password,
    lastLoginAt: iso(r.last_login_at),
    roles: r.role_list,
  };
}

export class UsersRepository {
  constructor(private readonly db: PoolClient) {}

  async list(o: { q: string; filter: UserFilter; roleId: string | null; page: number; pageSize: number }) {
    const params: unknown[] = [];
    const conds: string[] = [];
    if (o.q) {
      params.push(`%${foldJs(o.q)}%`);
      conds.push(`(${FOLD('name')} LIKE $1 OR lower(email) LIKE $1 OR ${FOLD("coalesce(company_name, '')")} LIKE $1)`);
    }
    if (o.roleId) {
      params.push(o.roleId);
      conds.push(`EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = b.id AND ur.role_id = $${params.length})`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const c = (
      await this.db.query(
        `WITH b AS (${BASE}) SELECT
           count(*) FILTER (WHERE ${FILTER_SQL.active})::int AS active,
           count(*) FILTER (WHERE ${FILTER_SQL.firstAccess})::int AS "firstAccess",
           count(*) FILTER (WHERE ${FILTER_SQL.locked})::int AS locked,
           count(*) FILTER (WHERE ${FILTER_SQL.disabled})::int AS disabled,
           count(*)::int AS "all"
         FROM b ${where}`,
        params,
      )
    ).rows[0];
    const rows = await this.db.query(
      `WITH b AS (${BASE}) SELECT * FROM b ${where ? where + ' AND' : 'WHERE'} ${FILTER_SQL[o.filter]}
       ORDER BY name LIMIT ${o.pageSize} OFFSET ${(o.page - 1) * o.pageSize}`,
      params,
    );
    return { items: rows.rows.map(toItem), total: c[o.filter], counts: c };
  }

  async find(id: string, selfId: string | null): Promise<UserDetail | null> {
    const r = await this.db.query(`${BASE} AND u.id = $1`, [id]);
    const u = r.rows[0];
    if (!u) return null;
    return {
      ...toItem(u),
      phone: u.phone,
      locale: u.locale,
      companyId: u.company_id,
      lockedUntil: u.locked ? iso(u.locked_until) : null,
      lastLoginIp: u.last_login_ip,
      passwordChangedAt: iso(u.password_changed_at),
      invitedByName: u.invited_by_name,
      createdAt: iso(u.created_at)!,
      activeSessions: u.active_sessions,
      roles: await this.roles(id),
      inviteExpiresAt: iso(u.invite_expires_at),
      isSelf: id === selfId,
    };
  }

  async roles(userId: string): Promise<UserRole[]> {
    const r = await this.db.query(
      `SELECT ur.id, ur.role_id, r.code, r.name, (r.tenant_id IS NULL) AS is_system, ur.facility_id, f.code AS facility_code, ur.valid_until
         FROM user_roles ur JOIN roles r ON r.id = ur.role_id LEFT JOIN facilities f ON f.id = ur.facility_id
        WHERE ur.user_id = $1
        ORDER BY r.name, f.code NULLS FIRST`,
      [userId],
    );
    return r.rows.map((x) => ({
      id: x.id,
      roleId: x.role_id,
      roleCode: x.code,
      roleName: x.name,
      isSystem: x.is_system,
      facilityId: x.facility_id,
      facilityCode: x.facility_code,
      validUntil: x.valid_until ? String(x.valid_until).slice(0, 10) : null,
    }));
  }

  async create(data: Record<string, unknown>, invitedBy: string | null): Promise<string> {
    const cols = ['tenant_id', 'status', 'must_change_password', 'invited_by', 'invited_at'];
    const ph = [`NULLIF(current_setting('app.tenant_id', true), '')::uuid`, `'active'`, 'true', '$1', 'now()'];
    const vals: unknown[] = [invitedBy];
    for (const [k, v] of Object.entries(data)) {
      if (!USER_COLUMNS[k] || v === undefined || k === 'status') continue;
      vals.push(v);
      cols.push(USER_COLUMNS[k]);
      ph.push(`$${vals.length}`);
    }
    const r = await this.db.query(`INSERT INTO users (${cols.join(', ')}) VALUES (${ph.join(', ')}) RETURNING id`, vals);
    return r.rows[0].id;
  }

  async update(id: string, data: Record<string, unknown>): Promise<void> {
    const { sql, vals } = setClause(data, USER_COLUMNS, 1);
    if (sql) await this.db.query(`UPDATE users SET ${sql} WHERE id = $1`, [id, ...vals]);
  }

  /** Permissões que um conjunto de perfis concede (para conferir escalada de privilégio). */
  async permissionsOf(roleIds: string[]): Promise<{ found: number; permissions: string[] }> {
    if (!roleIds.length) return { found: 0, permissions: [] };
    const r = await this.db.query(
      `SELECT (SELECT count(*) FROM roles WHERE id = ANY($1::uuid[]))::int AS found,
              COALESCE((SELECT array_agg(DISTINCT permission_code) FROM role_permissions WHERE role_id = ANY($1::uuid[])), '{}') AS perms`,
      [roleIds],
    );
    return { found: r.rows[0].found, permissions: r.rows[0].perms };
  }

  async facilitiesExist(ids: string[]): Promise<boolean> {
    if (!ids.length) return true;
    const r = await this.db.query(`SELECT count(*)::int AS n FROM facilities WHERE id = ANY($1::uuid[])`, [ids]);
    return r.rows[0].n === new Set(ids).size;
  }

  /** Grava os perfis do usuário (remove os que saíram, cria/atualiza os demais) e derruba sessões em perfis removidos. */
  async setRoles(userId: string, roles: { roleId: string; facilityId: string | null; validUntil?: string | null }[], grantedBy: string | null) {
    const keys = roles.map((r) => `${r.roleId}|${r.facilityId ?? ''}`);
    await this.db.query(
      `DELETE FROM user_roles WHERE user_id = $1 AND NOT ((role_id::text || '|' || COALESCE(facility_id::text, '')) = ANY($2::text[]))`,
      [userId, keys],
    );
    for (const r of roles) {
      await this.db.query(
        `INSERT INTO user_roles (user_id, role_id, facility_id, valid_until, granted_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, role_id, facility_id) DO UPDATE SET valid_until = EXCLUDED.valid_until
           WHERE user_roles.valid_until IS DISTINCT FROM EXCLUDED.valid_until`,
        [userId, r.roleId, r.facilityId, r.validUntil ?? null, grantedBy],
      );
    }
    await this.db.query(
      `UPDATE user_sessions s SET revoked_at = now(), revoke_reason = 'admin'
        WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.role_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = s.user_id AND ur.role_id = s.role_id
                            AND (ur.facility_id IS NULL OR ur.facility_id = s.facility_id))`,
      [userId],
    );
  }

  async revokeSessions(userId: string, reason: 'admin' | 'password_change' | 'user_disabled'): Promise<number> {
    const r = await this.db.query(
      `UPDATE user_sessions SET revoked_at = now(), revoke_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId, reason],
    );
    return r.rowCount ?? 0;
  }

  async unlock(userId: string): Promise<void> {
    await this.db.query(`UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1`, [userId]);
  }

  history(userId: string): Promise<HistoryEntry[]> {
    return auditHistory(
      this.db,
      userId,
      [
        { table: 'users', entity: 'user', match: 'a.entity_id = $1' },
        { table: 'user_roles', entity: 'role', match: `$1 IN (a.after_data->>'user_id', a.before_data->>'user_id')` },
      ],
      HISTORY_COLUMNS,
    );
  }
}
