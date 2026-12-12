/**
 * What a copy is worth, in one place. Every surface that shows or adds up a copy's value (the set
 * page, the collection totals, the library sort) goes through `effectiveCopyValue`, so they cannot
 * disagree. docs/BRICKECONOMY_PLAN.md section 6 has the reasoning.
 *
 * The value is derived when it is read. Nothing here is ever written into a copy, and a number a
 * person typed always wins.
 */

/**
 * A copy that is not sealed is worth this fraction of the new-in-box price when neither the person
 * nor BrickEconomy has given a number for it. (Chosen 2026-12-12: BrickEconomy's own used discount
 * ran 83% to 88% in the samples, and this is the cautious side of that.)
 */
export const USED_FALLBACK_RATIO = 0.75;

export type ValueSource =
  /** The number a person typed on the copy. */
  | 'own'
  /** BrickEconomy's value for this exact copy, from the collection pull. */
  | 'be'
  /** A sealed copy at BrickEconomy's new value for the set. */
  | 'be_new'
  /** A non-sealed copy at BrickEconomy's used value for the set. */
  | 'be_used'
  /** A sealed copy at the set's retail price. */
  | 'retail'
  /** A non-sealed copy at `USED_FALLBACK_RATIO` of BrickEconomy's new value. */
  | 'fallback_new'
  /** A non-sealed copy at `USED_FALLBACK_RATIO` of the set's retail price. */
  | 'fallback_retail';

export interface CopyValueInput {
  /** `copies.estimated_value_cents`: what a person typed. */
  estimatedValueCents: number | null;
  /** Only a sealed copy is worth the new price. Every other build state counts as used. */
  sealed: boolean;
  /** `sets.retail_price_cents`. */
  retailPriceCents: number | null;
  /** BrickEconomy's value for this copy, already checked against the condition last sent. */
  beCopyValueCents?: number | null;
  /** BrickEconomy's figures for the set (the single-set lookup). */
  beSet?: {
    valueNewCents: number | null;
    valueUsedCents: number | null;
    retailPriceUsCents: number | null;
  } | null;
}

export interface CopyValue {
  cents: number;
  source: ValueSource;
}

/**
 * The first rule that applies wins:
 *
 * 1. the copy's own number;
 * 2. BrickEconomy's value for this exact copy;
 * 3. a sealed copy: the new-in-box price (BrickEconomy's, else the retail price);
 * 4. a non-sealed copy: BrickEconomy's used value for the set;
 * 5. a non-sealed copy: `USED_FALLBACK_RATIO` of the new-in-box price;
 * 6. nothing, which the app shows as "Not valued".
 */
export function effectiveCopyValue(i: CopyValueInput): CopyValue | null {
  if (i.estimatedValueCents !== null) return { cents: i.estimatedValueCents, source: 'own' };
  if (i.beCopyValueCents != null) return { cents: i.beCopyValueCents, source: 'be' };

  const be = i.beSet ?? null;
  const beNew = be?.valueNewCents ?? null;
  const retail = i.retailPriceCents ?? be?.retailPriceUsCents ?? null;

  if (i.sealed) {
    if (beNew !== null) return { cents: beNew, source: 'be_new' };
    if (retail !== null) return { cents: retail, source: 'retail' };
    return null;
  }
  if (be?.valueUsedCents != null) return { cents: be.valueUsedCents, source: 'be_used' };
  if (beNew !== null)
    return { cents: Math.round(beNew * USED_FALLBACK_RATIO), source: 'fallback_new' };
  if (retail !== null)
    return { cents: Math.round(retail * USED_FALLBACK_RATIO), source: 'fallback_retail' };
  return null;
}

const percent = Math.round(USED_FALLBACK_RATIO * 100);

/** The short label shown beside a value, so nobody mistakes a derived number for a typed one. */
export const VALUE_SOURCE_LABEL: Record<ValueSource, string> = {
  own: 'Your value',
  be: 'BrickEconomy',
  be_new: 'BrickEconomy, new',
  be_used: 'BrickEconomy, used',
  retail: 'Retail price',
  fallback_new: `Estimated at ${percent}% of new`,
  fallback_retail: `Estimated at ${percent}% of retail`,
};
