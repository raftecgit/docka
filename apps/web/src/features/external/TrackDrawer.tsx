'use client';

import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ContainerTrack } from '@docka/shared';
import { apiRequest } from '@/lib/api';
import { useLoader, useTr } from '@/components/registry/hooks';

/** Linha do tempo de um contêiner: entrada, presença de carga, registro, averbação, desembaraço, agendamento, saída. */
export default function TrackDrawer({ container, onClose }: { container: string; onClose: () => void }) {
  const t = useTranslations('external');
  const tr = useTr();
  const locale = useLocale();
  const fmt = useFormatter();
  const d = useLoader<ContainerTrack>(() => apiRequest(locale, `/external/containers/${container}`), [locale, container]);
  const done = d.data?.steps.filter((s) => s.at).length ?? 0;
  return (
    <aside className="drawer" aria-label={t('track.title', { container })}>
      <div className="drawer__head">
        <div className="drawer__title">
          <h2 className="mono">{container}</h2>
          {d.data && (
            <p className="muted small">
              {[d.data.isoType, d.data.full ? t('track.full') : t('track.empty'), d.data.vessel, d.data.client].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <button type="button" className="btn btn-small" onClick={onClose} aria-label={t('track.close')}>
          ✕
        </button>
      </div>
      <div className="drawer__body pad">
        {d.error && <div className="alert alert-error">{tr(d.error)}</div>}
        {d.data && (
          <>
            <ol className="ext-steps">
              {d.data.steps.map((s, i) => (
                <li key={s.key} className={s.at ? 'ext-step ext-step--done' : i === done ? 'ext-step ext-step--next' : 'ext-step'}>
                  <span className="ext-step__dot" aria-hidden />
                  <div>
                    <b>{t(`track.steps.${s.key}`)}</b>
                    <div className="small muted">
                      {s.at ? fmt.dateTime(new Date(s.at), { dateStyle: 'short', timeStyle: 'short' }) : t('track.pending')}
                      {s.detail ? ` · ${s.detail}` : ''}
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            {d.data.documents.length > 0 && (
              <>
                <h3 className="ext-h3">{t('track.documents')}</h3>
                <ul className="ext-docs">
                  {d.data.documents.map((x) => (
                    <li key={x.id}>
                      <span className="mono">
                        {x.type} {x.number}
                      </span>
                      {x.channel && <span className={`ext-channel ext-channel--${x.channel}`}>{t(`channel.${x.channel}`)}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
