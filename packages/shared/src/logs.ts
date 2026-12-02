export const LOGIN_RESULTS = [
  'success', 'bad_password', 'locked', 'disabled', 'mfa_required', 'mfa_success', 'mfa_failed',
  'sso_success', 'sso_failed', 'reset_requested', 'reset_completed', 'invite_accepted', 'ip_blocked', 'unknown_user',
] as const;
export type LoginResultCode = (typeof LOGIN_RESULTS)[number];
export const LOG_PERIODS = ['today', '7d', '30d', '90d'] as const;
export type LogPeriod = (typeof LOG_PERIODS)[number];

export interface AccessLogEntry {
  id: string;
  at: string;
  userId: string | null;
  userName: string | null;
  email: string | null;
  result: LoginResultCode;
  ip: string | null;
  userAgent: string | null;
}

export interface ActiveSession {
  id: string;
  userId: string;
  userName: string;
  email: string;
  facility: string | null;
  roleCode: string | null;
  roleName: string | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  remember: boolean;
  current: boolean;
}

export interface ChangeLogEntry {
  id: number;
  at: string;
  actorName: string | null;
  action: 'insert' | 'update' | 'delete';
  entityType: string;
  entityId: string;
  /** Nome legível do registro (razão social, nome do motorista, placa…). */
  label: string | null;
  changes: { field: string; before: unknown; after: unknown }[];
}

export interface SecurityAlert {
  id: string;
  at: string;
  alertType: string;
  userName: string | null;
  email: string | null;
  status: 'open' | 'investigating' | 'closed';
  details: Record<string, unknown> | null;
}

export interface LogPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
