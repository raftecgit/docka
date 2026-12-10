import { getTranslations, setRequestLocale } from 'next-intl/server';
import Forbidden from '@/components/Forbidden';
import FinanceApp from '@/features/finance/FinanceApp';
import { getMe } from '@/lib/session';

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'finance' });
  return { title: t('title') };
}

/** Financeiro: notas e documentos do billing para consulta, simulação de armazenagem e, para a equipe, a base e a tabela. */
export default async function FinancePage({ params }: { params: Promise<{ locale: string; slug?: string[] }> }) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const { me } = await getMe(locale);
  const ok = !!me && (me.permissions.includes('finance.portal') || me.permissions.includes('finance.manage'));
  return <main className="page">{ok ? <FinanceApp slug={slug?.[0] ?? null} me={{ permissions: me.permissions, facilityId: me.facility?.id ?? null }} /> : <Forbidden />}</main>;
}
