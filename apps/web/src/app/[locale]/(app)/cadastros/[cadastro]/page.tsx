import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { catalogBySlug, type CatalogKey } from '@docka/shared';
import RegistrySidebar from '@/components/RegistrySidebar';
import Forbidden from '@/components/Forbidden';
import CatalogScreen from '@/features/catalog/CatalogScreen';
import { can, getMe } from '@/lib/session';

type Params = Promise<{ locale: string; cadastro: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const { locale, cadastro } = await params;
  const def = catalogBySlug(cadastro);
  if (!def) return {};
  const t = await getTranslations({ locale, namespace: `catalog.${def.key}` });
  return { title: t('title') };
}

/** Telas dos cadastros genéricos: /cadastros/tipos-operacao, /cadastros/areas, /cadastros/navios… */
export default async function CatalogPage({ params }: { params: Params }) {
  const { locale, cadastro } = await params;
  setRequestLocale(locale);
  const def = catalogBySlug(cadastro);
  if (!def) notFound();
  const { me } = await getMe(locale);
  return (
    <main className="page page-with-sidebar">
      <RegistrySidebar current={def.key} />
      {can(me, def.viewPermission) ? (
        <CatalogScreen catalog={def.key as CatalogKey} canManage={!!def.managePermission && can(me, def.managePermission)} />
      ) : (
        <Forbidden />
      )}
    </main>
  );
}
