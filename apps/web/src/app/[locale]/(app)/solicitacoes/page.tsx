import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import RequestsApp from '@/features/requests/RequestsApp';
import { getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'requests' });
  return { title: t('title') };
}

/** Solicitações ao terminal: pedidos dos clientes e a fila de atendimento da equipe. */
export default async function RequestsPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ id?: string }> }) {
  const { locale } = await params;
  const { id } = await searchParams;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  const t = await getTranslations({ locale, namespace: 'requests' });
  const ok = !!me && (me.permissions.includes('requests.create') || me.permissions.includes('requests.handle'));
  return (
    <main className="page">
      {ok ? (
        <section className="content content--wide">
          <div className="page-head">
            <div>
              <h1>{t('title')}</h1>
            </div>
          </div>
          <RequestsApp me={{ permissions: me.permissions, facilityId: me.facility?.id ?? null }} openId={id && /^[0-9a-f-]{36}$/.test(id) ? id : null} />
        </section>
      ) : (
        <Forbidden />
      )}
    </main>
  );
}
