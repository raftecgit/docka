/**
 * Carrega apps/api/.env (se existir) antes de qualquer outro módulo ler process.env.
 * Variáveis já definidas no ambiente (ex.: no PM2 ou no systemd) têm prioridade.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const file = resolve(__dirname, '..', '.env');
if (existsSync(file)) process.loadEnvFile(file);
