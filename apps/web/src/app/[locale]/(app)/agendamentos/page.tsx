import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import AppointmentsScreen from '@/features/appointments/AppointmentsScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'appointments' });
  return { title: t('title') };
}

export default async function AppointmentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string).slice(0, 60) : undefined);
  setRequestLocale(locale);
  const { me } = await getMe(locale);

  return (
    <main className="page">
      {can(me, 'appointments.view') ? (
        <AppointmentsScreen canCreate={can(me, 'appointments.create')} canCancel={can(me, 'appointments.cancel')} defaultFacilityId={me?.facility?.id ?? null}
          initial={{ date: one('date'), q: one('q'), id: one('id') }}
        />
      ) : (
        <Forbidden />
      )}
    </main>
  );
}
