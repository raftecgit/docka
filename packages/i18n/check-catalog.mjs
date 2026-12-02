// Confere se cada cadastro genérico (packages/shared/src/catalog.ts) tem todos os textos nos 3 idiomas.
import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { CATALOGS } = require('@docka/shared');
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, p + k + '.') : [[p + k, v]]));
let missing = 0;
for (const loc of ['pt-BR', 'es', 'en']) {
  const keys = new Set(flat(JSON.parse(fs.readFileSync(`messages/${loc}.json`))).map(([k]) => k));
  const need = (k) => { if (!keys.has(k)) { missing++; console.log(`${loc}: falta ${k}`); } };
  for (const def of Object.values(CATALOGS)) {
    need(`catalog.${def.key}.title`); need(`catalog.${def.key}.subtitle`);
    if (def.managePermission) need(`catalog.${def.key}.new`);
    if (def.tabs?.named) for (const n of def.tabs.named) need(`catalog.${def.key}.tabs.${n}`);
    for (const f of def.fields) {
      need(`catalog.${def.key}.fields.${f.name}`);
      if (f.hint) need(`catalog.${def.key}.hints.${f.name}`);
      if (f.options && f.enumKey) for (const o of f.options) need(`enums.${f.enumKey}.${o}`);
    }
  }
}
if (missing) { console.error(`${missing} textos faltando`); process.exit(1); }
console.log('cadastros genéricos: todos os textos presentes nos 3 idiomas');
