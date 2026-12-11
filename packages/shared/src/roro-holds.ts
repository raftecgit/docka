import { z } from 'zod';
import { RELEASE_DOC_TYPES, VEHICLE_HOLD_TYPES, type VehicleHoldType } from './roro';

/**
 * Ro-Ro R5: painel de bloqueios por VIN. Aplicar e liberar em lote (cada um conferido pela permissão do tipo),
 * achar veículos por lista de VINs / BLs, exportar. Toda ação fica no histórico do veículo.
 */

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .optional()
    .nullable()
    .transform((v) => v || null);
const optUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => v || null);

export const holdListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  status: z.enum(['active', 'released', 'all']).default('active'),
  type: z.enum(VEHICLE_HOLD_TYPES).optional().or(z.literal('')).transform((v) => v || null),
  visitId: optUuid,
  flow: z.enum(['import', 'export', 'transshipment']).optional().or(z.literal('')).transform((v) => v || null),
  q: optText(60),
  page: z.coerce.number().int().min(1).default(1),
});
export type HoldListQuery = z.infer<typeof holdListSchema>;

export const holdResolveSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  text: z.string().max(20000, 'validation.tooLong'),
});
export const holdBulkApplySchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  vehicleIds: z.array(z.string().uuid()).min(1, 'roro.holds.errors.none').max(500, 'roro.holds.errors.tooMany'),
  holdType: z.enum(VEHICLE_HOLD_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
  reason: z.string().trim().min(3, 'validation.required').max(300, 'validation.tooLong'),
});
export const holdBulkReleaseSchema = z
  .object({
    facilityId: z.string().uuid('validation.required'),
    holdIds: z.array(z.string().uuid()).min(1, 'roro.holds.errors.none').max(500, 'roro.holds.errors.tooMany'),
    docType: z.enum(RELEASE_DOC_TYPES).optional().nullable().or(z.literal('')).transform((v) => v || null),
    docNumber: optText(40),
    notes: optText(300),
  })
  .superRefine((v, ctx) => {
    if (v.docType && !v.docNumber) ctx.addIssue({ code: 'custom', path: ['docNumber'], message: 'validation.required' });
    if (!v.docNumber && !v.notes) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'roro.holds.errors.justify' });
  });

export interface HoldRow {
  id: string;
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  bl: string | null;
  flow: string;
  vehicleStatus: string;
  vessel: string | null;
  type: VehicleHoldType;
  reason: string;
  source: string;
  appliedAt: string;
  appliedBy: string | null;
  releasedAt: string | null;
  releasedBy: string | null;
  docType: string | null;
  docNumber: string | null;
  notes: string | null;
}
export interface HoldTypeSummary {
  type: VehicleHoldType;
  active: number;
  oldestAt: string | null;
  appliedToday: number;
  releasedToday: number;
}
export interface HoldPanel {
  rows: HoldRow[];
  total: number;
  summary: HoldTypeSummary[];
}
export interface HoldResolveResult {
  found: { id: string; vin: string; bl: string | null; make: string | null; model: string | null; status: string; holds: VehicleHoldType[]; by: string }[];
  notFound: string[];
}
export interface HoldBulkResult {
  ok: { id: string; vin: string }[];
  failed: { vin: string; message: string }[];
}
