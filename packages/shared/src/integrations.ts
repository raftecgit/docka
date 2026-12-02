import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Integrações e EDI                                                    */
/* ------------------------------------------------------------------ */

export const CONNECTOR_SYSTEMS = ['TOS', 'WMS', 'GOS', 'TAS', 'EDI', 'CUSTOMS', 'ERP', 'TMS', 'RAIL', 'BROKER'] as const;
export type ConnectorSystem = (typeof CONNECTOR_SYSTEMS)[number];
export const CONNECTOR_PROTOCOLS = ['rest', 'mtls_rest', 'soap', 'jms', 'amqp', 'sftp_edi', 'ftp_edi', 'as2', 'https_webhook', 'webhook', 'db_view'] as const;
export type ConnectorProtocol = (typeof CONNECTOR_PROTOCOLS)[number];
/** Protocolos de EDI por arquivo: o Docka lê e grava numa pasta do servidor (a pasta que o SFTP do terminal expõe ao parceiro). */
export const FILE_PROTOCOLS: readonly ConnectorProtocol[] = ['sftp_edi', 'ftp_edi'];
/** Protocolos em que o teste de conexão faz uma chamada HTTP de verdade. */
export const HTTP_PROTOCOLS: readonly ConnectorProtocol[] = ['rest', 'mtls_rest', 'soap', 'https_webhook', 'webhook'];

export const EDI_IN_TYPES = ['COPARN'] as const;
export const EDI_OUT_TYPES = ['CODECO', 'APERAK'] as const;
export const EDI_FILE_TABS = ['all', 'COPARN', 'CODECO', 'APERAK', 'problem'] as const;
export type EdiFileTab = (typeof EDI_FILE_TABS)[number];
export const MESSAGE_TABS = ['all', 'problem', 'dead_letter', 'pending'] as const;
export type MessageTab = (typeof MESSAGE_TABS)[number];

/** Caminho relativo dentro da pasta de troca de EDI (sem "..", sem barra inicial). */
const relPath = z
  .string()
  .trim()
  .max(120)
  .regex(/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/, 'integrations.errors.path')
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => v || null);
const unbId = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, 'validation.required')
  .max(35)
  .regex(/^[A-Z0-9][A-Z0-9 ._-]*$/, 'integrations.errors.unbId');

export const ediPartnerSchema = z.object({
  companyId: z.string().uuid('validation.required'),
  unbSenderId: unbId,
  unbReceiverId: unbId,
  inboundPath: relPath,
  outboundPath: relPath,
  locode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}[A-Z0-9]{3}$/, 'bookings.errors.pod')
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => v || null),
  sendCodeco: z.boolean().default(true),
});
export type EdiPartnerInput = z.infer<typeof ediPartnerSchema>;

export const connectorInputSchema = z
  .object({
    facilityId: z.string().uuid().optional().nullable().or(z.literal('')).transform((v) => v || null),
    name: z.string().trim().min(2, 'validation.required').max(80),
    systemType: z.enum(CONNECTOR_SYSTEMS, { errorMap: () => ({ message: 'validation.required' }) }),
    protocol: z.enum(CONNECTOR_PROTOCOLS, { errorMap: () => ({ message: 'validation.required' }) }),
    vendor: z.string().trim().max(80).optional().nullable().transform((v) => v || null),
    baseUrl: z
      .string()
      .trim()
      .max(300)
      .regex(/^https?:\/\/[^\s]+$/i, 'integrations.errors.url')
      .optional()
      .nullable()
      .or(z.literal(''))
      .transform((v) => v || null),
    /** Nome da credencial no cofre/variável de ambiente; a senha nunca passa pela tela. */
    credentialsRef: z
      .string()
      .trim()
      .max(80)
      .regex(/^[A-Za-z0-9_.:/-]*$/, 'integrations.errors.credentialsRef')
      .optional()
      .nullable()
      .transform((v) => v || null),
    staleAfterMin: z.coerce.number().int().min(5, 'validation.range').max(10080, 'validation.range').optional().nullable(),
    active: z.boolean().default(true),
    edi: ediPartnerSchema.optional().nullable(),
  })
  .superRefine((c, ctx) => {
    if (c.systemType === 'EDI' && !c.edi) ctx.addIssue({ code: 'custom', path: ['edi', 'companyId'], message: 'validation.required' });
    if (c.systemType === 'EDI' && !FILE_PROTOCOLS.includes(c.protocol) && c.protocol !== 'as2') {
      ctx.addIssue({ code: 'custom', path: ['protocol'], message: 'integrations.errors.ediProtocol' });
    }
    if (HTTP_PROTOCOLS.includes(c.protocol) && !c.baseUrl) ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'validation.required' });
  });
export type ConnectorInput = z.infer<typeof connectorInputSchema>;

