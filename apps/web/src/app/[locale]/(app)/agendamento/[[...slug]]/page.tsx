import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import SavApp from '@/features/sav/SavApp';
import { getMe } from '@/lib/session';

const SAV_PERMS = ['sav.registration', 'sav.nf', 'sav.booking', 'sav.averbacao', 'sav.release'];

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'sav' });
  return { title: t('title') };
}

/** Agendamento (antigo SAV): registro eletrônico, notas fiscais, booking de carga solta, averbação e liberação documental. */
export default async function SavPage({ params }: { params: Promise<{ locale: string; slug?: string[] }> }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  const ok = !!me && SAV_PERMS.some((p) => me.permissions.includes(p));
  return (
    <main className="page">
      {ok ? <SavApp slug={slug?.[0] ?? null} me={{ permissions: me.permissions, roleCode: me.role?.code ?? null, facilityId: me.facility?.id ?? null }} /> : <Forbidden />}
    </main>
  );
}
