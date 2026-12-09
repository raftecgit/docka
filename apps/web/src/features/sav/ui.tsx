'use client';

import type { ReactNode } from 'react';
import { useTr } from '@/components/registry/hooks';

/** Campo de formulário com rótulo e erro (as telas do SAV usam o mesmo desenho). */
export function Field({ label, error, wide, hint, children }: { label: ReactNode; error?: string; wide?: boolean; hint?: ReactNode; children: ReactNode }) {
  const tr = useTr();
  return (
    <label className={`field${wide ? ' field--wide' : ''}`}>
      <span>{label}</span>
      {children}
      {error ? <small className="field__error">{tr(error)}</small> : hint ? <small className="muted">{hint}</small> : null}
    </label>
  );
}

export function Drawer({ title, sub, onClose, children, closeLabel }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; closeLabel: string }) {
  return (
    <aside className="drawer drawer--wide" aria-label={typeof title === 'string' ? title : undefined}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2>{title}</h2>
          {sub && <p className="small muted">{sub}</p>}
        </div>
        <button type="button" className="btn btn-small" onClick={onClose} aria-label={closeLabel}>
          ✕
        </button>
      </div>
      <div className="drawer__body pad">{children}</div>
    </aside>
  );
}

/** Erros que vêm da API como "items.0.ncm": pega os de um prefixo. */
export const sub = (fields: Record<string, string>, prefix: string) =>
  Object.fromEntries(Object.entries(fields).filter(([k]) => k.startsWith(`${prefix}.`)).map(([k, v]) => [k.slice(prefix.length + 1), v]));

export const today = () => new Date().toISOString().slice(0, 10);
export const onlyDigits = (v: string) => v.replace(/\D/g, '');
