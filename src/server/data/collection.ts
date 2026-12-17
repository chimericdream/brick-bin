import { and, asc, eq, sql } from 'drizzle-orm';

import { effectiveCopyValue, type ValueSource } from '../../lib/value';
import { currentBeValue } from '../brickeconomy/copy-value';
import { beCopySync, brands, copies, setValues, sets, themes } from '../db/schema';
import type { BuildState } from './completeness';
import type { DataContext } from './context';
import { assertNotRestricted, copyVisibilityCondition } from './visibility';

export interface Money {
  paidCents: number;
  estimatedCents: number;
}

export interface Breakdown extends Money {
  name: string;
  copies: number;
}

export interface CollectionSummary {
  sets: number;
  copies: number;
  /** Pieces in every copy: a 1,000-piece set owned twice counts 2,000. */
  pieces: number;
  paidCents: number;
  estimatedCents: number;
  /** Estimated minus paid, over copies that have both numbers (so it compares like with like). */
  differenceCents: number;
  /** How many copies have each number, so the totals can say what they cover. */
  copiesWithPrice: number;
  /** Copies with a value of any kind: their own, BrickEconomy's, or the retail-price fallback. */
  copiesWithEstimate: number;
  /** How many copies each kind of value stands behind, so the page can say where the total comes from. */
  valueSources: Partial<Record<ValueSource, number>>;
  byBrand: Breakdown[];
  byTheme: Breakdown[];
  byState: { state: BuildState; copies: number }[];
  /** Copies with no value at all, or whose own typed value was set more than a year ago. */
  staleValues: {
    copyId: string;
    setId: string;
    setName: string;
    estimatedCents: number | null;
    valuedOn: string | null;
  }[];
  sealed: { setId: string; name: string; copies: number }[];
  /** Every copy with no price paid, by set name. `position` of `of` is as the set page numbers it. */
  unpriced: {
    copyId: string;
    setId: string;
    setName: string;
    position: number;
    of: number;
    acquiredOn: string | null;
  }[];
  withMissing: { copies: number; pieces: number };
}

const STALE_DAYS = 365;

/**
 * The collection page: totals and breakdowns over every live copy this viewer can see. Money and the
 * collection page are for members and admins only, so a kid profile is refused here, not just hidden.
 */
