import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';

// Colunas DATE chegam como texto AAAA-MM-DD (sem virar data/hora no fuso do servidor).
types.setTypeParser(1082, (v: string) => v);

export interface RequestContext {
  tenantId: string;
  userId: string | null;
  clientIp: string | null;
  locale: string;
}

/**
 * Toda consulta da aplicação passa por aqui.
 * Cada operação roda numa transação que informa ao banco quem é o cliente, o usuário e o IP:
 * - app.tenant_id   → o isolamento por cliente (RLS) só mostra as linhas desse cliente
 * - app.user_id     → os gatilhos de auditoria registram quem fez
 * - app.client_ip   → idem, de onde veio
 * Os valores valem só dentro da transação (set_config(..., true)), então não "vazam" entre requisições
 * que reutilizam a mesma conexão do pool.
 */
@Injectable()
export class TenantDb implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.DB_POOL_MAX ?? 10),
    application_name: 'docka-api',
  });

  async run<T>(ctx: RequestContext, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.tenant_id', $1, true),
                set_config('app.user_id',   $2, true),
                set_config('app.client_ip', $3, true)`,
        [ctx.tenantId, ctx.userId ?? '', ctx.clientIp ?? ''],
      );
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
