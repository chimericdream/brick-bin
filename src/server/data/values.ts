import { and, eq } from 'drizzle-orm';

import { effectiveCopyValue, type CopyValue } from '../../lib/value';
import { currentBeValue } from '../brickeconomy/copy-value';
import { beCopySync, copies, setValues, sets } from '../db/schema';
import type { DataContext } from './context';
import { isUuid } from './ids';
import { openMissingByCopy } from './missing';
import { assertNotRestricted, copyVisibilityCondition } from './visibility';

/**
 * What BrickEconomy has told us a set is worth, for the set page. It is read from the single-set
 * lookup (`set/{number}`), not from the collection pull. Never shown to kid profiles.
 */
export interface SetMarket {
  valueNewCents: number | null;
  valueUsedCents: number | null;
  retired: boolean | null;
  fetchedAt: Date | null;
  /** `ok`, or why the last lookup did not work (the earlier numbers stay). */
  status: 'ok' | 'not_found' | 'error';
  lastError: string | null;
}

export interface DisplayedValue extends CopyValue {
  /** When BrickEconomy's number for this copy was read, when the value came from it. */
  readAt: Date | null;
}

export interface SetValueView {
  market: SetMarket | null;
  /** The value shown for each live copy of the set, by copy id. Copies with no value are absent. */
  byCopy: Map<string, DisplayedValue>;
}

/**
 * Everything the set page and "Freeze this value" need to agree on one number per copy: the copy's
 * own number, BrickEconomy's number for it, the set's lookup, and the retail price, in the order
 * `effectiveCopyValue` says.
 */
export async function getSetValueView(ctx: DataContext, setId: string): Promise<SetValueView> {
  assertNotRestricted(ctx, 'values');
  if (!isUuid(setId)) return { market: null, byCopy: new Map() };

  const [setRow] = await ctx.db
    .select({ retailPriceCents: sets.retailPriceCents })
    .from(sets)
    .where(and(eq(sets.id, setId), eq(sets.householdId, ctx.householdId)));
  if (!setRow) return { market: null, byCopy: new Map() };

  const [lookup] = await ctx.db
    .select()
    .from(setValues)
    .where(and(eq(setValues.householdId, ctx.householdId), eq(setValues.setId, setId)));
  const market: SetMarket | null = lookup
    ? {
        valueNewCents: lookup.valueNewCents,
        valueUsedCents: lookup.valueUsedCents,
        retired: lookup.retired,
        fetchedAt: lookup.fetchedAt,
        status: lookup.status,
        lastError: lookup.lastError,
      }
    : null;
  const beSet =
    lookup && lookup.fetchedAt
      ? {
          valueNewCents: lookup.valueNewCents,
          valueUsedCents: lookup.valueUsedCents,
          retailPriceUsCents: lookup.retailPriceUsCents,
        }
      : null;

  const rows = await ctx.db
    .select({
      id: copies.id,
      buildState: copies.buildState,
      estimated: copies.estimatedValueCents,
      sync: {
        beItemId: beCopySync.beItemId,
        status: beCopySync.status,
        sentCondition: beCopySync.sentCondition,
        beValueCents: beCopySync.beValueCents,
        beValueAt: beCopySync.beValueAt,
      },
    })
    .from(copies)
    .innerJoin(sets, eq(sets.id, copies.setId))
    .leftJoin(beCopySync, eq(beCopySync.copyId, copies.id))
    .where(and(eq(copies.setId, setId), copyVisibilityCondition(ctx)));
  const missing = await openMissingByCopy(
    ctx,
    rows.map((r) => r.id),
  );

  const byCopy = new Map<string, DisplayedValue>();
  for (const r of rows) {
    const sync = r.sync && r.sync.beItemId !== null ? r.sync : null;
    const beCopyValueCents = currentBeValue(sync, {
      buildState: r.buildState,
      openMissingPieces: missing.get(r.id) ?? 0,
    });
    const v = effectiveCopyValue({
      estimatedValueCents: r.estimated,
      sealed: r.buildState === 'sealed',
      retailPriceCents: setRow.retailPriceCents,
      beCopyValueCents,
      beSet,
    });
    if (v)
      byCopy.set(r.id, {
        ...v,
        readAt: v.source === 'be' ? (sync?.beValueAt ?? null) : null,
      });
  }
  return { market, byCopy };
}
