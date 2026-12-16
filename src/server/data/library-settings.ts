import { eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { DEFAULT_ARTICLES, parseArticles, sortNamePattern } from '../../lib/sort-name';
import { librarySettings } from '../db/schema';
import { recordAudit } from './audit';
import type { DataContext } from './context';
import { assertAdmin } from './visibility';

export interface LibrarySettings {
  ignoreLeadingArticles: boolean;
  leadingArticles: string[];
}

/** What a household has before anyone saves: names sort exactly as typed. */
const DEFAULTS: LibrarySettings = {
  ignoreLeadingArticles: false,
  leadingArticles: DEFAULT_ARTICLES,
};

export async function getLibrarySettings(ctx: DataContext): Promise<LibrarySettings> {
  const [row] = await ctx.db
    .select({
      ignoreLeadingArticles: librarySettings.ignoreLeadingArticles,
      leadingArticles: librarySettings.leadingArticles,
    })
    .from(librarySettings)
    .where(eq(librarySettings.householdId, ctx.householdId));
  return row ?? DEFAULTS;
}

/** The words a name sort skips right now: none while the switch is off. */
export const activeArticles = (s: LibrarySettings) =>
  s.ignoreLeadingArticles ? s.leadingArticles : [];

/**
 * The key a set's name sorts by: lowercase, without a leading article when the household asked for
 * that. The SQL twin of `sortName` in `src/lib/sort-name.ts`.
 */
export function nameSortKey(column: PgColumn, articles: string[]): SQL {
  const pattern = sortNamePattern(articles);
  return pattern
    ? sql`lower(regexp_replace(${column}, ${pattern}, '', 'i'))`
    : sql`lower(${column})`;
}

/** Admins only: the setting changes how every person's library is ordered. Audited. */
export async function updateLibrarySettings(
  ctx: DataContext,
  input: { ignoreLeadingArticles: boolean; leadingArticles: string },
): Promise<void> {
  assertAdmin(ctx);
  const words = parseArticles(input.leadingArticles);
  if (input.ignoreLeadingArticles && words.length === 0) {
    throw new Error('List at least one word to skip, or turn the setting off.');
  }
  await ctx.db.transaction(async (tx) => {
    const [before] = await tx
      .select({
        ignoreLeadingArticles: librarySettings.ignoreLeadingArticles,
        leadingArticles: librarySettings.leadingArticles,
      })
      .from(librarySettings)
      .where(eq(librarySettings.householdId, ctx.householdId));
    const was = before ?? DEFAULTS;
    // Turning the switch off with an empty box keeps the words that were saved.
    const leadingArticles = words.length ? words : was.leadingArticles;
    const next: LibrarySettings = {
      ignoreLeadingArticles: input.ignoreLeadingArticles,
      leadingArticles,
    };
    await tx
      .insert(librarySettings)
      .values({
        householdId: ctx.householdId,
        ...next,
        createdByUserId: ctx.viewer.userId,
        updatedByUserId: ctx.viewer.userId,
      })
      .onConflictDoUpdate({
        target: librarySettings.householdId,
        set: { ...next, updatedByUserId: ctx.viewer.userId, updatedAt: new Date() },
      });
    const changes: Record<string, [unknown, unknown]> = {};
    if (was.ignoreLeadingArticles !== next.ignoreLeadingArticles) {
      changes.ignoreLeadingArticles = [was.ignoreLeadingArticles, next.ignoreLeadingArticles];
    }
    if (was.leadingArticles.join(',') !== next.leadingArticles.join(',')) {
      changes.leadingArticles = [was.leadingArticles.join(', '), next.leadingArticles.join(', ')];
    }
    if (Object.keys(changes).length) {
      await recordAudit(tx, ctx, {
        entityType: 'library_settings',
        entityId: ctx.householdId,
        action: before ? 'update' : 'create',
        changes,
      });
    }
  });
}
