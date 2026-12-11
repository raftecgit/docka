'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { labelOf, type Answer, type DamageCode, type DamageCodeKind, type TemplateItem } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader } from '@/components/registry/hooks';

/** Códigos AIAG/ECG da instalação (base + do cliente) e o rótulo no idioma da tela. */
export function useCodes() {
  const locale = useLocale();
  const codes = useLoader<DamageCode[]>(() => apiRequest(locale, '/roro/survey/codes'), [locale]);
  const list = (kind: DamageCodeKind, all = false) => (codes.data ?? []).filter((c) => c.kind === kind && (all || c.active));
  const label = (kind: DamageCodeKind, code: string) => {
    const c = codes.data?.find((x) => x.kind === kind && x.code === code);
    return c ? `${code} · ${c.label[locale] ?? c.label['pt-BR'] ?? ''}` : code;
  };
  return { ...codes, list, label };
}

/** Foto do celular → JPEG de até 1600 px (cabe no laudo em PDF e economiza dados móveis). */
export async function toJpeg(file: File, max = 1600): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('jpeg'))), 'image/jpeg', 0.82));
}

/** Quadro de assinatura (dedo ou mouse). Devolve um JPEG com fundo branco. */
export function SignaturePad({ label, onSave, busy, saved }: { label: string; onSave: (b: Blob) => void; busy?: boolean; saved?: boolean }) {
  const t = useTranslations('roro');
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
  }, []);
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * e.currentTarget.width, y: ((e.clientY - r.top) / r.height) * e.currentTarget.height };
  };
  const clear = () => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    setDrawn(false);
  };
  return (
    <div className="roro-sign">
      <div className="roro-sign__head">
        <span>{label}</span>
        {saved && <span className="badge badge--active">{t('survey.signed')}</span>}
      </div>
      <canvas
        ref={ref}
        width={600}
        height={180}
        className="roro-sign__pad"
        aria-label={label}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          last.current = pos(e);
        }}
        onPointerMove={(e) => {
          if (!last.current) return;
          const p = pos(e);
          const g = e.currentTarget.getContext('2d')!;
          g.strokeStyle = '#102030';
          g.lineWidth = 3;
          g.lineCap = 'round';
          g.beginPath();
          g.moveTo(last.current.x, last.current.y);
          g.lineTo(p.x, p.y);
          g.stroke();
          last.current = p;
          setDrawn(true);
        }}
        onPointerUp={() => (last.current = null)}
        onPointerLeave={() => (last.current = null)}
      />
      <div className="roro-actions">
        <button type="button" className="btn btn-small" onClick={clear}>
          {t('survey.signClear')}
        </button>
        <button
          type="button"
          className="btn btn-small btn-primary"
          disabled={!drawn || busy}
          onClick={() => ref.current!.toBlob((b) => b && onSave(b), 'image/jpeg', 0.9)}
        >
          {t('survey.signSave')}
        </button>
      </div>
    </div>
  );
}

/** Um item do checklist, conforme o tipo do modelo. */
export function ItemField({ item, value, onChange, error, disabled }: { item: TemplateItem; value: Answer | undefined; onChange: (v: Answer) => void; error?: string; disabled?: boolean }) {
  const t = useTranslations('roro');
  const locale = useLocale();
  const label = labelOf(item.label, locale);
  const seg = (opts: { v: Answer; l: string; cls?: string }[]) => (
    <div className="roro-seg" role="radiogroup" aria-label={label}>
      {opts.map((o) => (
        <button
          key={String(o.v)}
          type="button"
          role="radio"
          aria-checked={value === o.v}
          disabled={disabled}
          className={`roro-seg__btn${value === o.v ? ` roro-seg__btn--on${o.cls ? ` ${o.cls}` : ''}` : ''}`}
          onClick={() => onChange(value === o.v ? null : o.v)}
        >
          {o.l}
        </button>
      ))}
    </div>
  );
  return (
    <div className={`roro-item${error ? ' roro-item--err' : ''}`}>
      <div className="roro-item__label">
        {label}
        {item.required === false && <span className="muted small"> · {t('survey.optional')}</span>}
      </div>
      {item.type === 'okdamage' &&
        seg([
          { v: 'ok', l: t('survey.okdamage.ok') },
          { v: 'damage', l: t('survey.okdamage.damage'), cls: 'roro-seg__btn--bad' },
        ])}
      {item.type === 'yesno' &&
        seg([
          { v: true, l: t('survey.yes') },
          { v: false, l: t('survey.no') },
        ])}
      {item.type === 'choice' && seg((item.options ?? []).map((o) => ({ v: o.value, l: labelOf(o.label, locale) })))}
      {(item.type === 'count' || item.type === 'number') && (
        <span className="roro-item__num">
          <input
            className="input num"
            inputMode={item.type === 'count' ? 'numeric' : 'decimal'}
            aria-label={label}
            disabled={disabled}
            value={value == null ? '' : String(value)}
            onChange={(e) => {
              const s = e.target.value.replace(item.type === 'count' ? /\D/g : /[^\d,.]/g, '');
              onChange(s === '' ? null : item.type === 'count' ? Number(s) : s);
            }}
          />
          {item.unit && <span className="muted small">{item.unit}</span>}
        </span>
      )}
      {item.type === 'text' && (
        <input className="input" maxLength={300} aria-label={label} disabled={disabled} value={value == null ? '' : String(value)} onChange={(e) => onChange(e.target.value || null)} />
      )}
      {error && <small className="field__error">{error}</small>}
    </div>
  );
}
