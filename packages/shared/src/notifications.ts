import { z } from 'zod';
import type { PasswordPolicy } from './passwords';

/**
 * Avisos que a pessoa recebe no sistema (sininho) e, se quiser, por e-mail.
 * O código é o mesmo de notifications.template_code.
 */
export const NOTIFY_EVENTS = [
  'appointment_confirmed',
  'appointment_rescheduled',
  'appointment_cancelled',
  'gate_in',
  'gate_reject',
  'slot_notice',
  'driver_pending',
  'request_update',
  'roro_wash_auth',
] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

/** Avisos que, sem preferência gravada, também vão por e-mail. Os demais ficam só no sininho. */
export const EMAIL_BY_DEFAULT: readonly NotifyEvent[] = ['appointment_cancelled', 'appointment_rescheduled', 'gate_reject', 'slot_notice', 'request_update', 'roro_wash_auth'];

export interface InboxItem {
  id: string;
  event: string;
  subject: string;
  body: string;
  createdAt: string;
  readAt: string | null;
  /** Tela para abrir (caminho interno, sem idioma), quando houver. */
  href: string | null;
}

export interface Inbox {
  unread: number;
  items: InboxItem[];
}

export const markReadSchema = z
  .object({
    ids: z.array(z.string().uuid()).max(100).optional(),
    all: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.all || (v.ids && v.ids.length > 0), 'validation.required');

export interface NotifyPreference {
  event: NotifyEvent;
  email: boolean;
}

export const preferencesSchema = z
  .object({
    items: z
      .array(z.object({ event: z.enum(NOTIFY_EVENTS), email: z.boolean() }).strict())
      .max(NOTIFY_EVENTS.length),
  })
  .strict();

/* ---------------- caixa de saída (administrador) ---------------- */

export const OUTBOX_STATUSES = ['queued', 'sent', 'held', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];
export const OUTBOX_FILTERS = ['all', ...OUTBOX_STATUSES] as const;
export type OutboxFilter = (typeof OUTBOX_FILTERS)[number];

export interface MailStatus {
  /** smtp = os e-mails saem de verdade; outbox = ficam retidos aqui (servidor de e-mail não configurado). */
  mode: 'smtp' | 'outbox';
  host: string | null;
  from: string | null;
}

export interface OutboxItem {
  id: string;
  channel: 'email' | 'sms';
  event: string;
  recipient: string | null;
  userName: string | null;
  subject: string | null;
  status: OutboxStatus;
  attempts: number;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface OutboxDetail extends OutboxItem {
  body: string | null;
  /** Corpo em HTML, igual ao enviado. */
  html: string | null;
  locale: string | null;
}

export interface OutboxPage {
  mail: MailStatus;
  items: OutboxItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<OutboxFilter, number>;
}

/* ---------------- autoatendimento: senha e convite ---------------- */

export const forgotSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, 'validation.required')
      .max(160, 'validation.tooLong')
      .refine((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'validation.email'),
  })
  .strict();

const tokenField = z.string().trim().min(20, 'access.invalid').max(200, 'access.invalid');
export const tokenCheckSchema = z.object({ token: tokenField }).strict();
export const tokenUseSchema = z.object({ token: tokenField, newPassword: z.string().min(1, 'validation.required').max(200, 'validation.tooLong') }).strict();

/** O que a tela de criar senha mostra a partir do link (sem revelar o e-mail inteiro). */
export interface AccessToken {
  purpose: 'invite' | 'password_reset';
  name: string;
  tenant: string;
  emailMasked: string;
  expiresAt: string;
  policy: PasswordPolicy;
}

/** Resposta ao convidar: se o e-mail saiu de verdade ou ficou na caixa de saída. */
export interface InviteResult {
  mail: MailStatus['mode'];
  expiresAt: string;
}

/* ---------------- portal: usuários da transportadora ---------------- */

export const CARRIER_ROLES = ['carrier_admin', 'carrier_user'] as const;
export type CarrierRole = (typeof CARRIER_ROLES)[number];

export interface PortalUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: CarrierRole | null;
  status: 'active' | 'disabled' | 'invited';
  lastLoginAt: string | null;
  inviteExpiresAt: string | null;
  isSelf: boolean;
}

export interface PortalUsers {
  items: PortalUser[];
}

export const portalUserSchema = z
  .object({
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
    locale: z.enum(['pt-BR', 'es', 'en']).default('pt-BR'),
    role: z.enum(CARRIER_ROLES).default('carrier_user'),
  })
  .strict();
export type PortalUserInput = z.input<typeof portalUserSchema>;
