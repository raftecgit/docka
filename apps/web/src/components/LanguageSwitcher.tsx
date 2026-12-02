'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useTransition } from 'react';
import { routing } from '@/i18n/routing';
import { usePathname, useRouter } from '@/i18n/navigation';
import { apiRequest } from '@/lib/api';

/** Nomes sempre no próprio idioma, para quem não entende o idioma atual achar o seu. */
const NATIVE: Record<string, string> = { 'pt-BR': 'Português', es: 'Español', en: 'English' };

/** `persist`: com sessão aberta, grava o idioma no usuário (vale para e-mails, avisos e o app). */
export default function LanguageSwitcher({ persist = false }: { persist?: boolean }) {
  const t = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  return (
    <label className="lang-switch">
      <span className="sr-only">{t('language')}</span>
      <select
        value={locale}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value;
          if (persist) {
            void apiRequest(next, '/auth/me/locale', { method: 'PATCH', body: { locale: next }, redirectOn401: false }).catch(
              () => undefined,
            );
          }
          const search = typeof window !== 'undefined' ? window.location.search : '';
          startTransition(() => router.replace(pathname + search, { locale: next }));
        }}
      >
        {routing.locales.map((l) => (
          <option key={l} value={l} lang={l}>
            {NATIVE[l]}
          </option>
        ))}
      </select>
    </label>
  );
}