export async function getCollection(
  ctx: DataContext,
  now = new Date(),
): Promise<CollectionSummary> {
  assertNotRestricted(ctx, 'the collection');

  const rows = await ctx.db
    .select({
      copyId: copies.id,
      setId: sets.id,
      setName: sets.name,
      brandName: brands.name,
      themeId: sets.themeId,
      pieceCount: sets.pieceCount,
      retail: sets.retailPriceCents,
      buildState: copies.buildState,
      paid: copies.pricePaidCents,
      estimated: copies.estimatedValueCents,
      valuedOn: copies.valuedOn,
      acquiredOn: copies.acquiredOn,
      missing: sql<number>`(select coalesce(sum(m.quantity), 0)::int from copy_missing_items m
        where m.copy_id = ${copies.id} and m.resolved_at is null)`,
      // What BrickEconomy has said, so the totals use the same number the set page shows.
      syncItemId: beCopySync.beItemId,
      syncStatus: beCopySync.status,
      syncCondition: beCopySync.sentCondition,
      syncValue: beCopySync.beValueCents,
      lookupAt: setValues.fetchedAt,
      lookupNew: setValues.valueNewCents,
      lookupUsed: setValues.valueUsedCents,
      lookupRetail: setValues.retailPriceUsCents,
    })
    .from(copies)
    .innerJoin(sets, eq(sets.id, copies.setId))
    .innerJoin(brands, eq(brands.id, sets.brandId))
    .leftJoin(beCopySync, eq(beCopySync.copyId, copies.id))
    .leftJoin(
      setValues,
      and(eq(setValues.setId, sets.id), eq(setValues.householdId, ctx.householdId)),
    )
    .where(and(copyVisibilityCondition(ctx)))
    // The set page's order, so "copy 2 of 3" means the same copy there.
    .orderBy(asc(copies.createdAt), asc(copies.id));

  const themeRows = await ctx.db
    .select({ id: themes.id, name: themes.name, parentId: themes.parentId })
    .from(themes)
    .where(eq(themes.householdId, ctx.householdId));
  const themeById = new Map(themeRows.map((t) => [t.id, t]));
  const rootName = (id: string | null): string => {
    const seen = new Set<string>();
    let cur = id ? themeById.get(id) : undefined;
    while (cur?.parentId && !seen.has(cur.id) && themeById.has(cur.parentId)) {
      seen.add(cur.id);
      cur = themeById.get(cur.parentId);
    }
    return cur?.name ?? 'No theme';
  };

  const bucket = (
    map: Map<string, Breakdown>,
    name: string,
    r: { paid: number | null; estimated: number | null },
  ) => {
    const b = map.get(name) ?? { name, copies: 0, paidCents: 0, estimatedCents: 0 };
    b.copies += 1;
    b.paidCents += r.paid ?? 0;
    b.estimatedCents += r.estimated ?? 0;
    map.set(name, b);
  };

  const brandMap = new Map<string, Breakdown>();
  const themeMap = new Map<string, Breakdown>();
  const stateCount = new Map<BuildState, number>();
  const setIds = new Set<string>();
  const sealedBySet = new Map<string, { setId: string; name: string; copies: number }>();
  const cutoff = new Date(now.getTime() - STALE_DAYS * 86_400_000).toISOString().slice(0, 10);

  let paidCents = 0;
  let estimatedCents = 0;
  let paidWithBoth = 0;
  let estimatedWithBoth = 0;
  let copiesWithPrice = 0;
  let copiesWithEstimate = 0;
  const valueSources: Partial<Record<ValueSource, number>> = {};
  let pieces = 0;
  const missing = { copies: 0, pieces: 0 };
  const stale: CollectionSummary['staleValues'] = [];
  const unpriced: Omit<CollectionSummary['unpriced'][number], 'of'>[] = [];
  const copiesPerSet = new Map<string, number>();

  for (const r of rows) {
    setIds.add(r.setId);
    const position = (copiesPerSet.get(r.setId) ?? 0) + 1;
    copiesPerSet.set(r.setId, position);
    pieces += r.pieceCount ?? 0;
    if (r.paid !== null) {
      paidCents += r.paid;
      copiesWithPrice++;
    } else {
      unpriced.push({
        copyId: r.copyId,
        setId: r.setId,
        setName: r.setName,
        position,
        acquiredOn: r.acquiredOn,
      });
    }
    // Own number first, then BrickEconomy's, then what the retail price implies (src/lib/value.ts).
    const value = effectiveCopyValue({
      estimatedValueCents: r.estimated,
      sealed: r.buildState === 'sealed',
      retailPriceCents: r.retail,
      beCopyValueCents: currentBeValue(
        r.syncItemId === null || r.syncStatus === null || r.syncCondition === null
          ? null
          : {
              beItemId: r.syncItemId,
              status: r.syncStatus,
              sentCondition: r.syncCondition,
              beValueCents: r.syncValue,
            },
        { buildState: r.buildState, openMissingPieces: r.missing },
      ),
      beSet: r.lookupAt
        ? {
            valueNewCents: r.lookupNew,
            valueUsedCents: r.lookupUsed,
            retailPriceUsCents: r.lookupRetail,
          }
        : null,
    });
    const worth = value?.cents ?? null;
    if (value) {
      estimatedCents += value.cents;
      copiesWithEstimate++;
      valueSources[value.source] = (valueSources[value.source] ?? 0) + 1;
    }
    if (r.paid !== null && worth !== null) {
      paidWithBoth += r.paid;
      estimatedWithBoth += worth;
    }
    bucket(brandMap, r.brandName, { paid: r.paid, estimated: worth });
    bucket(themeMap, rootName(r.themeId), { paid: r.paid, estimated: worth });
    stateCount.set(r.buildState, (stateCount.get(r.buildState) ?? 0) + 1);
    if (r.buildState === 'sealed') {
      const s = sealedBySet.get(r.setId) ?? { setId: r.setId, name: r.setName, copies: 0 };
      s.copies += 1;
      sealedBySet.set(r.setId, s);
    }
    if (r.missing > 0 && r.buildState !== 'sealed') {
      missing.copies += 1;
      missing.pieces += r.missing;
    }
    // A derived value is as fresh as the data behind it; only a typed number can go stale.
    const own = value?.source === 'own';
    if (!value || (own && (r.valuedOn === null || r.valuedOn < cutoff))) {
      stale.push({
        copyId: r.copyId,
        setId: r.setId,
        setName: r.setName,
        estimatedCents: worth,
        valuedOn: r.valuedOn,
      });
    }
  }

  const byValue = (a: Breakdown, b: Breakdown) =>
    b.estimatedCents - a.estimatedCents || b.copies - a.copies || a.name.localeCompare(b.name);

  return {
    sets: setIds.size,
    copies: rows.length,
    pieces,
    paidCents,
    estimatedCents,
    differenceCents: estimatedWithBoth - paidWithBoth,
    copiesWithPrice,
    copiesWithEstimate,
    valueSources,
    byBrand: [...brandMap.values()].toSorted(byValue),
    byTheme: [...themeMap.values()].toSorted(byValue),
    byState: [...stateCount]
      .map(([state, n]) => ({ state, copies: n }))
      .toSorted((a, b) => b.copies - a.copies),
    // Never valued first, then oldest.
    staleValues: stale
      .toSorted(
        (a, b) =>
          (a.valuedOn ?? '').localeCompare(b.valuedOn ?? '') || a.setName.localeCompare(b.setName),
      )
      .slice(0, 50),
    sealed: [...sealedBySet.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    unpriced: unpriced
      .map((u) => ({ ...u, of: copiesPerSet.get(u.setId) ?? 1 }))
      .toSorted(
        (a, b) =>
          a.setName.localeCompare(b.setName) ||
          a.setId.localeCompare(b.setId) ||
          a.position - b.position,
      ),
    withMissing: missing,
  };
}
