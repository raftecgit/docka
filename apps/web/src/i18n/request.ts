import { getRequestConfig } from 'next-intl/server';
import { hasLocale } from 'next-intl';
import { routing } from './routing';
import ptBR from '@docka/i18n/messages/pt-BR.json';
import es from '@docka/i18n/messages/es.json';
import en from '@docka/i18n/messages/en.json';

const CATALOGS = { 'pt-BR': ptBR, es, en } as const;

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;
  return {
    locale,
    messages: CATALOGS[locale],
    // Datas e horas sempre no fuso do terminal, em qualquer idioma.
    // Com várias instalações, vem de facilities.timezone da sessão.
    timeZone: 'America/Sao_Paulo',
  };
});