export const mappingInputSchema = z.object({
  errorId: z.string().uuid(),
  internalValue: z.string().trim().toUpperCase().min(1, 'validation.required').max(20),
});
export const pollSchema = z.object({ connectorId: z.string().uuid().optional() });
export const codecoSchema = z.object({ connectorId: z.string().uuid() });
export const messageActionSchema = z.object({ note: z.string().trim().max(300).optional().nullable() });

/* ------------------------------------------------------------------ */
/* Respostas                                                            */
/* ------------------------------------------------------------------ */

export type ConnectorState = 'ok' | 'errors' | 'stale' | 'paused' | 'down' | 'unknown' | 'inactive';

export type ConnectorCard = {
  id: string;
  name: string;
  facilityId: string | null;
  systemType: ConnectorSystem;
  protocol: ConnectorProtocol;
  vendor: string | null;
  baseUrl: string | null;
  credentialsRef: string | null;
  staleAfterMin: number | null;
  active: boolean;
  paused: boolean;
  state: ConnectorState;
  today: number;
  errorsToday: number;
  lastOkAt: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  edi: null | {
    partnerId: string;
    companyId: string | null;
    companyName: string | null;
    unbSenderId: string;
    unbReceiverId: string;
    inboundPath: string | null;
    outboundPath: string | null;
    locode: string | null;
    sendCodeco: boolean;
    waiting: number | null;
    lastCodecoAt: string | null;
  };
};

export type QueueRow = { broker: string; queue: string; pending: number; consumers: number; today: number | null; dlq: number; sampledAt: string };

export type IntegrationOverview = {
  generatedAt: string;
  kpis: {
    messagesToday: number;
    successPct: number | null;
    dlq: number;
    filesToday: number;
    filesWithErrors: number;
    bookingsCreated: number;
    bookingsUpdated: number;
    bookingsCancelled: number;
    openErrors: number;
  };
  connectors: ConnectorCard[];
  queues: QueueRow[];
  /** Pasta de troca de EDI no servidor (para o analista saber onde o SFTP grava). */
  exchangeDir: string;
  /** Leitura automática ligada (segundos) ou 0. */
  pollSeconds: number;
};

export type EdiFileRow = {
  id: string;
  fileName: string;
  messageType: string;
  direction: 'in' | 'out';
  partnerId: string | null;
  partner: string | null;
  channelPath: string | null;
  at: string;
  status: string;
  total: number;
  created: number;
  updated: number;
  cancelled: number;
  errors: number;
  openErrors: number;
  reprocessCount: number;
  lastAck: string | null;
};

export type EdiErrorRow = {
  id: string;
  lineNo: number | null;
  segment: string | null;
  code: string;
  values: Record<string, string>;
  status: 'open' | 'resolved' | 'ignored';
  /** Quando dá para corrigir com um de-para (porto, tipo ISO): a lista e o código recebido. */
  mapping: null | { codeList: 'locode' | 'iso_type'; externalCode: string };
};

export type EdiMessageRow = {
  seq: number;
  ref: string | null;
  businessKey: string | null;
  action: string;
  result: string;
  summary: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  bookingId: string | null;
};

export type EdiFileDetail = EdiFileRow & {
  sizeBytes: number | null;
  interchangeRef: string | null;
  sender: string | null;
  receiver: string | null;
  lines: string[];
  messages: EdiMessageRow[];
  problems: EdiErrorRow[];
  runs: { runNo: number; trigger: string; outcome: string | null; at: string; ok: number; error: number }[];
  acks: { type: string; direction: string; result: string; at: string; fileId: string | null }[];
  canReprocess: boolean;
  canAperak: boolean;
};

export type EdiFilePage = { rows: EdiFileRow[]; counts: Record<EdiFileTab, number> };

export type IntegrationMessageRow = {
  id: string;
  createdAt: string;
  direction: 'inbound' | 'outbound';
  systemType: string;
  connector: string;
  messageType: string;
  correlationId: string | null;
  queue: string | null;
  attempts: number;
  status: string;
  lastError: string | null;
};
export type IntegrationMessageDetail = IntegrationMessageRow & {
  payload: unknown;
  attemptsLog: { no: number; at: string; ok: boolean; httpStatus: number | null; error: string | null; latencyMs: number | null }[];
  actions: { action: string; at: string; user: string | null; note: string | null }[];
};
export type IntegrationMessagePage = { rows: IntegrationMessageRow[]; counts: Record<MessageTab, number> };

export type PollResult = { connectors: number; found: number; processed: number; duplicates: number; errors: string[] };
export type CodecoResult = { fileId: string | null; messages: number };
export type TestResult = { ok: boolean; latencyMs: number | null; detail: string; values?: Record<string, string | number> };
