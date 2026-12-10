import { z } from 'zod';
import { RORO_FLOWS, type RoroFlow, type RoroUnitType } from './roro';

/**
 * Motor de manifestos Ro-Ro (R1): o arquivo do armador/agente vira avisos de veículos.
 * Aceita CSV e XLSX em dois layouts de cabeçalho — A (Docka, em português) e B (inglês, como os
 * sistemas dos armadores) — e reconhece as colunas pelo nome, em qualquer ordem.
 */

export const MANIFEST_FIELDS = [
  'vin', 'tempId', 'make', 'model', 'color', 'plate', 'isUsed', 'unitType', 'lengthM', 'widthM', 'heightM', 'weightKg',
  'pol', 'via', 'pod', 'blBooking', 'consigneeTaxId', 'shipperTaxId', 'freeDays', 'plannedLane', 'keyTag', 'scanCode',
] as const;
export type ManifestField = (typeof MANIFEST_FIELDS)[number];

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^A-Z0-9]+/g, '');

/** Cabeçalhos aceitos por campo: layout A (português) e B (inglês). */
export const MANIFEST_HEADERS: Record<ManifestField, { A: string[]; B: string[] }> = {
  vin: { A: ['VIN', 'CHASSI', 'CHASSIS'], B: ['VIN', 'VINNO', 'VINNUMBER', 'CHASSISNO', 'CHASSISNUMBER'] },
  tempId: { A: ['SEMVIN'], B: ['NOVIN', 'TEMPID'] },
  make: { A: ['MARCA', 'FABRICANTE'], B: ['MAKE', 'BRAND', 'MANUFACTURER'] },
  model: { A: ['MODELO'], B: ['MODEL'] },
  color: { A: ['COR'], B: ['COLOR', 'COLOUR'] },
  plate: { A: ['PLACA'], B: ['PLATE', 'REG', 'REGISTRATION', 'LICENSEPLATE'] },
  isUsed: { A: ['USADO', 'NOVOUSADO', 'ESTADO'], B: ['USED', 'CONDITION', 'NEWUSED'] },
  unitType: { A: ['TIPO', 'TIPODEUNIDADE', 'TIPOUNIDADE'], B: ['TYPE', 'UNITTYPE', 'CARGOTYPE', 'VEHICLETYPE'] },
  lengthM: { A: ['COMPRIMENTO', 'COMPRIMENTOM'], B: ['LENGTH', 'LENGTHM', 'LEN'] },
  widthM: { A: ['LARGURA', 'LARGURAM'], B: ['WIDTH', 'WIDTHM'] },
  heightM: { A: ['ALTURA', 'ALTURAM'], B: ['HEIGHT', 'HEIGHTM'] },
  weightKg: { A: ['PESO', 'PESOKG'], B: ['WEIGHT', 'WEIGHTKG', 'GROSSWEIGHT'] },
  pol: { A: ['POL', 'PORTODEEMBARQUE', 'ORIGEM'], B: ['POL', 'PORTOFLOADING', 'LOADPORT'] },
  via: { A: ['VIA', 'TRANSBORDO', 'PORTODETRANSBORDO'], B: ['VIA', 'TSPORT', 'TRANSHIPMENTPORT', 'TRANSSHIPMENTPORT'] },
  pod: { A: ['POD', 'PORTODEDESCARGA', 'DESTINO'], B: ['POD', 'PORTOFDISCHARGE', 'DISCHARGEPORT'] },
  blBooking: { A: ['BL', 'BOOKING', 'BLBOOKING', 'CONHECIMENTO'], B: ['BL', 'BOOKING', 'BLNUMBER', 'BLBOOKING', 'BOOKINGNO'] },
  consigneeTaxId: { A: ['CONSIGNATARIO', 'CONSIGNATARIOCNPJ', 'CNPJCONSIGNATARIO', 'IMPORTADOR'], B: ['CONSIGNEE', 'CONSIGNEETAXID', 'CONSIGNEEID'] },
  shipperTaxId: { A: ['EMBARCADOR', 'EMBARCADORCNPJ', 'CNPJEMBARCADOR', 'EXPORTADOR'], B: ['SHIPPER', 'SHIPPERTAXID', 'SHIPPERID'] },
  freeDays: { A: ['FREEDAYS', 'DIASLIVRES'], B: ['FREEDAYS', 'FREETIME'] },
  plannedLane: { A: ['VAGAPLANEJADA', 'VAGA', 'FAIXAPLANEJADA', 'FAIXA'], B: ['PLANNEDSLOT', 'SLOT', 'LANE', 'PLANNEDLANE'] },
  keyTag: { A: ['KEYTAG', 'ETIQUETADACHAVE', 'CHAVE'], B: ['KEYTAG', 'KEY'] },
  scanCode: { A: ['PIN', 'PINVW', 'CODIGODEBARRAS', 'CODIGOLEITURA'], B: ['VWPIN', 'PIN', 'BARCODE', 'SCANCODE'] },
};

