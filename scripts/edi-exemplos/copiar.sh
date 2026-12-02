#!/usr/bin/env bash
# Copia os arquivos EDI de exemplo para as pastas de entrada dos parceiros do seed
# (Linha Azul e Atlântico Sul). Depois, na tela Integrações, clique em "Buscar arquivos agora".
# Uso: bash scripts/edi-exemplos/copiar.sh   (a partir da pasta do Docka)
set -e
cd "$(dirname "$0")/../.."
BASE="${EDI_DIR:-${STORAGE_DIR:-apps/api/storage}/edi-troca}/11111111-1111-1111-1111-111111111111"
mkdir -p "$BASE/linha-azul/entrada" "$BASE/linha-azul/saida" "$BASE/atlantico-sul/entrada" "$BASE/atlantico-sul/saida"
cp scripts/edi-exemplos/COPARN_LAZ_*.edi "$BASE/linha-azul/entrada/"
cp scripts/edi-exemplos/COPARN_ATS_*.edi "$BASE/atlantico-sul/entrada/"
echo "Arquivos copiados para $BASE"
ls -1 "$BASE"/*/entrada
