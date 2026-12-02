'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import type { RefOption } from '@docka/shared';
import { ApiFailure, apiRequest } from '@/lib/api';
import { errorCode, useLoader } from '@/components/registry/hooks';
import { todayIn } from '../slots/ztime';

export const TZ = 'America/Sao_Paulo';

/** Instalação + dia, com recarga a cada minuto. */
export function useFacilityDay<T>(defaultFacilityId: string | null, path: string) {
  const locale = useLocale();
  const facilities = useLoader<RefOption[]>(() => apiRequest(locale, '/catalog-options/facilities'), [locale]);
  const [facilityId, setFacilityId] = useState(defaultFacilityId ?? '');
  useEffect(() => {
    if (!facilityId && facilities.data?.length) setFacilityId(facilities.data[0].id);
  }, [facilities.data, facilityId]);
  const [date, setDate] = useState(() => todayIn(TZ));
  const board = useLoader<T | null>(() => (facilityId ? apiRequest(locale, `${path}?facilityId=${facilityId}&date=${date}`) : Promise.resolve(null)), [locale, facilityId, date]);
  useEffect(() => {
    const h = setInterval(() => void board.reload(), 60000);
    return () => clearInterval(h);
  });
  return { locale, facilities, facilityId, setFacilityId, date, setDate, board };
}

/** Mensagem de erro já traduzida pelo servidor (com os valores), ou a chave traduzida aqui. */
export function errText(e: unknown, tr: (code: string) => string) {
  return e instanceof ApiFailure && e.error.message && !e.error.fields ? e.error.message : tr(errorCode(e));
}
