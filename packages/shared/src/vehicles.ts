import { z } from 'zod';
import { onlyDigits } from './cnpj';
import { isValidPlate, isValidRenavam, normalizePlate } from './br-docs';

export const VEHICLE_KINDS = ['vehicle', 'trailer'] as const;
export const VEHICLE_TYPES = ['tractor', 'truck', 'van'] as const;
export const TRAILER_TYPES = [
  'chassis_20', 'chassis_40', 'extendable', 'flatbed', 'sider', 'bitrem', 'tank',
  'grain_hopper', 'grain_bulk', 'car_carrier', 'lowboy', 'other',
] as const;
export const VEHICLE_STATUSES = ['active', 'blocked'] as const;
export const VEHICLE_FILTERS = ['active', 'blocked', 'expiring', 'all'] as const;
export const CERT_TYPES = ['CRLV', 'ANTT', 'CIPP', 'CIV', 'TACHOGRAPH', 'OTHER'] as const;

export type VehicleKind = (typeof VEHICLE_KINDS)[number];
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];
export type VehicleFilter = (typeof VEHICLE_FILTERS)[number];
export type CertType = (typeof CERT_TYPES)[number];

const plate = z
  .string()
  .transform(normalizePlate)
  .refine((v) => v.length > 0, 'validation.required')
  .refine((v) => v.length === 0 || isValidPlate(v), 'validation.plate');
const renavam = z
  .string()
  .transform(onlyDigits)
  .refine((v) => v === '' || isValidRenavam(v), 'validation.renavam')
  .transform((v) => (v === '' ? null : v.padStart(11, '0')))
  .nullable()
  .optional();
const companyId = z
  .union([z.string().uuid(), z.literal('')])
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const vehicleBase = z.object({
  kind: z.enum(VEHICLE_KINDS),
  plate,
  type: z.string().min(1, 'validation.required'),
  renavam,
  companyId,
  status: z.enum(VEHICLE_STATUSES).optional(),
});

const typeCheck = (d: { kind?: VehicleKind; type?: string }, ctx: z.RefinementCtx) => {
  if (d.type === undefined || d.kind === undefined) return;
  const ok = d.kind === 'vehicle' ? (VEHICLE_TYPES as readonly string[]).includes(d.type) : (TRAILER_TYPES as readonly string[]).includes(d.type);
  if (!ok) ctx.addIssue({ code: 'custom', path: ['type'], message: 'validation.required' });
};

export const vehicleInputSchema = vehicleBase.strict().superRefine(typeCheck);
export const vehicleUpdateSchema = vehicleBase.omit({ kind: true }).partial().strict();
export type VehicleInput = z.input<typeof vehicleInputSchema>;
export type VehicleUpdate = z.input<typeof vehicleUpdateSchema>;

export const certificateMetaSchema = z
  .object({
    certType: z.enum(CERT_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
    number: z.string().trim().max(40, 'validation.tooLong').optional(),
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'),
  })
  .strict();

export interface Certificate {
  id: string;
  certType: CertType;
  number: string | null;
  validUntil: string;
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  createdAt: string;
}

export interface VehicleListItem {
  id: string;
  kind: VehicleKind;
  plate: string;
  type: string;
  renavam: string | null;
  companyId: string | null;
  companyName: string | null;
  status: VehicleStatus;
  /** Certificado que vence primeiro (para o alerta na lista). */
  nextExpiry: { certType: CertType; validUntil: string } | null;
  createdAt: string;
}

export interface VehicleDetail extends VehicleListItem {
  certificates: Certificate[];
}

export interface VehiclePage {
  items: VehicleListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<VehicleFilter, number>;
}
