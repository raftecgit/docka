'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ApiFailure } from '@/lib/api';

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** Mensagem curta no canto da tela, some sozinha. */
export function useToast(): [string | null, (msg: string) => void] {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);
  return [toast, setToast];
}

/** Traduz um código vindo da API; se não for chave conhecida, mensagem genérica. */
export function useTr() {
  const t = useTranslations();
  return useCallback((code: string, values?: Record<string, string | number>) => (t.has(code) ? t(code, values) : t('errors.generic')), [t]);
}

export const errorCode = (e: unknown) => (e instanceof ApiFailure ? e.error.code : 'errors.generic');

/** Carrega uma lista paginada; descarta respostas antigas quando o filtro muda rápido. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const run = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    try {
      const r = await load();
      if (my === seq.current) {
        setData(r);
        setError(null);
      }
    } catch (e) {
      if (my === seq.current) setError(errorCode(e));
    } finally {
      if (my === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void run();
  }, [run]);
  return { data, error, loading, reload: run, setData };
}

/** Pergunta antes de descartar alterações não salvas. */
export const confirmDiscard = (dirty: boolean, message: string) => !dirty || window.confirm(message);
