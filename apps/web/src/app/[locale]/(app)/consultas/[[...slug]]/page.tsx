import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import ExternalApp from '@/features/external/ExternalApp';
import { can, getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'external' });
  return { title: t('title') };
}

/** Consultas do portal externo: importador/exportador, despachante, armador, operador logístico, TRA e Receita. */
export default async function ExternalPage({ params }: { params: Promise<{ locale: string; slug?: string[] }> }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  return <main className="page">{can(me, 'partner.portal') ? <ExternalApp slug={slug?.[0] ?? null} /> : <Forbidden />}</main>;
}
