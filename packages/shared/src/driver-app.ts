import { z } from 'zod';

/** Documento do motorista: CPF (com ou sem pontuação) ou documento estrangeiro (DNI, CI, RUT…). */
const documentField = z
  .string()
  .trim()
  .min(3, 'driverApp.errors.document')
  .max(30, 'driverApp.errors.document')
  .regex(/^[A-Za-z0-9.\-/ ]+$/, 'driverApp.errors.document');

export const driverCodeSchema = z.object({ document: documentField }).strict();
export const driverVerifySchema = z
  .object({
    document: documentField,
    code: z.string().trim().regex(/^\d{6}$/, 'driverApp.errors.codeFormat'),
    tenantId: z.string().uuid().optional(),
  })
  .strict();

/** Resposta ao pedir o código. Sem SMS contratado, só a demonstração mostra o código na tela. */
export interface DriverCodeSent {
  /** Final do celular cadastrado ("•••• 1107"), quando o documento foi encontrado. */
  phoneMasked: string | null;
  /** Só com DRIVER_CODE_ON_SCREEN=true (demonstração): o código aparece na tela. */
  demoCode?: string;
  /** Minutos de validade do código. */
  minutes: number;
}

export type DriverVerifyResult = { step: 'done' } | { step: 'tenant'; tenants: { id: string; name: string }[] };

/**
 * Situação da viagem do ponto de vista do motorista:
 * agendado → a caminho → no pré-gate (aguardando) → chamado para a pista → no terminal → concluído.
 */
export const DRIVER_TRIP_STATES = ['scheduled', 'en_route', 'waiting', 'called', 'in_terminal', 'done', 'rejected', 'cancelled', 'no_show'] as const;
export type DriverTripState = (typeof DRIVER_TRIP_STATES)[number];

export interface DriverTripItem {
  kind: string;
  containerNumber: string | null;
  isoType: string | null;
  bookingNumber: string | null;
  description: string | null;
}

export interface DriverTrip {
  id: string;
  reference: string;
  state: DriverTripState;
  facility: { code: string; name: string; address: string | null; timezone: string; mapsUrl: string | null };
  startsAt: string;
  endsAt: string;
  operationName: string;
  direction: string;
  companyName: string;
  plate: string | null;
  trailerPlate: string | null;
  items: DriverTripItem[];
  /** Conteúdo do QR Code lido no pré-gate (DOCKA:…). */
  qr: string | null;
  preGateAt: string | null;
  calledAt: string | null;
  calledLane: string | null;
  gateInAt: string | null;
  gateOutAt: string | null;
  destination: string | null;
  reason: string | null;
  canEnRoute: boolean;
  canCheckIn: boolean;
}

export interface DriverHome {
  driver: {
    name: string;
    document: string;
    phoneMasked: string;
    tenant: string;
    companies: string[];
    cnhExpiresOn: string | null;
    identityStatus: string;
    locale: string;
  };
  trips: DriverTrip[];
  unread: number;
  /** Chave pública para as notificações no celular (Web Push). */
  pushKey: string | null;
}

export const checkInSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    accuracy: z.number().min(0).max(1_000_000).optional(),
  })
  .strict();

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(1000),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});

export const gateCallSchema = z.object({ laneId: z.string().uuid() }).strict();
