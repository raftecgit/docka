import { z } from 'zod';

export const FACILITY_TYPES = [
  'container_terminal', 'container_depot', 'breakbulk_terminal', 'bonded_warehouse', 'port_rail_terminal',
  'liquid_bulk_terminal', 'dry_bulk_terminal', 'roro_terminal', 'multipurpose_terminal',
] as const;
export type FacilityType = (typeof FACILITY_TYPES)[number];

/** Fusos usados nos países do Mercosul (a operação, as janelas e os relatórios seguem o fuso da instalação). */
export const TIMEZONES = [
  'America/Sao_Paulo', 'America/Bahia', 'America/Fortaleza', 'America/Recife', 'America/Belem', 'America/Manaus',
  'America/Cuiaba', 'America/Porto_Velho', 'America/Rio_Branco', 'America/Noronha',
  'America/Argentina/Buenos_Aires', 'America/Montevideo', 'America/Asuncion', 'America/Santiago', 'America/La_Paz', 'America/Lima',
] as const;

export const facilityInputSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .min(2, 'validation.required')
      .max(12, 'validation.tooLong')
      .regex(/^[A-Z0-9_-]+$/, 'facilities.codeFormat'),
    name: z.string().trim().min(3, 'validation.required').max(120, 'validation.tooLong'),
    facilityType: z.enum(FACILITY_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
    customsCode: z
      .string()
      .trim()
      .max(20, 'validation.tooLong')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    address: z
      .string()
      .trim()
      .max(300, 'validation.tooLong')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    timezone: z.enum(TIMEZONES).default('America/Sao_Paulo'),
    active: z.boolean().default(true),
  })
  .strict();
export const facilityUpdateSchema = facilityInputSchema.partial().strict();
export type FacilityInput = z.input<typeof facilityInputSchema>;

export interface Facility {
  id: string;
  code: string;
  name: string;
  facilityType: FacilityType;
  customsCode: string | null;
  address: string | null;
  timezone: string;
  active: boolean;
  userCount: number;
  createdAt: string;
}
