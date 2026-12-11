import { z } from 'zod';

/**
 * Ro-Ro R6: mesa da cegonha. O agendamento é do SAV (Veículos – descarga/carga) com a lista de VINs;
 * aqui fica a conferência de cada VIN no gate, a assinatura do motorista, o handover e o Transit Pass.
 */

export const CARRIER_CHECKS = ['ok', 'damage', 'refused'] as const;
export type CarrierCheck = (typeof CARRIER_CHECKS)[number];
/** Operação do SAV que é de veículos num terminal de veículos. */
export const RORO_OPERATION_CODES = ['VEHICLE_IN', 'VEHICLE_OUT'] as const;

export const carrierCheckSchema = z
  .object({
    result: z.enum(CARRIER_CHECKS, { errorMap: () => ({ message: 'validation.required' }) }),
    note: z
      .string()
      .trim()
      .max(300, 'validation.tooLong')
      .optional()
      .nullable()
      .transform((v) => v || null),
  })
  .superRefine((v, ctx) => {
    if (v.result !== 'ok' && !v.note) ctx.addIssue({ code: 'custom', path: ['note'], message: 'roro.carrier.errors.noteRequired' });
  });
export const carrierListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
});

export interface CarrierVisitRow {
  id: string;
  reference: string;
  direction: 'in' | 'out';
  status: string;
  visitStatus: string | null;
  startsAt: string;
  endsAt: string;
  carrier: string;
  driver: string | null;
  plate: string | null;
  trailerPlate: string | null;
  vins: number;
  checked: number;
  handoverAt: string | null;
}
export interface CarrierItem {
  itemId: string;
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  color: string | null;
  vehicleStatus: string;
  position: string | null;
  key: string | null;
  holds: string[];
  troubles: string[];
  itemStatus: 'pending' | 'done' | 'damaged' | 'refused';
  gateCheck: 'ok' | 'damage' | null;
  gateNote: string | null;
  checkedAt: string | null;
  checkedBy: string | null;
}
export interface CarrierVisit extends CarrierVisitRow {
  carrierDoc: string | null;
  driverDoc: string | null;
  items: CarrierItem[];
  handoverSigner: string | null;
  handoverDoc: string | null;
  keyReceipt: { id: string; number: string } | null;
  /** o que a mesa pode fazer agora */
  canCheck: boolean;
  canHandover: boolean;
}
export interface TransitPass {
  reference: string;
  facility: string;
  carrier: string;
  driver: string | null;
  plate: string | null;
  issuedAt: string;
  vehicles: { vin: string; make: string | null; model: string | null; color: string | null; vessel: string | null; bl: string | null; qr: string }[];
}
