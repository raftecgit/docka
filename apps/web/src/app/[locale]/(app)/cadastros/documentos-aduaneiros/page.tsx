import { getTranslations, setRequestLocale } from 'next-intl/server';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import CustomsDocsScreen from '@/features/external/CustomsDocsScreen';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'customs' });
  return { title: t('title') };
}

/** Cadastros › Documentos aduaneiros (equipe do terminal: customs.docs). */
export default async function CustomsDocsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current="customsDocs" />
      {can(me, 'customs.docs') ? <CustomsDocsScreen facilityId={me?.facility?.id ?? ''} /> : <Forbidden />}
    </main>
  );
}
