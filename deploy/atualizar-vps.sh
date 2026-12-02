#!/usr/bin/env bash
# =====================================================================
#  Atualiza o Docka na VPS (Docker).
#
#  Com o repositório do GitHub (normal):
#    cd /docker/docka && ./deploy/atualizar-vps.sh
#  Com um docka.zip (se um dia precisar):
#    unzip -p /docker/docka.zip docka/deploy/atualizar-vps.sh > /tmp/atualizar-docka.sh
#    bash /tmp/atualizar-docka.sh /docker/docka.zip
#
#  Baixa a versão nova, mantém o .env e o docker-compose.override.yml (domínio pelo Traefik),
#  acrescenta ao .env as configurações novas, reconstrói e sobe. O banco e os arquivos ficam nos
#  volumes do Docker; o "setup" aplica só as migrações novas.
# =====================================================================
set -euo pipefail

ZIP="${1:-}"
APP="$(cd "$(dirname "$0")/.." && pwd)"

if [ -n "$ZIP" ]; then
  [ -f "$ZIP" ] || { echo "Não achei $ZIP"; exit 1; }
  BASE="$(dirname "$ZIP")"
  APP="$BASE/docka"
  OLD="$BASE/docka-anterior"
  [ -f "$APP/deploy/.env" ] || { echo "Não achei $APP/deploy/.env (instalação atual)."; exit 1; }
  echo "1/3 abrindo a versão nova (a atual fica em $OLD)"
  rm -rf "$OLD"
  mv "$APP" "$OLD"
  unzip -q "$ZIP" -d "$BASE"
  cp "$OLD/deploy/.env" "$APP/deploy/.env"
  [ -f "$OLD/deploy/docker-compose.override.yml" ] && cp "$OLD/deploy/docker-compose.override.yml" "$APP/deploy/"
  [ -d "$OLD/deploy/backups" ] && cp -r "$OLD/deploy/backups" "$APP/deploy/"
else
  [ -d "$APP/.git" ] || { echo "Esta pasta não veio do GitHub. Passe o zip: bash $0 /docker/docka.zip"; exit 1; }
  [ -f "$APP/deploy/.env" ] || { echo "Não achei $APP/deploy/.env."; exit 1; }
  echo "1/3 baixando a versão nova do GitHub"
  git -C "$APP" pull --ff-only
  git -C "$APP" log -1 --format='   versão: %h – %s (%cd)' --date=format:'%d/%m/%Y %H:%M'
fi

echo "2/3 conferindo a configuração"
# variáveis novas que ainda não estão no .env: entram com o valor do exemplo
while IFS= read -r line; do
  key="${line%%=*}"
  case "$line" in ''|'#'*) continue ;; esac
  grep -q "^${key}=" "$APP/deploy/.env" || { echo "$line" >> "$APP/deploy/.env"; echo "   nova configuração no .env: $key"; }
done < "$APP/deploy/.env.example"

echo "3/3 reconstruindo e subindo (alguns minutos)"
cd "$APP/deploy"
docker compose up -d --build
echo "   aguardando o setup (migrações e dados de demonstração)…"
docker compose logs -f setup 2>/dev/null | sed -n '/pronto:/q;p' || true
docker compose ps
echo
echo "Pronto."
