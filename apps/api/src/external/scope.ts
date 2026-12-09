import { HttpStatus } from '@nestjs/common';
import { EXTERNAL_SCREENS, type ExternalMe, type ExternalProfile, type ExternalScreenKey } from '@docka/shared';
import { AppError } from '../common/errors';
import type { PoolClient } from 'pg';

type Db = PoolClient;

/**
 * De que lado a pessoa olha os dados do portal externo.
 *  - equipe do terminal (sem empresa) e Receita Federal: tudo do cliente do Docka;
 *  - importador/exportador: documentos em que é o dono e contêineres desses documentos ou dos seus bookings;
 *  - despachante: documentos em que consta como despachante e os dos clientes que o autorizaram (vínculo vivo);
 *  - armador: documentos, contêineres e navios da sua linha;
 *  - agente de carga, operador logístico e TRA: por ora só navios e tabelas de apoio.
 */
export interface Scope {
  profile: ExternalProfile;
  all: boolean;
  companyId: string | null;
  company: ExternalMe['company'];
  clients: ExternalMe['clients'];
}

const PROFILE_OF: Record<string, ExternalProfile> = {
  cargo_owner: 'cargo_owner',
  customs_broker: 'customs_broker',
  shipping_line: 'shipping_line',
  freight_forwarder: 'freight_forwarder',
  logistics_operator: 'logistics_operator',
  bonded_terminal: 'bonded_terminal',
  authority: 'authority',
};

export async function resolveScope(db: Db): Promise<Scope> {
  const r = (
    await db.query(
      `SELECT u.user_type, c.id, c.company_type, COALESCE(c.trade_name, c.legal_name) AS name, c.cnpj
         FROM users u LEFT JOIN companies c ON c.id = u.company_id
        WHERE u.id = NULLIF(current_setting('app.user_id', true), '')::uuid`,
    )
  ).rows[0];
  if (!r) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  if (!r.id) return { profile: 'staff', all: true, companyId: null, company: null, clients: [] };
  const profile = PROFILE_OF[r.company_type];
  // transportadora e ferrovia têm o portal delas
  if (!profile) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  const company = { id: r.id, name: r.name, cnpj: r.cnpj, type: r.company_type };
  let clients: ExternalMe['clients'] = [];
  if (profile === 'customs_broker') {
    clients = (
      await db.query(
        `SELECT DISTINCT c.id, COALESCE(c.trade_name, c.legal_name) AS name, c.cnpj
           FROM company_links l JOIN companies c ON c.id = l.grantor_company_id
          WHERE l.kind = 'customs_broker' AND l.grantee_company_id = $1 AND l.revoked_at IS NULL
            AND l.valid_from <= current_date AND (l.valid_until IS NULL OR l.valid_until >= current_date)
          ORDER BY 2`,
        [r.id],
      )
    ).rows;
  }
  return { profile, all: profile === 'authority', companyId: r.id, company, clients };
}

export function screensOf(scope: Scope): ExternalScreenKey[] {
  return EXTERNAL_SCREENS.filter((s) => (s.profiles as readonly string[]).includes(scope.profile)).map((s) => s.key);
}

export function requireScreen(scope: Scope, key: ExternalScreenKey) {
  if (!screensOf(scope).includes(key)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
}

/** Parâmetros posicionais: p.add(valor) devolve "$n". */
export class Params {
  readonly values: unknown[] = [];
  add(v: unknown) {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

/** Documento visível (alias d). */
export function docVisible(scope: Scope, p: Params, d = 'd'): string {
  if (scope.all) return 'true';
  switch (scope.profile) {
    case 'cargo_owner':
      return `${d}.consignee_company_id = ${p.add(scope.companyId)}`;
    case 'customs_broker':
      return `(${d}.broker_company_id = ${p.add(scope.companyId)} OR ${d}.consignee_company_id = ANY(${p.add(scope.clients.map((c) => c.id))}::uuid[]))`;
    case 'shipping_line':
      return `${d}.shipping_line_id = ${p.add(scope.companyId)}`;
    default:
      return 'false';
  }
}

/** Contêiner do pátio visível (alias y = yard_inventory). */
export function containerVisible(scope: Scope, p: Params, y = 'y'): string {
  if (scope.all) return 'true';
  // função: só monta (e só gasta parâmetros) quando o perfil usa
  const byDoc = () => `EXISTS (SELECT 1 FROM customs_document_units u JOIN customs_documents d ON d.id = u.document_id
                  WHERE u.tenant_id = ${y}.tenant_id AND u.container_number = ${y}.container_number AND d.cancelled_at IS NULL
                    AND (d.vessel_visit_id IS NULL OR ${y}.vessel_visit_id IS NULL OR d.vessel_visit_id = ${y}.vessel_visit_id)
                    AND ${docVisible(scope, p)})`;
  switch (scope.profile) {
    case 'cargo_owner': {
      const c = p.add(scope.companyId);
      return `(${byDoc()} OR EXISTS (SELECT 1 FROM booking_lines bl JOIN bookings b ON b.id = bl.booking_id
                                    WHERE bl.id = ${y}.booking_line_id AND b.shipper_company_id = ${c}))`;
    }
    case 'customs_broker':
      return byDoc();
    case 'shipping_line': {
      const c = p.add(scope.companyId);
      return `(EXISTS (SELECT 1 FROM vessel_visits v WHERE v.id = ${y}.vessel_visit_id AND v.shipping_line_id = ${c})
            OR EXISTS (SELECT 1 FROM booking_lines bl JOIN bookings b ON b.id = bl.booking_id WHERE bl.id = ${y}.booking_line_id AND b.shipping_line_id = ${c}))`;
    }
    default:
      return 'false';
  }
}

/** Filtro "cliente" (despachante escolhendo um dos clientes; equipe filtrando um dono). */
export function clientFilter(scope: Scope, clientId: string | undefined, p: Params, y = 'y'): string | null {
  if (!clientId) return null;
  if (scope.profile === 'customs_broker' && !scope.clients.some((c) => c.id === clientId)) throw new AppError('errors.forbidden', HttpStatus.FORBIDDEN);
  const c = p.add(clientId);
  return `(EXISTS (SELECT 1 FROM customs_document_units u JOIN customs_documents d ON d.id = u.document_id
                    WHERE u.tenant_id = ${y}.tenant_id AND u.container_number = ${y}.container_number AND d.cancelled_at IS NULL AND d.consignee_company_id = ${c})
        OR EXISTS (SELECT 1 FROM booking_lines bl JOIN bookings b ON b.id = bl.booking_id WHERE bl.id = ${y}.booking_line_id AND b.shipper_company_id = ${c}))`;
}
