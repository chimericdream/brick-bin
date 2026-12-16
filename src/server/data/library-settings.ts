import { eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';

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

/** The same words, whatever their order: a re-ordered list is not a change. */
const sameWords = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');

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

/**
 * What the settings form sends. The words are optional because the browser leaves out a disabled
 * field; the rules for the words themselves are in `parseArticles`.
 */
const settingsInput = z.object({
  ignoreLeadingArticles: z.boolean(),
  leadingArticles: z.string().max(500).optional(),
});

/**
 * Admins only: the setting changes how every person's library is ordered. Takes the form's raw
 * fields and validates them here. A save that changes nothing writes nothing. Audited.
 */
export async function updateLibrarySettings(ctx: DataContext, raw: unknown): Promise<void> {
  assertAdmin(ctx);
  const input = settingsInput.parse(raw);
  const typed = parseArticles(input.leadingArticles ?? '');
  if (input.ignoreLeadingArticles && typed.length === 0) {
    throw new Error('List at least one word to skip, or turn the setting off.');
  }
  await ctx.db.transaction(async (tx) => {
    // One save at a time per household, also the very first one (there is no row to lock yet), so
    // a save that leaves the words out cannot overwrite words another save just wrote.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${ctx.householdId}::text))`);
    const [before] = await tx
      .select({
        ignoreLeadingArticles: librarySettings.ignoreLeadingArticles,
        leadingArticles: librarySettings.leadingArticles,
      })
      .from(librarySettings)
      .where(eq(librarySettings.householdId, ctx.householdId));
    const was = before ?? DEFAULTS;
    // With no words typed (the switch is off), the saved words stay.
    const next: LibrarySettings = {
      ignoreLeadingArticles: input.ignoreLeadingArticles,
      leadingArticles: typed.length ? typed : was.leadingArticles,
    };
    const changes: Record<string, [unknown, unknown]> = {};
    if (was.ignoreLeadingArticles !== next.ignoreLeadingArticles) {
      changes.ignoreLeadingArticles = [was.ignoreLeadingArticles, next.ignoreLeadingArticles];
    }
    if (!sameWords(was.leadingArticles, next.leadingArticles)) {
      changes.leadingArticles = [was.leadingArticles.join(', '), next.leadingArticles.join(', ')];
    }
    if (Object.keys(changes).length === 0) return;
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
    await recordAudit(tx, ctx, {
      entityType: 'library_settings',
      entityId: ctx.householdId,
      action: before ? 'update' : 'create',
      changes,
    });
  });
}
