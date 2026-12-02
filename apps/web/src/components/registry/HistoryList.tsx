'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import type { HistoryEntry } from '@docka/shared';
import { errorCode, useTr } from './hooks';

/**
 * Linha do tempo de alterações (vem da auditoria do banco).
 * `entityLabel`: nome da parte alterada (ex.: "Documento"); `fieldLabel`/`formatValue`: textos de cada campo.
 */
export default function HistoryList({
  load,
  entityLabel,
  fieldLabel,
  formatValue,
}: {
  load: () => Promise<HistoryEntry[]>;
  entityLabel: (entity: string) => string | null;
  fieldLabel: (field: string) => string;
  formatValue: (field: string, value: unknown) => string;
}) {
  const t = useTranslations();
  const fmt = useFormatter();
  const tr = useTr();
  const [items, setItems] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    load()
      .then((h) => alive && setItems(h))
      .catch((e) => alive && setError(errorCode(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) return <div className="alert alert-error">{tr(error)}</div>;
  if (!items) return <p className="muted pad">{t('common.loading')}</p>;
  if (items.length === 0) return <p className="muted pad">{t('companies.history.none')}</p>;

  const show = (field: string, v: unknown) => (v === null || v === undefined || v === '' ? '—' : formatValue(field, v));

  return (
    <ol className="history">
      {items.map((h) => {
        const part = entityLabel(h.entity);
        return (
          <li key={h.id} className="history__item">
            <div className="history__head">
              <span className="strong">
                {part && `${part} · `}
                {t(`companies.history.${h.action}`)}
              </span>
              <span className="muted small">
                {fmt.dateTime(new Date(h.at), { dateStyle: 'short', timeStyle: 'short' })} ·{' '}
                {t('companies.history.by', { name: h.actorName ?? t('companies.history.system') })}
              </span>
            </div>
            {h.changes.length > 0 && (
              <ul className="history__changes">
                {h.changes.map((c) => (
                  <li key={c.field}>
                    <span className="muted">{fieldLabel(c.field)}:</span>{' '}
                    {h.action === 'insert' ? (
                      <ins>{show(c.field, c.after)}</ins>
                    ) : (
                      <>
                        <del>{show(c.field, c.before)}</del> → <ins>{show(c.field, c.after)}</ins>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}
