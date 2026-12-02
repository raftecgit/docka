#!/bin/sh
# Prepara o banco da demonstração: migrações novas, dados de exemplo e senhas dos usuários do banco
# (e, se houver DEMO_PASSWORD, a senha dos usuários de demonstração). Pode rodar quantas vezes quiser.
#   setup.sh           roda uma vez e termina
#   setup.sh --daily   espera até as 05:00 e roda de novo, todo dia
set -eu
cd "$(dirname "$0")/.."
: "${POSTGRES_PASSWORD:?}" "${API_DB_PASSWORD:?}" "${AUTH_DB_PASSWORD:?}"
export PGOPTIONS="-c client_min_messages=warning"
export PGHOST="${PGHOST:-db}" PGPORT="${PGPORT:-5432}" PGUSER=postgres PGDATABASE="${PGDATABASE:-docka}" PGPASSWORD="$POSTGRES_PASSWORD"

run_once() {
  # se houver DEMO_PASSWORD, confere antes de tudo (o seed volta as senhas para Docka@2026!)
  node deploy/set-demo-password.mjs --check
  until pg_isready -q; do sleep 2; done
  psql -q -v ON_ERROR_STOP=1 -c "CREATE TABLE IF NOT EXISTS public.deploy_migrations (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
  for f in db/0*.sql; do
    name=$(basename "$f")
    done_already=$(psql -tAq -c "SELECT 1 FROM public.deploy_migrations WHERE file = '$name'")
    if [ -z "$done_already" ]; then
      echo "migração $name"
      psql -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null
      psql -q -c "INSERT INTO public.deploy_migrations (file) VALUES ('$name')"
    fi
  done
  echo "dados de demonstração"
  psql -q -v ON_ERROR_STOP=1 -f scripts/dev-seed.sql >/dev/null
  # senhas dos usuários do banco (o seed cria com as senhas de desenvolvimento)
  psql -q -v ON_ERROR_STOP=1 -v api="$API_DB_PASSWORD" -v auth="$AUTH_DB_PASSWORD" <<'SQL'
ALTER ROLE api_user PASSWORD :'api';
ALTER ROLE auth_user PASSWORD :'auth';
SQL
  node deploy/set-demo-password.mjs
  echo "pronto: $(date '+%d/%m/%Y %H:%M')"
}

if [ "${1:-}" = "--daily" ]; then
  while true; do
    now=$(date +%s)
    next=$(date -d "tomorrow 05:00" +%s)
    [ "$(date +%H)" -lt 5 ] && next=$(date -d "today 05:00" +%s)
    echo "próxima atualização: $(date -d "@$next" '+%d/%m/%Y %H:%M')"
    sleep $((next - now))
    run_once || echo "falhou; tenta de novo amanhã"
  done
else
  run_once
fi
