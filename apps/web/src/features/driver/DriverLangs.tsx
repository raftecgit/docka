'use client';

import { useLocale } from 'next-intl';
import { apiRequest } from '@/lib/api';

const LANGS = [
  { code: 'pt-BR', label: 'Português' },
  { code: 'es', label: 'Español' },
  { code: 'en', label: 'English' },
];

/** Troca de idioma do app do motorista (com sessão, também grava a preferência dele). */
export default function DriverLangs({ path, persist = false }: { path: string; persist?: boolean }) {
  const locale = useLocale();
  const go = async (code: string) => {
    if (code === locale) return;
    if (persist) await apiRequest(code, '/driver/locale', { method: 'PATCH', body: { locale: code } }).catch(() => undefined);
    document.cookie = `NEXT_LOCALE=${code}; path=/; max-age=31536000; samesite=lax`;
    window.location.assign(`/${code}${path}`);
  };
  return (
    <nav className="drv-langs" aria-label="Idioma / Language">
      {LANGS.map((l) => (
        <button key={l.code} type="button" aria-current={l.code === locale ? 'true' : undefined} className={l.code === locale ? 'drv-lang drv-lang--on' : 'drv-lang'} onClick={() => void go(l.code)}>
          {l.label}
        </button>
      ))}
    </nav>
  );
}
