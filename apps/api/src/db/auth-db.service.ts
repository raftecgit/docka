import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

/**
 * Conexão do serviço de login.
 * Antes do login não se sabe de qual cliente é o e-mail, então estas consultas precisam
 * enxergar todos os clientes: cada conexão assume o papel app_auth (BYPASSRLS), que só tem
 * acesso às tabelas de usuários, perfis, sessões e tentativas (veja a migração 006).
 * Nada de negócio (empresas, agendamentos…) passa por aqui: isso continua no TenantDb, com RLS.
 */
@Injectable()
export class AuthDb implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: process.env.AUTH_DATABASE_URL,
    max: Number(process.env.AUTH_DB_POOL_MAX ?? 5),
    application_name: 'docka-auth',
  });

  constructor() {
    // Atributos de papel (como BYPASSRLS) não são herdados: é preciso assumir o papel.
    this.pool.on('connect', (client) => {
      client.query('SET ROLE app_auth').catch(() => undefined);
    });
  }

  query<T extends object = Record<string, unknown>>(sql: string, params: unknown[] = []) {
    return this.pool.query<T>(sql, params);
  }

  async tx<T>(work: (db: PoolClient) => Promise<T>, ip: string | null = null, userId: string | null = null): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.user_id', $1, true), set_config('app.client_ip', $2, true)`,
        [userId ?? '', ip ?? ''],
      );
      const r = await work(client);
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
