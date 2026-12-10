import { z } from 'zod';
import { LOCALES, type Locale } from './companies';

export const USER_TYPES = ['staff', 'carrier', 'customer', 'authority'] as const;
export const USER_FILTERS = ['active', 'firstAccess', 'locked', 'disabled', 'all'] as const;
export type UserType = (typeof USER_TYPES)[number];
export type UserFilter = (typeof USER_FILTERS)[number];

/** Permissões de acesso externo (portal da transportadora, app do motorista, pedidos do SAV feitos pela própria empresa): podem ser dadas por quem administra usuários. */
export const LOW_RISK_PERMISSIONS: readonly string[] = ['carrier.portal', 'carrier.users', 'driver.app', 'sav.registration', 'sav.averbacao', 'requests.create', 'finance.portal', 'line.ops', 'rail.portal', 'tra.inspectors'];

const userBase = z.object({
  name: z.string().trim().min(3, 'validation.required').max(120, 'validation.tooLong'),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'validation.required')
    .max(160, 'validation.tooLong')
    .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'validation.email'),
  phone: z
    .string()
    .trim()
    .max(30, 'validation.tooLong')
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  locale: z.enum(LOCALES).default('pt-BR'),
  userType: z.enum(USER_TYPES).default('staff'),
  companyId: z
    .union([z.string().uuid(), z.literal('')])
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  status: z.enum(['active', 'disabled']).optional(),
});

const carrierNeedsCompany = (d: { userType?: UserType; companyId?: string | null }, ctx: z.RefinementCtx) => {
  if (d.userType !== 'staff' && d.userType !== undefined && !d.companyId) ctx.addIssue({ code: 'custom', path: ['companyId'], message: 'users.companyRequired' });
};

export const userRoleSchema = z.object({
  roleId: z.string().uuid(),
  facilityId: z.string().uuid().nullable(),
  validUntil: z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'validation.date'), z.literal('')])
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
});
export type UserRoleInput = z.input<typeof userRoleSchema>;

export const userCreateSchema = userBase
  .extend({
    roles: z.array(userRoleSchema).max(30).default([]),
    /** true = manda convite por e-mail (a pessoa cria a própria senha); false = gera senha temporária. */
    sendInvite: z.boolean().optional().default(false),
  })
  .strict()
  .superRefine(carrierNeedsCompany);
export const userUpdateSchema = userBase.omit({ email: true }).partial().strict().superRefine(carrierNeedsCompany);
export const userRolesSchema = z.object({ roles: z.array(userRoleSchema).max(30) }).strict();

export type UserCreate = z.input<typeof userCreateSchema>;
export type UserUpdate = z.input<typeof userUpdateSchema>;

export interface UserListItem {
  id: string;
  name: string;
  email: string;
  userType: UserType;
  companyName: string | null;
  status: 'active' | 'disabled';
  locked: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  roles: { roleCode: string; roleName: string; facility: string | null }[];
}

export interface UserRole {
  id: string;
  roleId: string;
  roleCode: string;
  roleName: string;
  isSystem: boolean;
  facilityId: string | null;
  facilityCode: string | null;
  validUntil: string | null;
}

export interface UserDetail extends Omit<UserListItem, 'roles'> {
  phone: string | null;
  locale: Locale;
  companyId: string | null;
  lockedUntil: string | null;
  lastLoginIp: string | null;
  passwordChangedAt: string | null;
  invitedByName: string | null;
  createdAt: string;
  activeSessions: number;
  roles: UserRole[];
  /** Convite por e-mail ainda não usado (a pessoa ainda não criou a senha). */
  inviteExpiresAt: string | null;
  /** true = é a própria pessoa logada (não pode se desativar nem mudar os próprios perfis). */
  isSelf: boolean;
}

export interface UserPage {
  items: UserListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<UserFilter, number>;
}

/** Resposta de criar usuário ou redefinir senha: a senha temporária aparece uma única vez. */
export interface TemporaryPassword {
  temporaryPassword: string;
}

/** Resposta de criar usuário: senha temporária (uma única vez) ou convite enviado por e-mail. */
export interface UserCreated extends UserDetail {
  temporaryPassword?: string;
  invite?: { mail: 'smtp' | 'outbox'; expiresAt: string };
}
