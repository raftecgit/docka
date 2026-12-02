import { defineRouting } from 'next-intl/routing';
import { LOCALES } from '@docka/shared';

export const routing = defineRouting({
  locales: [...LOCALES],
  defaultLocale: 'pt-BR',
  // o idioma fica na URL: /pt-BR/cadastros/empresas, /es/..., /en/...
  localePrefix: 'always',
});
