// Chaves de acesso do sistema de billing à API de fechamentos Ro-Ro (GET/POST /api/billing-api/roro/...).
// A chave aparece uma vez, aqui no terminal; o banco guarda só o hash. Não mande a chave por chat ou e-mail aberto.
//   docker compose -f deploy/docker-compose.yml run --rm setup node deploy/token-billing.mjs criar "Billing SAP" [--dias 365] [--cnpj 00000000000000 | --cliente "Terminal"]
//   docker compose -f deploy/docker-compose.yml run --rm setup node deploy/token-billing.mjs listar
//   docker compose -f deploy/docker-compose.yml run --rm setup node deploy/token-billing.mjs revogar <id>
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';

const [cmd, ...args] = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const usage = () => {
  console.error('uso: token-billing.mjs criar "<nome>" [--dias N] [--cnpj CNPJ | --cliente NOME] | listar | revogar <id>');
  process.exit(1);
};
if (!['criar', 'listar', 'revogar'].includes(cmd)) usage();

const db = new pg.Client({
  host: process.env.PGHOST ?? 'db',
  port: Number(process.env.PGPORT ?? 5432),
  user: 'postgres',
  database: process.env.PGDATABASE ?? 'docka',
  password: process.env.POSTGRES_PASSWORD,
});
await db.connect();
try {
  if (cmd === 'listar') {
    const r = await db.query(
      `SELECT k.id, t.name AS cliente, k.name, k.scopes, k.created_at, k.last_used_at, k.expires_at, k.revoked_at
         FROM integration_tokens k JOIN tenants t ON t.id = k.tenant_id ORDER BY k.created_at`,
    );
    if (!r.rows.length) console.log('nenhuma chave');
    for (const k of r.rows) {
      const st = k.revoked_at ? 'revogada' : k.expires_at && k.expires_at < new Date() ? 'vencida' : 'ativa';
      console.log(`${k.id}  ${st.padEnd(8)}  ${k.cliente} · ${k.name}  usada: ${k.last_used_at?.toISOString() ?? 'nunca'}  vence: ${k.expires_at?.toISOString().slice(0, 10) ?? 'não vence'}`);
    }
  } else if (cmd === 'revogar') {
    const id = args[0];
    if (!/^[0-9a-f-]{36}$/i.test(id ?? '')) usage();
    const r = await db.query(`UPDATE integration_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
    console.log(r.rowCount ? 'chave revogada' : 'chave não encontrada ou já revogada');
  } else {
    const name = args[0];
    if (!name || name.startsWith('--')) usage();
    const cnpj = opt('cnpj')?.replace(/\D/g, '');
    const days = opt('dias') ? Number(opt('dias')) : 365;
    if (!Number.isInteger(days) || days < 1 || days > 1825) {
      console.error('--dias deve ser de 1 a 1825');
      process.exit(1);
    }
    const who = opt('cliente');
    const t = cnpj
      ? await db.query(`SELECT id, name FROM tenants WHERE active AND cnpj = $1`, [cnpj])
      : who
        ? await db.query(`SELECT id, name FROM tenants WHERE active AND (id::text = $1 OR name ILIKE '%' || $1 || '%')`, [who])
        : await db.query(`SELECT id, name FROM tenants WHERE active`);
    if (t.rows.length !== 1) {
      console.error(t.rows.length ? `há mais de um cliente (${t.rows.map((x) => x.name).join(', ')}): informe --cnpj ou --cliente "<nome>"` : 'cliente não encontrado');
      process.exit(1);
    }
    const token = `dk_${randomBytes(32).toString('base64url')}`;
    const hash = createHash('sha256').update(token).digest('hex');
    const r = await db.query(
      `INSERT INTO integration_tokens (tenant_id, name, token_hash, scopes, expires_at) VALUES ($1, $2, $3, '{roro.billing}', now() + make_interval(days => $4)) RETURNING id, expires_at`,
      [t.rows[0].id, name.slice(0, 80), hash, days],
    );
    console.log(`chave criada para ${t.rows[0].name} · ${name} (id ${r.rows[0].id}, vence em ${r.rows[0].expires_at.toISOString().slice(0, 10)})`);
    console.log('guarde agora; ela não aparece de novo:');
    console.log(token);
  }
} finally {
  await db.end();
}
