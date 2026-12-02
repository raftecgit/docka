import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import ServiceWorker from '@/features/driver/ServiceWorker';

/** App do motorista: web app para celular (pode ser "instalado" na tela inicial). */
export const metadata: Metadata = {
  title: { template: '%s · Docka', default: 'Docka Motorista' },
  manifest: '/motorista.webmanifest',
  appleWebApp: { capable: true, title: 'Docka', statusBarStyle: 'black-translucent' },
  icons: { apple: '/icons/apple-touch-icon.png' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#10233a',
};

export default async function DriverLayout({ children, params }: { children: ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <div className="drv">
      <ServiceWorker />
      {children}
    </div>
  );
}
