#!/usr/bin/env bash
# =====================================================================
#  Atualiza o Docka no seu computador.
#
#  Com o repositório do GitHub (normal):
#    cd ~/docka && ./scripts/atualizar-local.sh
#  Com um docka.zip (se um dia precisar):
#    unzip -p ~/Downloads/docka.zip docka/scripts/atualizar-local.sh > /tmp/atualizar-docka.sh
#    bash /tmp/atualizar-docka.sh ~/Downloads/docka.zip
#
#  O que faz:
#   1. para a API e a web do Docka (não mexe em outras aplicações);
#   2. baixa a versão nova (git pull) — ou, com zip, guarda a atual em ~/docka-anterior e abre a nova;
#   3. garante as configurações (.env, .env.local) e os arquivos enviados (storage);
#   4. aplica só as migrações que faltam (lembra quais já rodaram) e renova os dados de demonstração;
#   5. instala pacotes, compila e sobe API e web em segundo plano (logs em ~/docka/logs).
# =====================================================================
set -euo pipefail

ZIP="${1:-}"
APP="${DOCKA_DIR:-$HOME/docka}"
OLD="$HOME/docka-anterior"
DB="${DOCKA_DB:-docka}"
# outro servidor/porta do PostgreSQL? ex.: DOCKA_PSQL_ARGS="-h /tmp -p 5544"
read -r -a PSQL_ARGS <<< "${DOCKA_PSQL_ARGS:-}"
psql_pg() { sudo -u postgres env PGOPTIONS='-c client_min_messages=warning' psql "${PSQL_ARGS[@]}" -d "$DB" -X -q "$@"; }

[ -d "$APP" ] || { echo "Não achei a pasta $APP (instalação atual)."; exit 1; }
if [ -z "$ZIP" ] && [ ! -d "$APP/.git" ]; then
  echo "A pasta $APP não veio do GitHub. Passe o zip: bash $0 ~/Downloads/docka.zip"
  exit 1
fi
[ -z "$ZIP" ] || [ -f "$ZIP" ] || { echo "Não achei o arquivo $ZIP."; exit 1; }
echo "Vou pedir a senha do sudo para falar com o PostgreSQL."
sudo -v

echo "1/5 parando a API e a web do Docka"
pkill -f "apps/api/dist/main.js" 2>/dev/null || true
pkill -f "dist/main.js" -U "$(id -u)" 2>/dev/null || true
pkill -f "next start -p 3100" 2>/dev/null || true
pkill -f "next-server" -U "$(id -u)" 2>/dev/null || true
sleep 1

if [ -z "$ZIP" ]; then
  echo "2/5 baixando a versão nova do GitHub"
  git -C "$APP" pull --ff-only
  git -C "$APP" log -1 --format='   versão: %h – %s (%cd)' --date=format:'%d/%m/%Y %H:%M'
else
  echo "2/5 abrindo a versão nova (a atual fica em $OLD)"
  rm -rf "$OLD"
  mv "$APP" "$OLD"
  unzip -q "$ZIP" -d "$(dirname "$APP")"
  [ -d "$APP" ] || { echo "O zip não tem a pasta docka/. Voltando a versão anterior."; mv "$OLD" "$APP"; exit 1; }
  cp "$OLD/apps/api/.env" "$APP/apps/api/.env"
  [ -f "$OLD/apps/web/.env.local" ] && cp "$OLD/apps/web/.env.local" "$APP/apps/web/.env.local"
  [ -d "$OLD/apps/api/storage" ] && cp -r "$OLD/apps/api/storage" "$APP/apps/api/"
fi

echo "3/5 conferindo configurações"
[ -f "$APP/apps/api/.env" ] || { echo "Falta $APP/apps/api/.env (copie de apps/api/.env.example e ajuste)."; exit 1; }
[ -f "$APP/apps/web/.env.local" ] || cp "$APP/apps/web/.env.example" "$APP/apps/web/.env.local"
# no computador de desenvolvimento o código do app do motorista aparece na tela (não há SMS)
grep -q '^DRIVER_CODE_ON_SCREEN=' "$APP/apps/api/.env" || echo 'DRIVER_CODE_ON_SCREEN=true' >> "$APP/apps/api/.env"

echo "4/5 banco: migrações que faltam e dados de demonstração"
cd "$APP"
psql_pg -c "CREATE TABLE IF NOT EXISTS public.deploy_migrations (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
# primeira vez com o controle: o banco já existe, então as migrações básicas (001–005) já estão nele
if [ -z "$(psql_pg -tA -c "SELECT 1 FROM public.deploy_migrations LIMIT 1")" ] && [ -n "$(psql_pg -tA -c "SELECT to_regclass('public.users')")" ]; then
  for n in 001 002 003 004 005; do
    f=$(ls db/${n}_*.sql | head -1)
    psql_pg -c "INSERT INTO public.deploy_migrations (file) VALUES ('$(basename "$f")') ON CONFLICT DO NOTHING"
  done
fi
for f in db/0*.sql; do
  name=$(basename "$f")
  [ -n "$(psql_pg -tA -c "SELECT 1 FROM public.deploy_migrations WHERE file = '$name'")" ] && continue
  if out=$(psql_pg -v ON_ERROR_STOP=1 < "$f" 2>&1 >/dev/null); then
    echo "   migração $name aplicada"
  elif echo "$out" | grep -q "já foi aplicada"; then
    echo "   migração $name já estava no banco"
  else
    echo "$out"
    echo "A migração $name falhou."
    exit 1
  fi
  psql_pg -c "INSERT INTO public.deploy_migrations (file) VALUES ('$name') ON CONFLICT DO NOTHING"
done
psql_pg -v ON_ERROR_STOP=1 < scripts/dev-seed.sql >/dev/null
echo "   dados de demonstração renovados"

echo "5/5 instalando, compilando e subindo (leva alguns minutos)"
npm install --no-audit --no-fund >/dev/null
npm run build >/tmp/docka-build.log 2>&1 || { tail -30 /tmp/docka-build.log; echo "A compilação falhou (log completo em /tmp/docka-build.log)."; exit 1; }
mkdir -p logs
nohup npm run start -w @docka/api > logs/api.log 2>&1 &
nohup npm run start -w @docka/web > logs/web.log 2>&1 &
sleep 8
if curl -fsS http://localhost:3001/api/health >/dev/null 2>&1; then echo "   API no ar"; else echo "   A API não respondeu ainda: veja tail -f $APP/logs/api.log"; fi
echo
echo "Pronto. Abra http://localhost:3100 (app do motorista: http://localhost:3100/motorista)."
echo "Logs: tail -f $APP/logs/api.log $APP/logs/web.log"
