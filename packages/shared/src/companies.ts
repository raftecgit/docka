import { z } from 'zod';
import { isValidCnpj, onlyDigits } from './cnpj';

export const LOCALES = ['pt-BR', 'es', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export const COMPANY_TYPES = [
  'trucking',
  'shipping_line',
  'customs_broker',
  'cargo_owner',
  'freight_forwarder',
  'rail_operator',
  'logistics_operator',
  'bonded_terminal',
  'authority',
] as const;
export type CompanyType = (typeof COMPANY_TYPES)[number];

/** Valores aceitos pela coluna companies.status (migração 001). "suspended" aparece na tela como "Inativa". */
export const COMPANY_STATUSES = ['pending', 'active', 'suspended', 'blocked'] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

export const STATUS_FILTERS = ['active', 'inactive', 'all'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

/**
 * As mensagens de erro são CHAVES dos catálogos (ex.: "validation.required").
 * A tela e a API traduzem para o idioma de quem está usando.
 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

export const companyInputSchema = z
  .object({
    companyType: z.enum(COMPANY_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
    legalName: z.string().trim().min(1, 'validation.required').max(200, 'validation.tooLong'),
    tradeName: optionalText(120),
    cnpj: z
      .string()
      .transform(onlyDigits)
      .refine((v) => v.length > 0, 'validation.required')
      .refine((v) => v.length === 0 || isValidCnpj(v), 'registry.taxIdInvalid'),
    status: z.enum(COMPANY_STATUSES).optional(),
    stateRegistration: optionalText(30),
    rntrc: optionalText(20),
    scacCode: optionalText(10),
    email: z
      .string()
      .trim()
      .max(160, 'validation.tooLong')
      .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'validation.email')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    phone: optionalText(30),
    addressLine: optionalText(200),
    addressNumber: optionalText(20),
    district: optionalText(80),
    city: optionalText(80),
    uf: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => v === '' || /^[A-Z]{2}$/.test(v), 'validation.uf')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    postalCode: z
      .string()
      .transform(onlyDigits)
      .refine((v) => v === '' || v.length === 8, 'validation.required')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    locale: z.enum(LOCALES).optional(),
  })
  .strict();

export const companyUpdateSchema = companyInputSchema.partial();

export type CompanyInput = z.input<typeof companyInputSchema>;
export type CompanyUpdate = z.input<typeof companyUpdateSchema>;

export const contactInputSchema = z
  .object({
    name: z.string().trim().min(1, 'validation.required').max(120, 'validation.tooLong'),
    role: optionalText(60),
    email: z
      .string()
      .trim()
      .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'validation.email')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    phone: optionalText(30),
    receivesAlerts: z.boolean().optional(),
    isPrimary: z.boolean().optional(),
    locale: z.enum(LOCALES).nullable().optional(),
  })
  .strict();
export type ContactInput = z.input<typeof contactInputSchema>;

export interface Company {
  id: string;
  companyType: CompanyType;
  legalName: string;
  tradeName: string | null;
  cnpj: string;
  status: CompanyStatus;
  stateRegistration: string | null;
  rntrc: string | null;
  scacCode: string | null;
  email: string | null;
  phone: string | null;
  addressLine: string | null;
  addressNumber: string | null;
  district: string | null;
  city: string | null;
  uf: string | null;
  postalCode: string | null;
  locale: Locale;
  createdAt: string;
  updatedAt: string;
}

export interface Contact {
  id: string;
  companyId: string;
  name: string;
  role: string | null;
  email: string | null;
  phone: string | null;
  receivesAlerts: boolean;
  isPrimary: boolean;
  locale: Locale | null;
}

export interface CompanyDetail extends Company {
  contacts: Contact[];
}

export interface CompanyPage {
  items: Company[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<StatusFilter, number>;
}

export interface HistoryEntry {
  id: number;
  at: string;
  action: 'insert' | 'update' | 'delete';
  /** company, contact, driver, document, vehicle, trailer, certificate… */
  entity: string;
  actorName: string | null;
  changes: { field: string; before: unknown; after: unknown }[];
}

/** Formato padrão de erro da API. `code` e os valores de `fields` são chaves dos catálogos. */
export interface ApiError {
  code: string;
  message: string;
  fields?: Record<string, string>;
  /** Dados extras do erro (ex.: as checagens que impediram o agendamento). */
  details?: unknown;
}
