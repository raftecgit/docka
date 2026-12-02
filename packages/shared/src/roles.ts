import { z } from 'zod';

export const PERMISSION_MODULES = [
  'cadastros', 'administracao', 'painel', 'janelas', 'agendamentos', 'navios', 'gate', 'armazem', 'veiculos',
  'liquidos', 'graos', 'ferrovia', 'integracoes', 'relatorios', 'portal', 'app',
] as const;

export interface Permission {
  code: string;
  module: string;
}

export interface RoleSummary {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  homeScreen: string | null;
  permissions: string[];
  userCount: number;
}

export const roleInputSchema = z
  .object({
    name: z.string().trim().min(3, 'validation.required').max(80, 'validation.tooLong'),
    description: z
      .string()
      .trim()
      .max(300, 'validation.tooLong')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    permissions: z.array(z.string().max(60)).max(100),
  })
  .strict();
export const roleUpdateSchema = roleInputSchema.partial().strict();
export type RoleInput = z.input<typeof roleInputSchema>;
