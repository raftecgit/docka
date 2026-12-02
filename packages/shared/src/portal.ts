import type { DriverListItem } from './drivers';
import type { VehicleListItem } from './vehicles';

/* ------------------------------------------------------------------ */
/* Portal da transportadora                                            */
/* ------------------------------------------------------------------ */

/** Situação do agendamento vista pela transportadora (junta o agendamento e a visita do gate). */
export type PortalGateState = 'scheduled' | 'pre_gate' | 'in_terminal' | 'done' | 'no_show' | 'cancelled' | 'rejected';

export type PortalAppointment = {
  id: string;
  reference: string;
  startsAt: string;
  endsAt: string;
  operation: string;
  status: string;
  state: PortalGateState;
  driver: string | null;
  plate: string | null;
  trailerPlate: string | null;
  units: string | null;
  preGateAt: string | null;
  gateInAt: string | null;
  gateOutAt: string | null;
  turnTimeMin: number | null;
  rejectReason: string | null;
};

export type PortalNotice = {
  id: string;
  kind: 'closure' | 'capacity_reduction' | 'company_quota' | 'vessel_cutoff' | 'slot_closed';
  from: string;
  to: string;
  operation: string | null;
  value: number | null;
  reason: string | null;
};

export type PortalOverview = {
  company: { id: string; name: string; legalName: string; cnpj: string | null; status: string; rntrc: string | null };
  facilityId: string;
  timezone: string;
  date: string;
  kpis: {
    today: number;
    inTerminal: number;
    done: number;
    next7: number;
    noShow30: number;
    avgTurnMin: number | null;
    pending: number;
  };
  days: { date: string; count: number }[];
  appointments: PortalAppointment[];
  notices: PortalNotice[];
  attention: {
    driversPending: number;
    driversRejected: number;
    driversExpiring: number;
    vehiclesExpiring: number;
    vehiclesExpired: number;
  };
};

export type PortalDrivers = { items: DriverListItem[] };
export type PortalVehicles = { items: VehicleListItem[] };
