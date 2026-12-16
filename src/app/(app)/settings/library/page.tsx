import { notFound } from 'next/navigation';

import { requireContext } from '@/server/auth/current';
import { formatArticles } from '@/lib/sort-name';
import { getLibrarySettings } from '@/server/data/library-settings';

import { LibraryForm } from './LibraryForm';

export const dynamic = 'force-dynamic';

export default async function LibrarySettingsPage() {
  const { ctx } = await requireContext();
  if (ctx.viewer.role !== 'admin') notFound();
  const settings = await getLibrarySettings(ctx);
  return (
    <LibraryForm
      ignoreLeadingArticles={settings.ignoreLeadingArticles}
      leadingArticles={formatArticles(settings.leadingArticles)}
    />
  );
}
