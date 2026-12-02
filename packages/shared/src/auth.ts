import { z } from 'zod';
import { LOCALES, type Locale } from './companies';
import type { PasswordPolicy } from './passwords';

/** Corpo do POST /auth/login. As mensagens de erro são chaves dos catálogos. */
export const loginSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, 'validation.required')
      .max(160, 'validation.tooLong')
      .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'validation.email'),
    password: z.string().min(1, 'validation.required').max(200, 'validation.tooLong'),
    remember: z.boolean().optional().default(false),
    tenantId: z.string().uuid().optional(),
    /** Nova senha, quando o login pediu a troca (primeiro acesso ou senha vencida). */
    newPassword: z.string().max(200, 'validation.tooLong').optional(),
  })
  .strict();
export type LoginInput = z.input<typeof loginSchema>;

export const selectSchema = z
  .object({
    facilityId: z.string().uuid().nullable(),
    roleId: z.string().uuid(),
  })
  .strict();
export type SelectInput = z.input<typeof selectSchema>;

export const localeSchema = z.object({ locale: z.enum(LOCALES) }).strict();

/** Combinação instalação + perfil que o usuário pode escolher para a sessão. */
export interface SessionOption {
  facilityId: string | null;
  facilityCode: string | null;
  facilityName: string | null;
  roleId: string;
  roleCode: string;
  roleName: string;
}

export interface LastAccess {
  at: string;
  ip: string | null;
  place: string | null;
}

export interface Me {
  user: { id: string; name: string; email: string; locale: Locale };
  tenant: { id: string; name: string };
  facility: { id: string; code: string; name: string } | null;
  role: { id: string; code: string; name: string } | null;
  permissions: string[];
  /** Mais de uma combinação instalação/perfil disponível (mostra "Trocar perfil"). */
  canSwitch: boolean;
  expiresAt: string;
}

export type LoginResult =
  | { step: 'done'; me: Me }
  | { step: 'select'; name: string; options: SessionOption[]; lastAccess: LastAccess | null }
  | { step: 'tenant'; tenants: { id: string; name: string }[] }
  | { step: 'password'; reason: 'first' | 'expired'; name: string; policy: PasswordPolicy };

/** Rota de cada tela da web e a permissão que ela exige. */
export const SCREEN_PERMISSIONS = {
  companies: 'registry.view',
} as const;
