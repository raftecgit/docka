/* ------------------------------------------------------------------ */
/* Painel da operação                                                  */
/* ------------------------------------------------------------------ */

export const DASH_PERIODS = ['today', '7d', '30d'] as const;
export type DashPeriod = (typeof DASH_PERIODS)[number];

/** Grupos de situação do agendamento mostrados na barra do painel (na ordem do fluxo). */
export const DASH_STATUS_GROUPS = ['completed', 'onSite', 'en_route', 'confirmed', 'pending', 'no_show', 'cancelled'] as const;
export type DashStatusGroup = (typeof DASH_STATUS_GROUPS)[number];

export type DashAlert = {
  key: string; // dashboard.alerts.*
  level: 'red' | 'amber' | 'blue';
  values: Record<string, string | number>;
  link?: string; // tela para resolver
};

export type DashboardData = {
  facilityId: string;
  period: DashPeriod;
  timezone: string;
  generatedAt: string;
  kpis: {
    inTerminal: number;
    preGate: number;
    scheduled: number;
    confirmed: number;
    served: number;
    servedPct: number | null; // atendidos ÷ agendados cuja janela já começou
    avgTurnMin: number | null;
    turnTargetMin: number;
    noShowPct: number | null;
    noShowPrevPct: number | null; // mesmo período imediatamente anterior
    occupancyPct: number | null;
    fullSlots: number;
  };
  /** Hoje: por hora; 7 e 30 dias: por dia. */
  flowUnit: 'hour' | 'day';
  flow: { key: string; planned: number; arrived: number; capacity: number }[];
  statusMix: { group: DashStatusGroup; count: number }[];
  trucks: { visitId: string; plate: string | null; company: string; operation: string; reference: string; place: string | null; gateInAt: string; dwellMin: number }[];
  dwellAlertMin: number;
  alerts: DashAlert[];
  lanes: { id: string; name: string; direction: 'in' | 'out'; status: string; statusReason: string | null; passes: number; lastAt: string | null }[];
  preGate: { count: number; avgWaitMin: number | null };
  integrations: { name: string; systemType: string; health: string | null; active: boolean; lastSuccessAt: string | null }[];
  notificationsPending: number;
  carriers: { name: string; total: number; punctual: number; pct: number }[];
};