export type ManifestLayout = 'A' | 'B';
/** Qual coluna é qual. Sem a coluna do VIN o arquivo não serve. */
export function mapManifestHeader(header: string[]): { columns: Partial<Record<ManifestField, number>>; layout: ManifestLayout; unknown: string[] } | null {
  const columns: Partial<Record<ManifestField, number>> = {};
  let a = 0;
  let b = 0;
  const unknown: string[] = [];
  header.forEach((h, i) => {
    const n = norm(h);
    if (!n) return;
    const f = MANIFEST_FIELDS.find((k) => MANIFEST_HEADERS[k].A.includes(n) || MANIFEST_HEADERS[k].B.includes(n));
    if (!f) return void unknown.push(h.trim());
    if (columns[f] !== undefined) return;
    columns[f] = i;
    const inA = MANIFEST_HEADERS[f].A.includes(n);
    const inB = MANIFEST_HEADERS[f].B.includes(n);
    if (inA && !inB) a++;
    if (inB && !inA) b++;
  });
  if (columns.vin === undefined) return null;
  return { columns, layout: b > a ? 'B' : 'A', unknown };
}

const UNIT_ALIASES: Record<string, RoroUnitType> = {
  CAR: 'car', CARRO: 'car', AUTO: 'car', AUTOMOVEL: 'car', PASSENGER: 'car', PASSEIO: 'car', SEDAN: 'car', SUV: 'car', HATCH: 'car',
  VAN: 'van', FURGAO: 'van', MINIVAN: 'van',
  TRUCK: 'truck', CAMINHAO: 'truck', LORRY: 'truck', PICKUP: 'truck', PICAPE: 'truck',
  BUS: 'bus', ONIBUS: 'bus', COACH: 'bus', MICROONIBUS: 'bus',
  MAFI: 'mafi', ROLLTRAILER: 'mafi', ROLLTRAILERS: 'mafi', RT: 'mafi',
  STATIC: 'static', ESTATICA: 'static', BREAKBULK: 'static', CARGAESTATICA: 'static',
  HIGHHEAVY: 'high_heavy', HH: 'high_heavy', HEAVY: 'high_heavy', MAQUINA: 'high_heavy', MACHINERY: 'high_heavy', PESADO: 'high_heavy',
  AGRICOLA: 'high_heavy', CONSTRUCAO: 'high_heavy', TRACTOR: 'high_heavy', TRATOR: 'high_heavy',
};
export const unitTypeOf = (v: string): RoroUnitType | null => (v.trim() ? UNIT_ALIASES[norm(v)] ?? null : 'car');
const YES = ['S', 'SIM', 'Y', 'YES', 'X', '1', 'TRUE', 'USADO', 'USED'];
export const yesNo = (v: string) => YES.includes(norm(v));

/** Linha do arquivo já separada por campo (textos crus). */
export type ManifestRow = Partial<Record<ManifestField, string>>;
export function manifestRows(table: string[][], maxRows = 5000) {
  const headerAt = table.findIndex((r) => r.some((c) => c.trim()));
  if (headerAt < 0) return { error: 'roro.manifest.errors.empty' as const };
  const map = mapManifestHeader(table[headerAt]);
  if (!map) return { error: 'roro.manifest.errors.noVinColumn' as const };
  const rows: { line: number; row: ManifestRow }[] = [];
  for (let i = headerAt + 1; i < table.length; i++) {
    const r = table[i];
    if (!r.some((c) => (c ?? '').trim())) continue;
    const row: ManifestRow = {};
    for (const [f, idx] of Object.entries(map.columns)) row[f as ManifestField] = (r[idx as number] ?? '').trim();
    rows.push({ line: i + 1, row });
    if (rows.length > maxRows) return { error: 'roro.manifest.errors.tooMany' as const };
  }
  if (!rows.length) return { error: 'roro.manifest.errors.empty' as const };
  return { layout: map.layout, unknown: map.unknown, columns: Object.keys(map.columns) as ManifestField[], rows };
}

