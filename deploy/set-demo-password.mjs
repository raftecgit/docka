// Opcional: troca a senha de todos os usuários de demonstração (…@docka.dev) pela DEMO_PASSWORD do .env.
// Com DEMO_PASSWORD vazia, os usuários ficam como no seed (senha Docka@2026!).
import argon2 from 'argon2';
import pg from 'pg';

const pwd = process.env.DEMO_PASSWORD ?? '';
if (!pwd) {
  if (!process.argv.includes('--check')) console.log('usuários de demonstração com a senha do seed');
  process.exit(0);
}
const ok = pwd.length >= 10 && /[a-z]/.test(pwd) && /[A-Z]/.test(pwd) && /\d/.test(pwd) && /[^A-Za-z0-9]/.test(pwd);
if (!ok) {
  console.error('DEMO_PASSWORD fraca: use 10+ caracteres com maiúscula, minúscula, número e símbolo.');
  process.exit(1);
}
if (process.argv.includes('--check')) process.exit(0);
const db = new pg.Client({
  host: process.env.PGHOST ?? 'db',
  port: Number(process.env.PGPORT ?? 5432),
  user: 'postgres',
  database: process.env.PGDATABASE ?? 'docka',
  password: process.env.POSTGRES_PASSWORD,
});
await db.connect();
try {
  const hash = await argon2.hash(pwd, { type: argon2.argon2id });
  const r = await db.query(
    `UPDATE users SET password_hash = $1, password_changed_at = now(), failed_attempts = 0, locked_until = NULL
      WHERE email LIKE '%@docka.dev' AND email <> 'bloqueio@docka.dev'`,
    [hash],
  );
  console.log(`senha de demonstração aplicada a ${r.rowCount} usuários`);
} finally {
  await db.end();
}
