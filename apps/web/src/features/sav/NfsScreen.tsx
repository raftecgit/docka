'use client';

import { useEffect, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { NF_PURPOSES, formatNcm, parseNfeKey, type FiscalInvoice, type NfPurpose } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { useDebounced, useLoader, useToast, useTr } from '@/components/registry/hooks';
import Pager from '@/components/registry/Pager';
import NcmPicker from '@/features/ncm/NcmPicker';
import { Drawer, Field, onlyDigits, sub, today } from './ui';

const blankItem = () => ({ ncm: '', description: '', quantity: '', packaging: '', marks: '', stackable: '', fumigationStamp: false, fragile: false, grossWeightKg: '', netWeightKg: '', lengthM: '', widthM: '', heightM: '' });
type Item = ReturnType<typeof blankItem>;

/**
 * Notas fiscais: contêiner de exportação (uma ou mais por contêiner), carga solta de exportação
 * (com os itens por NCM) e cabotagem. A chave de acesso pode ser lida do código de barras ou do
 * QR Code: ela já traz número, série e CNPJ do emitente.
 */
export default function NfsScreen({ facilityId }: { facilityId: string }) {
  const t = useTranslations('sav');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const [toast, showToast] = useToast();
  const [purpose, setPurpose] = useState<NfPurpose>('export_container');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [page, setPage] = useState(1);
  const list = useLoader<{ total: number; items: FiscalInvoice[] }>(
    () => apiRequest(locale, `/sav/nfs?purpose=${purpose}&q=${encodeURIComponent(dq)}&page=${page}`),
    [locale, purpose, dq, page],
  );
  const [form, setForm] = useState(false);
  const [open, setOpen] = useState<FiscalInvoice | null>(null);

  return (
    <>
      <div className="type-chips" role="tablist">
        {NF_PURPOSES.map((p) => (
          <button key={p} type="button" role="tab" aria-selected={purpose === p} className={purpose === p ? 'type-chip type-chip--on' : 'type-chip'} onClick={() => (setPurpose(p), setPage(1))}>
            {t(`nfPurpose.${p}`)}
          </button>
        ))}
      </div>
      <div className="ext-filters">
        <input className="input ext-filters__q" type="search" placeholder={t('nf.search')} aria-label={t('nf.search')} value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
        <div className="ext-filters__actions">
          <button type="button" className="btn btn-primary" onClick={() => (setOpen(null), setForm(true))}>
            + {t('nf.new')}
          </button>
        </div>
      </div>
      {list.error && <div className="alert alert-error">{tr(list.error)}</div>}
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('nf.number')}</th>
              <th>{t('nf.issuer')}</th>
              {purpose !== 'cabotage' && <th>{t('nf.booking')}</th>}
              {purpose === 'export_container' && <th>{t('nf.container')}</th>}
              <th>{t('nf.issuedOn')}</th>
              <th className="num">{t('nf.total')}</th>
              {purpose === 'export_breakbulk' && <th className="num">{t('nf.items')}</th>}
              <th>{t('nf.state')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((n) => (
              <tr key={n.id} className={`ext-row--click sav-nf--${n.status === 'cancelled' ? 'cancelled' : n.state}`} onClick={() => (setForm(false), setOpen(n))}>
                <td>
                  <b className="mono">
                    {n.number}/{n.series}
                  </b>
                  {n.accessKey && <div className="small muted mono">{n.accessKey.replace(/(\d{4})/g, '$1 ').trim()}</div>}
                </td>
                <td>
                  {n.issuerName}
                  <div className="small muted mono">{n.issuerCnpj}</div>
                </td>
                {purpose !== 'cabotage' && <td className="mono">{n.bookingNumber ?? '—'}</td>}
                {purpose === 'export_container' && <td className="mono">{n.containerNumber ?? '—'}</td>}
                <td>{fmt.dateTime(new Date(`${n.issuedOn}T12:00:00`), { dateStyle: 'short' })}</td>
                <td className="num">{fmt.number(n.totalValue, { style: 'currency', currency: 'BRL' })}</td>
                {purpose === 'export_breakbulk' && <td className="num">{n.items.length}</td>}
                <td>
                  <span className={`badge ${n.status === 'cancelled' ? 'badge--suspended' : n.state === 'incomplete' ? 'badge--pending' : n.state === 'scheduled' ? 'badge--info' : 'badge--active'}`}>
                    {n.status === 'cancelled' ? t('nfState.cancelled') : t(`nfState.${n.state}`)}
                  </span>
                </td>
              </tr>
            ))}
            {list.data?.items.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  {t('nf.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {list.data && list.data.total > 50 && <Pager page={page} pageSize={50} total={list.data.total} onPage={setPage} />}
      <p className="small muted">{t('nf.legend')}</p>
      {open && <NfDetail n={open} onClose={() => setOpen(null)} onChange={(n) => (setOpen(n), void list.reload())} />}
      {form && (
        <NfForm
          facilityId={facilityId}
          purpose={purpose}
          onClose={() => setForm(false)}
          onSaved={(n) => {
            setForm(false);
            setOpen(n);
            showToast(t('nf.saved', { number: n.number }));
            void list.reload();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function NfDetail({ n, onClose, onChange }: { n: FiscalInvoice; onClose: () => void; onChange: (n: FiscalInvoice) => void }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const locale = useLocale();
  const fmt = useFormatter();
  const money = (v: number) => fmt.number(v, { style: 'currency', currency: 'BRL' });
  return (
    <Drawer title={`NF ${n.number}/${n.series}`} sub={t(`nfPurpose.${n.purpose}`)} onClose={onClose} closeLabel={tAll('common.close')}>
      <dl className="facts small">
        <dt>{t('nf.accessKey')}</dt>
        <dd className="mono">{n.accessKey ?? '—'}</dd>
        <dt>{t('nf.issuer')}</dt>
        <dd>
          {n.issuerName} · {n.issuerCnpj}
        </dd>
        <dt>{t('nf.issuedOn')}</dt>
        <dd>{fmt.dateTime(new Date(`${n.issuedOn}T12:00:00`), { dateStyle: 'short' })}</dd>
        {n.bookingNumber && (
          <>
            <dt>{t('nf.booking')}</dt>
            <dd className="mono">{n.bookingNumber}</dd>
          </>
        )}
        {n.containerNumber && (
          <>
            <dt>{t('nf.container')}</dt>
            <dd className="mono">{n.containerNumber}</dd>
          </>
        )}
        {n.vessel && (
          <>
            <dt>{t('nf.vessel')}</dt>
            <dd>{n.vessel}</dd>
          </>
        )}
        <dt>CFOP</dt>
        <dd>{n.cfop ?? '—'}</dd>
        <dt>{t('nf.values')}</dt>
        <dd>
          IPI {money(n.ipiValue)} · ICMS {money(n.icmsValue)} · {t('nf.total')} {money(n.totalValue)}
        </dd>
        <dt>{t('nf.flags')}</dt>
        <dd>
          {[n.simplifiedTransit && t('nf.simplifiedTransit'), n.reExport && t('nf.reExport'), n.cleared === true && t('nf.clearedYes'), n.cleared === false && t('nf.clearedNo')]
            .filter(Boolean)
            .join(' · ') || '—'}
        </dd>
      </dl>
      {n.items.length > 0 && (
        <div className="table-wrap">
          <table className="table table--compact">
            <thead>
              <tr>
                <th>NCM</th>
                <th>{t('nf.item.description')}</th>
                <th className="num">{t('nf.item.quantity')}</th>
                <th className="num">{t('nf.item.gross')}</th>
                <th className="num">m³</th>
              </tr>
            </thead>
            <tbody>
              {n.items.map((i) => (
                <tr key={i.id}>
                  <td className="mono" title={i.ncmText ?? undefined}>
                    {formatNcm(i.ncm)}
                  </td>
                  <td>
                    {i.description}
                    <div className="small muted">{[i.packaging, i.marks, i.fumigationStamp && t('nf.item.fumigation'), i.fragile && t('nf.item.fragile')].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td className="num">{fmt.number(i.quantity)}</td>
                  <td className="num">{i.grossWeightKg ? fmt.number(i.grossWeightKg) : '—'}</td>
                  <td className="num">{i.volumeM3 ? fmt.number(i.volumeM3) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {n.status === 'registered' && (
        <div className="ext-filters__actions">
          <button
            type="button"
            className="btn"
            onClick={async () => {
              if (!window.confirm(t('nf.confirmCancel', { number: n.number }))) return;
              onChange(await apiRequest<FiscalInvoice>(locale, `/sav/nfs/${n.id}/cancel`, { method: 'POST' }));
            }}
          >
            {t('nf.cancel')}
          </button>
        </div>
      )}
    </Drawer>
  );
}

/** Leitura da chave pela câmera (quando o navegador tem o leitor de código de barras). */
function ScanButton({ onKey }: { onKey: (k: string) => void }) {
  const t = useTranslations('sav');
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const supported = typeof window !== 'undefined' && 'BarcodeDetector' in window;
  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const det = new (window as any).BarcodeDetector({ formats: ['code_128', 'qr_code'] });
        while (!stop) {
          const codes = await det.detect(video.current);
          const hit = codes.map((c: { rawValue: string }) => c.rawValue.match(/\d{44}/)?.[0]).find(Boolean);
          if (hit) {
            onKey(hit);
            setOn(false);
            break;
          }
          await new Promise((r) => setTimeout(r, 300));
        }
      } catch {
        setOn(false);
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((x) => x.stop());
    };
  }, [on, onKey]);
  if (!supported) return null;
  return (
    <>
      <button type="button" className="btn btn-small" onClick={() => setOn((v) => !v)}>
        {on ? t('nf.scanStop') : t('nf.scan')}
      </button>
      {on && <video ref={video} className="sav-scan" muted playsInline />}
    </>
  );
}

function NfForm({ facilityId, purpose, onClose, onSaved }: { facilityId: string; purpose: NfPurpose; onClose: () => void; onSaved: (n: FiscalInvoice) => void }) {
  const t = useTranslations('sav');
  const tAll = useTranslations();
  const tr = useTr();
  const locale = useLocale();
  const [v, setV] = useState({
    accessKey: '',
    number: '',
    series: '1',
    issuedOn: today(),
    cfop: '',
    issuerCnpj: '',
    issuerName: '',
    bookingNumber: '',
    containerNumber: '',
    ipiValue: '',
    icmsValue: '',
    totalValue: '',
    billingCode: '',
    reference: '',
  });
  const [flags, setFlags] = useState({ simplifiedTransit: false, reExport: false, cleared: false, acknowledged: false });
  const [items, setItems] = useState<Item[]>(purpose === 'export_breakbulk' ? [blankItem()] : []);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // a chave já diz número, série e emitente
  const applyKey = (raw: string) => {
    const k = onlyDigits(raw);
    setV((x) => ({ ...x, accessKey: k }));
    const p = parseNfeKey(k);
    if (p) setV((x) => ({ ...x, accessKey: k, number: String(p.number), series: String(p.series), issuerCnpj: p.issuerCnpj.startsWith('000') ? p.issuerCnpj.slice(3) : p.issuerCnpj }));
  };
  const keyOk = v.accessKey.length === 44 && !!parseNfeKey(v.accessKey);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const setItem = (i: number, k: keyof Item, val: string | boolean) => setItems((cur) => cur.map((x, j) => (j === i ? { ...x, [k]: val } : x)));
  const f = (k: string) => fields[k];

  const save = async () => {
    setBusy(true);
    setFields({});
    setError(null);
    try {
      const n = await apiRequest<FiscalInvoice>(locale, '/sav/nfs', {
        method: 'POST',
        body: { facilityId, purpose, ...v, ...flags, cleared: purpose === 'export_breakbulk' ? flags.cleared : null, items },
      });
      onSaved(n);
    } catch (e) {
      if (e instanceof ApiFailure) {
        setFields(e.error.fields ?? {});
        setError(e.error.message);
      } else setError(tAll('errors.generic'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer title={t('nf.new')} sub={t(`nfPurpose.${purpose}`)} onClose={onClose} closeLabel={tAll('common.close')}>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-grid">
        <Field label={t('nf.accessKey')} error={f('accessKey')} wide hint={keyOk ? t('nf.keyRead', { number: v.number }) : t('nf.keyHint')}>
          <span className="input-row">
            <input className="input mono" inputMode="numeric" value={v.accessKey} maxLength={54} onChange={(e) => applyKey(e.target.value)} placeholder="0000 0000 0000 …" />
            <ScanButton onKey={applyKey} />
          </span>
        </Field>
        <Field label={t('nf.number')} error={f('number')}>
          <input className="input mono" inputMode="numeric" value={v.number} onChange={set('number')} />
        </Field>
        <Field label={t('nf.series')} error={f('series')}>
          <input className="input" inputMode="numeric" value={v.series} onChange={set('series')} />
        </Field>
        <Field label={t('nf.issuedOn')} error={f('issuedOn')}>
          <input className="input" type="date" value={v.issuedOn} onChange={set('issuedOn')} />
        </Field>
        <Field label="CFOP" error={f('cfop')}>
          <input className="input mono" maxLength={4} value={v.cfop} onChange={set('cfop')} />
        </Field>
        <Field label={t('nf.issuerCnpj')} error={f('issuerCnpj')}>
          <input className="input mono" value={v.issuerCnpj} maxLength={18} onChange={set('issuerCnpj')} />
        </Field>
        <Field label={t('nf.issuerName')} error={f('issuerName')}>
          <input className="input" value={v.issuerName} maxLength={160} onChange={set('issuerName')} />
        </Field>
        {purpose !== 'cabotage' && (
          <Field label={t('nf.booking')} error={f('bookingNumber')}>
            <input className="input mono" value={v.bookingNumber} maxLength={30} onChange={set('bookingNumber')} />
          </Field>
        )}
        {purpose === 'export_container' && (
          <Field label={t('nf.container')} error={f('containerNumber')}>
            <input className="input mono" value={v.containerNumber} maxLength={11} onChange={set('containerNumber')} />
          </Field>
        )}
        <Field label={t('nf.ipi')} error={f('ipiValue')}>
          <input className="input" inputMode="decimal" value={v.ipiValue} onChange={set('ipiValue')} />
        </Field>
        <Field label={t('nf.icms')} error={f('icmsValue')}>
          <input className="input" inputMode="decimal" value={v.icmsValue} onChange={set('icmsValue')} />
        </Field>
        <Field label={t('nf.total')} error={f('totalValue')}>
          <input className="input" inputMode="decimal" value={v.totalValue} onChange={set('totalValue')} />
        </Field>
        {purpose !== 'export_container' && (
          <Field label={t('nf.billingCode')} error={f('billingCode')}>
            <input className="input" value={v.billingCode} maxLength={30} onChange={set('billingCode')} />
          </Field>
        )}
        {purpose === 'export_container' && (
          <Field label={t('nf.reference')} error={f('reference')}>
            <input className="input" value={v.reference} maxLength={60} onChange={set('reference')} />
          </Field>
        )}
        <div className="field field--wide check-grid">
          <label className="check small">
            <input type="checkbox" checked={flags.simplifiedTransit} onChange={(e) => setFlags((x) => ({ ...x, simplifiedTransit: e.target.checked }))} /> {t('nf.simplifiedTransit')}
          </label>
          {purpose === 'export_breakbulk' && (
            <>
              <label className="check small">
                <input type="checkbox" checked={flags.reExport} onChange={(e) => setFlags((x) => ({ ...x, reExport: e.target.checked }))} /> {t('nf.reExport')}
              </label>
              <label className="check small">
                <input type="checkbox" checked={flags.cleared} onChange={(e) => setFlags((x) => ({ ...x, cleared: e.target.checked }))} /> {t('nf.clearedYes')}
              </label>
            </>
          )}
        </div>
        {purpose === 'cabotage' && (
          <div className="field field--wide">
            <div className="note small">{t('nf.cabotageTerm')}</div>
            <label className="check small">
              <input type="checkbox" checked={flags.acknowledged} onChange={(e) => setFlags((x) => ({ ...x, acknowledged: e.target.checked }))} /> {t('nf.acknowledge')}
            </label>
            {f('acknowledged') && <small className="field__error">{tr(f('acknowledged'))}</small>}
          </div>
        )}
      </div>

      {purpose === 'export_breakbulk' && (
        <>
          <h3 className="ext-h3">{t('nf.itemsTitle')}</h3>
          {f('items') && <div className="alert alert-error">{tr(f('items'))}</div>}
          {items.map((it, i) => {
            const e = sub(fields, `items.${i}`);
            return (
              <div key={i} className="card pad sav-item">
                <div className="form-grid">
                  <Field label="NCM" error={e.ncm} wide>
                    <NcmPicker value={it.ncm} label={null} onChange={(val) => setItem(i, 'ncm', val)} />
                  </Field>
                  <Field label={t('nf.item.description')} error={e.description} wide>
                    <input className="input" value={it.description} maxLength={200} onChange={(ev) => setItem(i, 'description', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.quantity')} error={e.quantity}>
                    <input className="input" inputMode="decimal" value={it.quantity} onChange={(ev) => setItem(i, 'quantity', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.packaging')} error={e.packaging}>
                    <input className="input" value={it.packaging} maxLength={40} onChange={(ev) => setItem(i, 'packaging', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.marks')} error={e.marks}>
                    <input className="input" value={it.marks} maxLength={60} onChange={(ev) => setItem(i, 'marks', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.stackable')} error={e.stackable}>
                    <input className="input" inputMode="numeric" value={it.stackable} onChange={(ev) => setItem(i, 'stackable', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.gross')} error={e.grossWeightKg}>
                    <input className="input" inputMode="decimal" value={it.grossWeightKg} onChange={(ev) => setItem(i, 'grossWeightKg', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.net')} error={e.netWeightKg}>
                    <input className="input" inputMode="decimal" value={it.netWeightKg} onChange={(ev) => setItem(i, 'netWeightKg', ev.target.value)} />
                  </Field>
                  <Field label={t('nf.item.dims')} hint={t('nf.item.dimsHint')}>
                    <span className="input-row">
                      {(['lengthM', 'widthM', 'heightM'] as const).map((k) => (
                        <input key={k} className="input" inputMode="decimal" aria-label={t(`nf.item.${k}`)} placeholder={t(`nf.item.${k}`)} value={it[k]} onChange={(ev) => setItem(i, k, ev.target.value)} />
                      ))}
                    </span>
                  </Field>
                  <div className="field check-grid">
                    <label className="check small">
                      <input type="checkbox" checked={it.fumigationStamp} onChange={(ev) => setItem(i, 'fumigationStamp', ev.target.checked)} /> {t('nf.item.fumigation')}
                    </label>
                    <label className="check small">
                      <input type="checkbox" checked={it.fragile} onChange={(ev) => setItem(i, 'fragile', ev.target.checked)} /> {t('nf.item.fragile')}
                    </label>
                  </div>
                </div>
                {items.length > 1 && (
                  <button type="button" className="btn btn-small" onClick={() => setItems((cur) => cur.filter((_, j) => j !== i))}>
                    {t('nf.item.remove')}
                  </button>
                )}
              </div>
            );
          })}
          <button type="button" className="btn btn-small" onClick={() => setItems((cur) => [...cur, blankItem()])}>
            + {t('nf.item.add')}
          </button>
        </>
      )}
      <div className="ext-filters__actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? tAll('common.loading') : t('nf.save')}
        </button>
      </div>
    </Drawer>
  );
}
