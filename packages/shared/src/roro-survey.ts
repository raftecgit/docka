import { z } from 'zod';

/**
 * Ro-Ro R4: vistoria de avarias e inspeção PDI. Cada vistoria é feita a partir de um modelo (por montadora e momento),
 * guarda as respostas como dados consultáveis e registra avarias pela estrutura AIAG/ECG (área · tipo · gravidade).
 */

export const INSPECTION_MOMENTS = ['discharge', 'yard', 'pdi', 'gate_in', 'gate_out', 'load'] as const;
export type InspectionMoment = (typeof INSPECTION_MOMENTS)[number];
export const INSPECTION_STATUSES = ['draft', 'submitted', 'approved'] as const;
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number];
export const ITEM_TYPES = ['okdamage', 'count', 'number', 'choice', 'text', 'yesno'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];
export const CASE_STATUSES = ['open', 'in_repair', 'closed'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const DAMAGE_CODE_KINDS = ['area', 'type', 'severity'] as const;
export type DamageCodeKind = (typeof DAMAGE_CODE_KINDS)[number];

/** Texto num idioma só ou nos três. */
export type Label = string | Record<string, string>;
export const labelOf = (l: Label | undefined, locale: string): string =>
  !l ? '' : typeof l === 'string' ? l : l[locale] ?? l['pt-BR'] ?? Object.values(l)[0] ?? '';

/** Gravidade sugerida pelo tamanho (cm), nas faixas da lista base. */
export function severityFromSize(cm: number | null | undefined): string | null {
  if (cm == null || !(cm > 0)) return null;
  if (cm <= 2.5) return '1';
  if (cm <= 7.5) return '2';
  if (cm <= 15) return '3';
  if (cm <= 30) return '4';
  return '5';
}

export interface TemplateItem {
  key: string;
  type: ItemType;
  label: Label;
  options?: { value: string; label: Label }[];
  min?: number;
  max?: number;
  unit?: string;
  required?: boolean;
  /** só aparece quando a resposta de outro item está entre estes valores */
  showIf?: { key: string; in: string[] };
}
export type Answer = string | number | boolean | null;

export function visibleItems(items: TemplateItem[], answers: Record<string, Answer>): TemplateItem[] {
  return items.filter((i) => !i.showIf || i.showIf.in.includes(String(answers[i.showIf.key] ?? '')));
}

/** Confere as respostas contra o modelo: {chave: código do erro}. Itens escondidos pela condição não contam. */
export function checkAnswers(items: TemplateItem[], answers: Record<string, Answer>): Record<string, string> {
  const errs: Record<string, string> = {};
  for (const i of visibleItems(items, answers)) {
    const v = answers[i.key];
    const empty = v === undefined || v === null || v === '';
    if (empty) {
      if (i.required !== false) errs[i.key] = 'validation.required';
      continue;
    }
    if (i.type === 'okdamage' && v !== 'ok' && v !== 'damage') errs[i.key] = 'validation.required';
    if (i.type === 'yesno' && typeof v !== 'boolean') errs[i.key] = 'validation.required';
    if (i.type === 'choice' && !i.options?.some((o) => o.value === v)) errs[i.key] = 'validation.required';
    if (i.type === 'count' || i.type === 'number') {
      const n = Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n) || (i.type === 'count' && !Number.isInteger(n))) errs[i.key] = 'validation.number';
      else if ((i.min != null && n < i.min) || (i.max != null && n > i.max)) errs[i.key] = 'validation.range';
    }
    if (i.type === 'text' && String(v).length > 300) errs[i.key] = 'validation.tooLong';
  }
  return errs;
}

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, 'validation.tooLong')
    .optional()
    .nullable()
    .transform((v) => v || null);
const labelSchema = z.union([z.string().trim().min(1, 'validation.required').max(120), z.record(z.string().trim().max(120))]);

export const templateItemSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{0,29}$/, 'roro.survey.errors.itemKey'),
  type: z.enum(ITEM_TYPES),
  label: labelSchema,
  options: z.array(z.object({ value: z.string().trim().min(1).max(30), label: labelSchema })).max(20).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  unit: z.string().trim().max(10).optional(),
  required: z.boolean().optional(),
  showIf: z.object({ key: z.string(), in: z.array(z.string()).min(1) }).optional(),
});
export const templateSchema = z
  .object({
    name: z.string().trim().min(3, 'validation.required').max(80, 'validation.tooLong'),
    make: optText(60),
    moments: z.array(z.enum(INSPECTION_MOMENTS)).default([]),
    items: z.array(templateItemSchema).min(1, 'roro.survey.errors.noItems').max(60, 'validation.range'),
    autoHold: z.boolean().default(true),
    active: z.boolean().default(true),
  })
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    t.items.forEach((i, n) => {
      if (seen.has(i.key)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'roro.survey.errors.itemKeyDup' });
      if (i.showIf && !seen.has(i.showIf.key)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'roro.survey.errors.showIfOrder' });
      if (i.type === 'choice' && !i.options?.length) ctx.addIssue({ code: 'custom', path: ['items'], message: 'roro.survey.errors.noOptions' });
      seen.add(i.key);
      void n;
    });
  });
export type InspectionTemplateInput = z.infer<typeof templateSchema>;

