import { z } from 'zod';
import type { RoroVehicleRow, RoroTrouble } from './roro';

/**
 * Ro-Ro R3: pátio (busca, situação e mapa), custódia das chaves e ocorrências operacionais (trouble).
 * Ocorrência é diferente da exceção de identidade do manifesto (R2): o veículo é o certo, mas não anda normalmente.
 */

export const TROUBLE_KINDS = ['wont_start', 'flat_tyre', 'no_key', 'damaged', 'other'] as const;
export type TroubleKind = (typeof TROUBLE_KINDS)[number];
export const KEY_PARTY_KINDS = ['driver', 'workshop', 'carrier', 'vessel', 'other'] as const;
export type KeyPartyKind = (typeof KEY_PARTY_KINDS)[number];
/** Situação no pátio (filtro rápido). */
export const YARD_FLAGS = ['allocated', 'no_position', 'duplicate', 'trouble', 'ready'] as const;
export type YardFlag = (typeof YARD_FLAGS)[number];

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .optional()
    .nullable()
    .transform((v) => v || null);
const optInt = (min: number, max: number) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.'))))
    .refine((v) => v == null || (Number.isInteger(v) && v >= min && v <= max), 'validation.range');
const optUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => v || null);

export const yardSearchSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  q: optText(40),
  unitId: optUuid, // parque, zona, bloco ou faixa
  pod: optText(5),
  flag: z.enum(YARD_FLAGS).optional().or(z.literal('')).transform((v) => v || null),
  page: z.coerce.number().int().min(1).default(1),
});
export type YardSearchQuery = z.infer<typeof yardSearchSchema>;

/** Achar o veículo pelo que o operador leu: VIN, últimos dígitos, código alternativo, placa ou identificador provisório. */
export const findVehicleSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  read: z.string().trim().min(3, 'roro.ramp.errors.readShort').max(120, 'validation.tooLong'),
});

export const keyBoxSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, 'roro.errors.code')),
  name: optText(80),
  slots: z.coerce.number({ invalid_type_error: 'validation.number' }).int('validation.number').min(1, 'validation.range').max(2000, 'validation.range'),
});
export const keyBoxUpdateSchema = z.object({
  name: optText(80),
  slots: z.coerce.number().int('validation.number').min(1, 'validation.range').max(2000, 'validation.range').optional(),
  active: z.boolean().optional(),
});
/** Guardar a chave no claviculário (recebida do navio, da cegonha, do motorista ou devolvida). Sem posição: a próxima livre. */
export const keyStoreSchema = z.object({
  boxId: z.string().uuid('validation.required'),
  slot: optInt(1, 2000),
  keyCount: optInt(1, 9),
  keyTag: optText(30),
  fromParty: optText(80),
});
export const keyHandoverSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  vehicleIds: z.array(z.string().uuid()).min(1, 'roro.keys.errors.noVehicles').max(200, 'validation.range'),
  partyKind: z.enum(KEY_PARTY_KINDS, { errorMap: () => ({ message: 'validation.required' }) }),
  partyName: z.string().trim().min(3, 'validation.required').max(80, 'validation.tooLong'),
  partyDoc: optText(30),
  plate: optText(10),
  notes: optText(300),
});
export const keyMissingSchema = z.object({ notes: optText(300) });

export const troubleSchema = z.object({
  kind: z.enum(TROUBLE_KINDS, { errorMap: () => ({ message: 'validation.required' }) }),
  notes: optText(300),
});
export const troubleResolveSchema = z.object({
  resolution: z.string().trim().min(3, 'validation.required').max(300, 'validation.tooLong'),
});
export const troubleListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  kind: z.enum(TROUBLE_KINDS).optional().or(z.literal('')).transform((v) => v || null),
  visitId: optUuid,
});

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export interface YardSearchRow extends RoroVehicleRow {
  laneId: string | null;
  slot: number | null;
  gps: { lat: number; lng: number } | null;
  plate: string | null;
  flags: YardFlag[];
  troubles: TroubleKind[];
  /** com quem divide a mesma posição da faixa */
  duplicateOf: string[];
  key: string | null;
}
export interface YardSearchResult {
  rows: YardSearchRow[];
  total: number;
  counts: Record<YardFlag, number>;
}
export interface FoundVehicle {
  id: string;
  vin: string;
  make: string | null;
  model: string | null;
  color: string | null;
  status: string;
  position: string | null;
  laneId: string | null;
  slot: number | null;
  pod: string | null;
  holds: string[];
  troubles: TroubleKind[];
  key: string | null;
}
export interface KeyBox {
  id: string;
  code: string;
  name: string | null;
  slots: number;
  used: number;
  active: boolean;
}
export interface KeyBoxView extends KeyBox {
  places: { slot: number; vehicle: { id: string; vin: string; make: string | null; model: string | null; keyCount: number | null; keyTag: string | null } | null }[];
}
export interface KeyVehicleRow {
  id: string;
  vin: string;
  make: string | null;
  model: string | null;
  status: string;
  position: string | null;
  keyTag: string | null;
  keyCount: number | null;
  noKey: boolean;
  box: string | null;
  slot: number | null;
  holder: string | null;
  holderKind: KeyPartyKind | null;
  outAt: string | null;
  holds: string[];
  /** onde a chave está, como o relatório mostra */
  place: 'box' | 'out' | 'none' | 'unknown';
}
export interface KeyReceiptRow {
  id: string;
  number: string;
  partyKind: KeyPartyKind;
  partyName: string;
  partyDoc: string | null;
  plate: string | null;
  notes: string | null;
  createdAt: string;
  createdBy: string | null;
  vehicles: number;
}
export interface TroubleRow extends RoroTrouble {
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  status: string;
  position: string | null;
  vessel: string | null;
}
