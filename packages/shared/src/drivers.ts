import { z } from 'zod';
import { onlyDigits } from './cnpj';
import { isValidCnh, isValidCpf } from './br-docs';
import { LOCALES, type Locale } from './companies';

/** País (ISO de 2 letras). XX = outro país. */
export const NATIONALITIES = ['BR', 'AR', 'UY', 'PY', 'CL', 'BO', 'PE', 'XX'] as const;
export const ID_DOCUMENT_TYPES = ['CPF', 'DNI', 'CI', 'RUT', 'CRNM', 'PASSPORT', 'OTHER'] as const;
export const CNH_CATEGORIES = ['A', 'B', 'C', 'D', 'E', 'AB', 'AC', 'AD', 'AE'] as const;
/** Categorias que permitem dirigir caminhão (C) ou carreta/conjunto (E). */
export const TRUCK_CATEGORIES: readonly string[] = ['C', 'D', 'E', 'AC', 'AD', 'AE'];
export const DRIVER_STATUSES = ['active', 'suspended', 'blocked'] as const;
export const IDENTITY_STATUSES = ['pending', 'verified', 'rejected', 'expired'] as const;
export const DRIVER_FILTERS = ['pending', 'verified', 'rejected', 'expiring', 'all'] as const;
export const DRIVER_DOC_TYPES = ['cnh', 'foreign_license', 'id_document', 'mopp', 'aso', 'selfie', 'other'] as const;
export const REJECTION_REASONS = ['illegible', 'expired', 'data_mismatch', 'category_incompatible', 'selfie_mismatch', 'other'] as const;

export type DriverStatus = (typeof DRIVER_STATUSES)[number];
export type IdentityStatus = (typeof IDENTITY_STATUSES)[number];
export type DriverFilter = (typeof DRIVER_FILTERS)[number];
export type DriverDocType = (typeof DRIVER_DOC_TYPES)[number];
export type RejectionReason = (typeof REJECTION_REASONS)[number];

/** Arquivos aceitos nos documentos e certificados. */
export const UPLOAD_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date')
  .refine((v) => !Number.isNaN(Date.parse(v)), 'validation.date');
const optionalDate = z
  .union([isoDate, z.literal('')])
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const driverBase = z.object({
  fullName: z.string().trim().min(3, 'validation.required').max(160, 'validation.tooLong'),
  nationality: z.enum(NATIONALITIES).default('BR'),
  cpf: z
    .string()
    .transform(onlyDigits)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  idDocumentType: z.enum(ID_DOCUMENT_TYPES).default('CPF'),
  idDocumentNumber: text(30),
  birthDate: optionalDate,
  phone: z
    .string()
    .trim()
    .min(1, 'validation.required')
    .max(30, 'validation.tooLong')
    .refine((v) => onlyDigits(v).length >= 10, 'validation.phone'),
  locale: z.enum(LOCALES).default('pt-BR'),
  cnhNumber: z.string().trim().min(1, 'validation.required').max(20, 'validation.tooLong'),
  cnhCategory: z.enum(CNH_CATEGORIES, { errorMap: () => ({ message: 'validation.required' }) }),
  cnhExpiresOn: isoDate,
  licenseCountry: z.enum(NATIONALITIES).default('BR'),
  moppExpiresOn: optionalDate,
  status: z.enum(DRIVER_STATUSES).optional(),
  /** Transportadoras às quais o motorista presta serviço. */
  companyIds: z.array(z.string().uuid()).max(20).optional(),
});

type DriverShape = z.infer<typeof driverBase>;

/** Regras que dependem de mais de um campo (brasileiro × estrangeiro). */
function crossCheck(d: Partial<DriverShape>, ctx: z.RefinementCtx, partial: boolean) {
  const br = (d.nationality ?? 'BR') === 'BR';
  if (br && (!partial || d.cpf !== undefined || d.nationality !== undefined)) {
    if (!d.cpf) ctx.addIssue({ code: 'custom', path: ['cpf'], message: 'validation.required' });
    else if (!isValidCpf(d.cpf)) ctx.addIssue({ code: 'custom', path: ['cpf'], message: 'validation.cpf' });
  }
  if (!br && !partial && !d.idDocumentNumber) {
    ctx.addIssue({ code: 'custom', path: ['idDocumentNumber'], message: 'validation.required' });
  }
  if (d.cnhNumber !== undefined && (d.licenseCountry ?? 'BR') === 'BR' && !isValidCnh(d.cnhNumber)) {
    ctx.addIssue({ code: 'custom', path: ['cnhNumber'], message: 'validation.cnh' });
  }
}

/** Normaliza: brasileiro usa o CPF como documento de identidade. */
function normalize<T extends Partial<DriverShape>>(d: T): T {
  const out = { ...d };
  if (out.cnhNumber && (out.licenseCountry ?? 'BR') === 'BR') out.cnhNumber = onlyDigits(out.cnhNumber);
  if ((out.nationality ?? 'BR') === 'BR' && out.cpf) {
    out.idDocumentType = 'CPF';
    out.idDocumentNumber = out.cpf;
  } else if (out.nationality && out.nationality !== 'BR' && out.idDocumentType === 'CPF') {
    out.idDocumentType = 'OTHER';
  }
  return out;
}

export const driverInputSchema = driverBase
  .strict()
  .superRefine((d, ctx) => crossCheck(d, ctx, false))
  .transform(normalize);

export const driverUpdateSchema = driverBase
  .partial()
  .strict()
  .superRefine((d, ctx) => crossCheck(d, ctx, true))
  .transform(normalize);

export type DriverInput = z.input<typeof driverInputSchema>;
export type DriverUpdate = z.input<typeof driverUpdateSchema>;

export const documentMetaSchema = z
  .object({
    docType: z.enum(DRIVER_DOC_TYPES, { errorMap: () => ({ message: 'validation.required' }) }),
    expiresOn: optionalDate,
  })
  .strict();

export const reviewSchema = z
  .discriminatedUnion('decision', [
    z.object({ decision: z.literal('approve') }).strict(),
    z
      .object({
        decision: z.literal('reject'),
        reason: z.enum(REJECTION_REASONS, { errorMap: () => ({ message: 'validation.required' }) }),
        note: z.string().trim().max(500, 'validation.tooLong').optional(),
      })
      .strict(),
  ]);
export type ReviewInput = z.input<typeof reviewSchema>;

export interface DriverListItem {
  id: string;
  fullName: string;
  nationality: string;
  cpf: string | null;
  idDocumentType: string;
  idDocumentNumber: string;
  cnhNumber: string;
  cnhCategory: string | null;
  cnhExpiresOn: string;
  status: DriverStatus;
  identityStatus: IdentityStatus;
  pendingDocs: number;
  companies: { id: string; name: string }[];
}

export interface Driver extends DriverListItem {
  birthDate: string | null;
  phone: string;
  locale: Locale;
  licenseCountry: string;
  moppExpiresOn: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DriverDocument {
  id: string;
  docType: DriverDocType;
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  expiresOn: string | null;
  reviewStatus: 'pending' | 'approved' | 'rejected';
  rejectionReason: RejectionReason | null;
  rejectionNote: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  uploadedByName: string | null;
  createdAt: string;
  /** false = substituído por um envio mais novo do mesmo tipo. */
  current: boolean;
}

export interface DriverDetail extends Driver {
  documents: DriverDocument[];
}

export interface DriverPage {
  items: DriverListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<DriverFilter, number>;
}
