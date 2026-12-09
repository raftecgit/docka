import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { STEP_OF_KIND, savOperation, type AppointmentCheck, type AppointmentDraft, type RegistrationKind, type SavStep } from '@docka/shared';
import { AppError } from '../common/errors';

const KIND_OF_STEP = Object.fromEntries(Object.entries(STEP_OF_KIND).map(([k, v]) => [v, k])) as Record<SavStep, RegistrationKind>;

/**
 * Checagens do SAV no agendamento: a chave da operação foi informada e os passos anteriores
 * (NF, booking de carga solta, registro eletrônico liberado, averbação PCI) estão feitos.
 * Devolve, por item, o registro eletrônico usado (fica ligado ao agendamento).
 */
export async function savChecks(
  db: PoolClient,
  d: AppointmentDraft & { companyId: string },
  opCode: string,
  add: (key: string, level: AppointmentCheck['level'], values?: AppointmentCheck['values']) => void,
  ignoreAppointment: string | null,
): Promise<{ pending: boolean; registrations: (string | null)[] }> {
  const registrations: (string | null)[] = d.items.map(() => null);
  if (!d.savOperation) return { pending: false, registrations };
  const sav = savOperation(d.savOperation);
  if (!sav) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { savOperation: 'catalog.invalidRef' });
  if (sav.base !== opCode) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, { savOperation: 'sav.errors.wrongBase' });

  // a chave da operação
  const fields: Record<string, string> = {};
  d.items.forEach((it, i) => {
    if (sav.key === 'container' && !it.containerNumber) fields[`items.${i}.containerNumber`] = 'validation.required';
    if (sav.key === 'booking' && !it.bookingNumber) fields[`items.${i}.bookingNumber`] = 'validation.required';
    if (sav.key === 'document') {
      if (!it.customsDocNumber) fields[`items.${i}.customsDocNumber`] = 'validation.required';
      else if (sav.docTypes && !sav.docTypes.includes(it.customsDocType ?? '')) fields[`items.${i}.customsDocType`] = 'sav.errors.docType';
    }
  });
  if (sav.key === 'vessel' && !d.vesselVisitId) fields.vesselVisitId = 'validation.required';
  if (Object.keys(fields).length) throw new AppError('errors.validation', HttpStatus.BAD_REQUEST, fields);

  let pending = false;
  for (const step of sav.steps) {
    for (const [i, it] of d.items.entries()) {
      const label = it.containerNumber ?? it.customsDocNumber ?? it.bookingNumber ?? '—';
      if (step.startsWith('reg_')) {
        const kind = KIND_OF_STEP[step];
        const r = (
          await db.query(
            `SELECT id, number, status, appointment_id FROM electronic_registrations
              WHERE carrier_company_id = $1 AND kind = $2 AND status IN ('pending','released','scheduled')
                AND (($3::text IS NOT NULL AND $3 = ANY(container_numbers)) OR ($3::text IS NULL AND doc_number = $4))
              ORDER BY (status = 'released') DESC, created_at DESC LIMIT 1`,
            [d.companyId, kind, it.containerNumber, it.customsDocNumber],
          )
        ).rows[0];
        if (!r) add('sav.regMissing', 'error', { unit: label });
        else if (r.status === 'scheduled' && r.appointment_id !== ignoreAppointment) add('sav.regScheduled', 'error', { unit: label, number: r.number });
        else {
          registrations[i] = r.id;
          if (r.status === 'pending') {
            add('sav.regPending', 'warn', { unit: label, number: r.number });
            pending = true;
          } else add('sav.regOk', 'ok', { unit: label, number: r.number });
        }
      } else if (step === 'nf_export_container') {
        const n = (
          await db.query(
            `SELECT count(*)::int AS n FROM fiscal_invoices WHERE purpose = 'export_container' AND status <> 'cancelled'
                AND booking_number = $1 AND ($2::text IS NULL OR container_number = $2)`,
            [it.bookingNumber, it.containerNumber],
          )
        ).rows[0].n;
        add(n ? 'sav.nfOk' : 'sav.nfMissing', n ? 'ok' : 'error', { unit: label, n });
      } else if (step === 'booking_breakbulk') {
        const ok = (await db.query(`SELECT 1 FROM bookings WHERE booking_number = $1 AND purpose IS NOT NULL AND status = 'active'`, [it.bookingNumber])).rowCount;
        add(ok ? 'sav.bookingOk' : 'sav.bookingMissing', ok ? 'ok' : 'error', { unit: label });
      } else if (step === 'nf_export_breakbulk') {
        const n = (
          await db.query(
            `SELECT count(*)::int AS n FROM fiscal_invoices f WHERE f.purpose = 'export_breakbulk' AND f.status <> 'cancelled' AND f.booking_number = $1
                AND EXISTS (SELECT 1 FROM fiscal_invoice_items x WHERE x.invoice_id = f.id)`,
            [it.bookingNumber],
          )
        ).rows[0].n;
        add(n ? 'sav.nfOk' : 'sav.nfBreakbulkMissing', n ? 'ok' : 'error', { unit: label, n });
      } else if (step === 'averbacao_pci') {
        const a = (
          await db.query(
            `SELECT status, transport_released, number FROM averbacao_requests WHERE kind = 'pci' AND doc_number = $1 AND status IN ('requested','divergent','approved')
              ORDER BY created_at DESC LIMIT 1`,
            [it.customsDocNumber],
          )
        ).rows[0];
        if (!a) add('sav.pciMissing', 'error', { unit: label });
        else if (a.status === 'approved' && a.transport_released) add('sav.pciOk', 'ok', { unit: label, number: a.number });
        else {
          add('sav.pciPending', 'warn', { unit: label, number: a.number });
          pending = true;
        }
      }
    }
  }
  if (!sav.steps.length) add('sav.noSteps', 'info');
  return { pending, registrations };
}