/** Modelo de arquivo (layout A) para baixar e preencher. */
export const MANIFEST_TEMPLATE_HEADER = [
  'VIN', 'SEM_VIN', 'MARCA', 'MODELO', 'COR', 'PLACA', 'USADO', 'TIPO', 'COMPRIMENTO', 'LARGURA', 'ALTURA', 'PESO_KG',
  'POL', 'VIA', 'POD', 'BL_BOOKING', 'CONSIGNATARIO_CNPJ', 'EMBARCADOR_CNPJ', 'FREE_DAYS', 'VAGA_PLANEJADA', 'KEY_TAG', 'PIN',
];

/* ------------------------------------------------------------------ */
/* Entradas e respostas                                                 */
/* ------------------------------------------------------------------ */

const optUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => v || null);
export const manifestInputSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  vesselVisitId: z.string().uuid('validation.required'),
  direction: z.enum(RORO_FLOWS, { errorMap: () => ({ message: 'validation.required' }) }),
  lineId: optUuid,
  consigneeId: optUuid,
  shipperId: optUuid,
  freeDays: z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === '' || v == null ? null : Number(v)))
    .refine((v) => v == null || (Number.isInteger(v) && v >= 0 && v <= 365), 'validation.range'),
  expectedAt: z.string().datetime({ offset: true }).optional().nullable().or(z.literal('').transform(() => null)),
  notes: z.string().trim().max(500, 'validation.tooLong').optional().nullable().transform((v) => v || null),
});
export type ManifestInput = z.infer<typeof manifestInputSchema>;
export const shortShippedSchema = z.object({
  vehicleIds: z.array(z.string().uuid()).min(1, 'roro.manifest.errors.noneSelected').max(5000),
  action: z.enum(['late', 'cancel']),
  reason: z.string().trim().max(300, 'validation.tooLong').optional().nullable(),
});

export type ManifestLineAction = 'create' | 'update' | 'unchanged' | 'error';
export interface ManifestLineResult {
  line: number;
  vin: string;
  action: ManifestLineAction;
  errors: { field: string; code: string }[];
  warnings: { field: string; code: string }[];
  changes?: string[];
}
export interface ManifestImportResult {
  id: string;
  dryRun: boolean;
  fileName: string;
  format: 'csv' | 'xlsx';
  layout: ManifestLayout;
  columns: string[];
  unknownColumns: string[];
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: number;
  applied: boolean;
  lines: ManifestLineResult[];
}
export interface RoroManifestRow {
  id: string;
  reference: string;
  vessel: string;
  visitRef: string;
  direction: RoroFlow;
  line: string | null;
  status: 'open' | 'closed';
  expectedAt: string | null;
  createdAt: string;
  closedAt: string | null;
  total: number;
  advised: number;
  arrived: number;
  shortShipped: number;
  cancelled: number;
}
export interface RoroManifest extends RoroManifestRow {
  facilityId: string;
  vesselVisitId: string;
  lineId: string | null;
  consignee: { id: string; name: string } | null;
  shipper: { id: string; name: string } | null;
  freeDays: number | null;
  notes: string | null;
  createdBy: string | null;
  closedBy: string | null;
  imports: { id: string; fileName: string; dryRun: boolean; total: number; created: number; updated: number; errors: number; at: string; by: string | null }[];
  byMake: { make: string; n: number }[];
  byPod: { pod: string; n: number }[];
}
export interface ShortShippedRow {
  id: string;
  vin: string;
  make: string | null;
  model: string | null;
  blBooking: string | null;
  pod: string | null;
  shortShippedAt: string | null;
  lateReceiptAt: string | null;
}
