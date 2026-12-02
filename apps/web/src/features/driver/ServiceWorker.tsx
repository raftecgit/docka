'use client';

import { useEffect } from 'react';

/** Registra o service worker (notificações no celular e a página "sem conexão"). */
export default function ServiceWorker() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }, []);
  return null;
}
