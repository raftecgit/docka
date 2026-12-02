'use client';

import { useFormatter, useTranslations } from 'next-intl';

export default function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const t = useTranslations('common');
  const fmt = useFormatter();
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <div className="pager">
      <span className="muted">{t('pagination', { from: fmt.number(from), to: fmt.number(to), total: fmt.number(total) })}</span>
      <div className="pager__buttons">
        <button type="button" className="btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          ‹ {t('previous')}
        </button>
        <button type="button" className="btn" disabled={to >= total} onClick={() => onPage(page + 1)}>
          {t('next')} ›
        </button>
      </div>
    </div>
  );
}
