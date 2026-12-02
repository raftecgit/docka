import { getTranslations } from 'next-intl/server';

export default async function Forbidden() {
  const t = await getTranslations('errors');
  return (
    <section className="content">
      <div className="card forbidden">{t('forbidden')}</div>
    </section>
  );
}
