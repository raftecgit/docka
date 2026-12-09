import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import NcmScreen from '@/features/ncm/NcmScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'ncm' });
  return { title: t('title') };
}

/** Cadastros › Tabela NCM (consulta para quem vê os cadastros; importar exige ncm.import). */
export default async function NcmPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="ncm" />
      {can(me, 'registry.view') ? <NcmScreen /> : <Forbidden />}
    </main>
  );
}
