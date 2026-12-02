import { z } from 'zod';

/** Política de senha, bloqueio e sessão do cliente (tabela security_policies). */
export const securityPolicySchema = z
  .object({
    passwordMinLength: z.number().int().min(8, 'validation.range').max(64, 'validation.range'),
    requireUpperLower: z.boolean(),
    requireDigit: z.boolean(),
    requireSymbol: z.boolean(),
    passwordHistoryCount: z.number().int().min(0, 'validation.range').max(24, 'validation.range'),
    passwordMaxAgeDays: z.number().int().min(30, 'validation.range').max(730, 'validation.range').nullable(),
    lockoutThreshold: z.number().int().min(3, 'validation.range').max(20, 'validation.range'),
    lockoutMinutes: z.number().int().min(1, 'validation.range').max(1440, 'validation.range'),
    sessionIdleMinutes: z.number().int().min(5, 'validation.range').max(480, 'validation.range'),
    sessionMaxHours: z.number().int().min(1, 'validation.range').max(24, 'validation.range'),
    rememberMeDays: z.number().int().min(1, 'validation.range').max(90, 'validation.range'),
    allowedIpRanges: z
      .array(z.string().trim().regex(/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/, 'validation.cidr'))
      .max(50)
      .nullable(),
  })
  .strict();
export type SecurityPolicy = z.infer<typeof securityPolicySchema> & { mfaRequired: boolean; updatedAt: string | null };

/** Faixas de valores aceitas (a tela mostra ao lado de cada campo). */
export const SECURITY_LIMITS: Record<string, [number, number]> = {
  passwordMinLength: [8, 64],
  passwordHistoryCount: [0, 24],
  passwordMaxAgeDays: [30, 730],
  lockoutThreshold: [3, 20],
  lockoutMinutes: [1, 1440],
  sessionIdleMinutes: [5, 480],
  sessionMaxHours: [1, 24],
  rememberMeDays: [1, 90],
};
