import { redirect } from 'next/navigation';

/** Endereço antigo (SAV): leva para /agendamento, mantendo a tela. */
export default async function OldSavPage({ params }: { params: Promise<{ locale: string; slug?: string[] }> }) {
  const { locale, slug } = await params;
  redirect(`/${locale}/agendamento${slug?.length ? `/${slug.map(encodeURIComponent).join('/')}` : ''}`);
}
