#!/bin/sh
# Cópia do banco e dos arquivos enviados, guardando os últimos 14 dias. Rode na pasta deploy/:
#   ./backup.sh            (ou no cron: 30 4 * * * cd /caminho/docka/deploy && ./backup.sh)
set -eu
cd "$(dirname "$0")"
mkdir -p backups
stamp=$(date +%Y%m%d-%H%M)
docker compose exec -T db pg_dump -U postgres -d docka -Fc > "backups/docka-$stamp.dump"
docker compose exec -T api tar -C /data -czf - storage > "backups/storage-$stamp.tar.gz"
find backups -type f -mtime +14 -delete
echo "backup: backups/docka-$stamp.dump e backups/storage-$stamp.tar.gz"