export const inspectionStartSchema = z.object({
  vehicleId: z.string().uuid('validation.required'),
  moment: z.enum(INSPECTION_MOMENTS, { errorMap: () => ({ message: 'validation.required' }) }),
  templateId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
});
export const answersSchema = z.object({
  answers: z.record(z.union([z.string().max(300), z.number(), z.boolean(), z.null()])),
});
export const inspectionDamageSchema = z.object({
  areaCode: z.string().trim().toUpperCase().min(1, 'validation.required').max(4),
  typeCode: z.string().trim().toUpperCase().min(1, 'validation.required').max(4),
  severityCode: z.string().trim().toUpperCase().max(4).optional().nullable().transform((v) => v || null),
  sizeCm: z
    .union([z.number(), z.string()])
    .optional()
    .nullable()
    .transform((v) => (v === '' || v == null ? null : Number(String(v).replace(',', '.'))))
    .refine((v) => v == null || (Number.isFinite(v) && v > 0 && v <= 9999), 'validation.range'),
  notes: optText(300),
});
export const submitSchema = z.object({
  driverName: optText(80),
  driverDoc: optText(30),
});
export const inspectionReviewSchema = z
  .object({ decision: z.enum(['approve', 'return']), notes: optText(300) })
  .superRefine((v, ctx) => {
    if (v.decision === 'return' && !v.notes) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'roro.survey.errors.returnNotes' });
  });
export const inspectionListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  status: z.enum(INSPECTION_STATUSES).optional().or(z.literal('')).transform((v) => v || null),
  moment: z.enum(INSPECTION_MOMENTS).optional().or(z.literal('')).transform((v) => v || null),
  q: optText(40),
  visitId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
  make: optText(60),
  vehicleId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
});
export const caseListSchema = z.object({
  facilityId: z.string().uuid('validation.required'),
  status: z.enum([...CASE_STATUSES, 'active', 'all']).default('active'),
  vehicleId: z.string().uuid().optional().or(z.literal('')).transform((v) => v || null),
});

export const caseSchema = z.object({
  vehicleId: z.string().uuid('validation.required'),
  description: z.string().trim().min(3, 'validation.required').max(300, 'validation.tooLong'),
  damageIds: z.array(z.string().uuid()).max(50).default([]),
});
export const partSchema = z.object({
  code: optText(30),
  description: z.string().trim().min(2, 'validation.required').max(120, 'validation.tooLong'),
  qty: z
    .union([z.number(), z.string()])
    .transform((v) => Number(String(v).replace(',', '.')))
    .refine((v) => Number.isFinite(v) && v > 0 && v <= 999, 'validation.range'),
});
export const caseUpdateSchema = z.object({
  repair: optText(1000),
  parts: z.array(partSchema).max(50).optional(),
  status: z.enum(CASE_STATUSES).optional(),
  releaseHold: z.boolean().optional(),
});
export const damageCodeSchema = z.object({
  kind: z.enum(DAMAGE_CODE_KINDS),
  code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{1,4}$/, 'roro.survey.errors.code')),
  label: z.record(z.string().trim().max(80)).refine((l) => Object.values(l).some((x) => x), 'validation.required'),
  active: z.boolean().default(true),
});

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export interface DamageCode {
  id: string;
  kind: DamageCodeKind;
  code: string;
  label: Record<string, string>;
  system: boolean;
  active: boolean;
}
export interface InspectionTemplate {
  id: string;
  name: string;
  make: string | null;
  moments: InspectionMoment[];
  items: TemplateItem[];
  autoHold: boolean;
  active: boolean;
  system: boolean;
}
export interface InspectionDamage {
  id: string;
  areaCode: string;
  typeCode: string;
  severityCode: string;
  sizeCm: number | null;
  notes: string | null;
  photos: { key: string; name: string }[];
  caseId: string | null;
  caseNumber: string | null;
  createdAt: string;
}
export interface InspectionRow {
  id: string;
  number: string;
  moment: InspectionMoment;
  status: InspectionStatus;
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  vessel: string | null;
  templateName: string;
  inspector: string | null;
  startedAt: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  damages: number;
}
export interface Inspection extends InspectionRow {
  items: TemplateItem[];
  answers: Record<string, Answer>;
  autoHold: boolean;
  reviewedBy: string | null;
  reviewNotes: string | null;
  returnedCount: number;
  inspectorSigned: boolean;
  driverName: string | null;
  driverDoc: string | null;
  driverSigned: boolean;
  holdApplied: boolean;
  damageList: InspectionDamage[];
  /** o usuário pode editar (rascunho dele ou de quem tem roro.review) */
  canEdit: boolean;
  canReview: boolean;
}
export interface DamageCase {
  id: string;
  number: string;
  status: CaseStatus;
  vehicleId: string;
  vin: string;
  make: string | null;
  model: string | null;
  position: string | null;
  description: string;
  repair: string | null;
  parts: { code: string | null; description: string; qty: number }[];
  damages: { id: string; areaCode: string; typeCode: string; severityCode: string; inspection: string }[];
  openedAt: string;
  openedBy: string | null;
  repairStartedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  releasedHold: boolean;
  damageHold: boolean;
}
export interface SurveyKpis {
  inspections: number;
  withDamage: number;
  damages: number;
  byMake: { make: string; inspections: number; withDamage: number; damages: number }[];
  byArea: { code: string; n: number }[];
  byType: { code: string; n: number }[];
  bySeverity: { code: string; n: number }[];
  openCases: number;
}
