import { Injectable } from '@nestjs/common';
import { IntlMessageFormat } from 'intl-messageformat';
import ptBR from '@docka/i18n/messages/pt-BR.json';
import es from '@docka/i18n/messages/es.json';
import en from '@docka/i18n/messages/en.json';

type Tree = { [k: string]: string | Tree };
const CATALOGS: Record<string, Tree> = { 'pt-BR': ptBR as Tree, es: es as Tree, en: en as Tree };
export const SUPPORTED = Object.keys(CATALOGS);
export const DEFAULT_LOCALE = 'pt-BR';

/** Traduz chaves dos catálogos compartilhados com a web (mesmos arquivos, mesmo formato ICU). */
@Injectable()
export class I18nService {
  private readonly cache = new Map<string, IntlMessageFormat>();

  /** Escolhe o idioma a partir do cabeçalho Accept-Language (ex.: "es-AR,es;q=0.9,en;q=0.8"). */
  resolve(acceptLanguage: string | undefined): string {
    const wanted = (acceptLanguage ?? '')
      .split(',')
      .map((part) => {
        const [tag, q] = part.trim().split(';q=');
        return { tag: tag.trim(), q: q ? Number(q) : 1 };
      })
      .filter((x) => x.tag)
      .sort((a, b) => b.q - a.q);
    for (const { tag } of wanted) {
      const exact = SUPPORTED.find((l) => l.toLowerCase() === tag.toLowerCase());
      if (exact) return exact;
      const base = tag.split('-')[0].toLowerCase();
      const byBase = SUPPORTED.find((l) => l.split('-')[0].toLowerCase() === base);
      if (byBase) return byBase;
    }
    return DEFAULT_LOCALE;
  }

  t(locale: string, key: string, values?: Record<string, unknown>): string {
    const lang = SUPPORTED.includes(locale) ? locale : DEFAULT_LOCALE;
    const raw = this.lookup(CATALOGS[lang], key) ?? this.lookup(CATALOGS[DEFAULT_LOCALE], key);
    if (raw === undefined) return key;
    const cacheKey = lang + '|' + key;
    let fmt = this.cache.get(cacheKey);
    if (!fmt) {
      fmt = new IntlMessageFormat(raw, lang);
      this.cache.set(cacheKey, fmt);
    }
    return String(fmt.format(values as Record<string, string>));
  }

  private lookup(tree: Tree, key: string): string | undefined {
    let node: string | Tree | undefined = tree;
    for (const part of key.split('.')) {
      if (node === undefined || typeof node === 'string') return undefined;
      node = node[part];
    }
    return typeof node === 'string' ? node : undefined;
  }
}
