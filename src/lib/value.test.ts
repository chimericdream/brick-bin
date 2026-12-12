import { describe, expect, it } from 'vitest';

import { effectiveCopyValue, USED_FALLBACK_RATIO, VALUE_SOURCE_LABEL } from './value';

const base = { estimatedValueCents: null, sealed: false, retailPriceCents: null };

describe('effectiveCopyValue', () => {
  it('uses the number a person typed over everything else', () => {
    expect(
      effectiveCopyValue({
        ...base,
        estimatedValueCents: 12_300,
        sealed: true,
        retailPriceCents: 99_999,
        beCopyValueCents: 50_000,
        beSet: { valueNewCents: 70_000, valueUsedCents: 40_000, retailPriceUsCents: 1 },
      }),
    ).toEqual({ cents: 12_300, source: 'own' });
  });

  it('treats a typed zero as a value, not as nothing', () => {
    expect(
      effectiveCopyValue({ ...base, estimatedValueCents: 0, retailPriceCents: 5_000 }),
    ).toEqual({ cents: 0, source: 'own' });
  });

  it("prefers BrickEconomy's number for this exact copy over the set figures", () => {
    expect(
      effectiveCopyValue({
        ...base,
        retailPriceCents: 10_000,
        beCopyValueCents: 70_000,
        beSet: { valueNewCents: 95_000, valueUsedCents: null, retailPriceUsCents: null },
      }),
    ).toEqual({ cents: 70_000, source: 'be' });
  });

  describe('a sealed copy', () => {
    it("is worth BrickEconomy's new value, else the retail price", () => {
      const beSet = { valueNewCents: 95_000, valueUsedCents: 60_000, retailPriceUsCents: 84_999 };
      expect(
        effectiveCopyValue({ ...base, sealed: true, retailPriceCents: 80_000, beSet }),
      ).toEqual({
        cents: 95_000,
        source: 'be_new',
      });
      expect(effectiveCopyValue({ ...base, sealed: true, retailPriceCents: 80_000 })).toEqual({
        cents: 80_000,
        source: 'retail',
      });
    });

    it("falls back to BrickEconomy's US retail price only when the set has none of its own", () => {
      const beSet = { valueNewCents: null, valueUsedCents: null, retailPriceUsCents: 84_999 };
      expect(effectiveCopyValue({ ...base, sealed: true, beSet })).toEqual({
        cents: 84_999,
        source: 'retail',
      });
      expect(
        effectiveCopyValue({ ...base, sealed: true, retailPriceCents: 70_000, beSet }),
      ).toEqual({
        cents: 70_000,
        source: 'retail',
      });
    });

    it('is not valued when nothing is known', () => {
      expect(effectiveCopyValue({ ...base, sealed: true })).toBeNull();
    });

    it('never uses the used value', () => {
      const beSet = { valueNewCents: null, valueUsedCents: 1_000, retailPriceUsCents: null };
      expect(effectiveCopyValue({ ...base, sealed: true, beSet })).toBeNull();
    });
  });

  describe('a copy that is not sealed', () => {
    it("is worth BrickEconomy's used value for the set when it has one", () => {
      const beSet = { valueNewCents: 90_000, valueUsedCents: 50_000, retailPriceUsCents: null };
      expect(effectiveCopyValue({ ...base, retailPriceCents: 25_000, beSet })).toEqual({
        cents: 50_000,
        source: 'be_used',
      });
    });

    it('is worth the used fraction of the new value when only that is known', () => {
      const beSet = { valueNewCents: 95_000, valueUsedCents: null, retailPriceUsCents: null };
      expect(effectiveCopyValue({ ...base, retailPriceCents: 25_000, beSet })).toEqual({
        cents: Math.round(95_000 * USED_FALLBACK_RATIO),
        source: 'fallback_new',
      });
    });

    it('is worth the used fraction of the retail price when BrickEconomy has nothing', () => {
      expect(effectiveCopyValue({ ...base, retailPriceCents: 20_000 })).toEqual({
        cents: 15_000,
        source: 'fallback_retail',
      });
      // Rounds to whole cents.
      expect(effectiveCopyValue({ ...base, retailPriceCents: 15_001 })?.cents).toBe(11_251);
    });

    it('is not valued when nothing is known', () => {
      expect(effectiveCopyValue(base)).toBeNull();
      expect(
        effectiveCopyValue({
          ...base,
          beSet: { valueNewCents: null, valueUsedCents: null, retailPriceUsCents: null },
        }),
      ).toBeNull();
    });

    it('is the same for every build state that is not sealed', () => {
      // The function only sees "sealed or not"; this documents that on purpose.
      expect(effectiveCopyValue({ ...base, retailPriceCents: 10_000 })).toEqual({
        cents: 7_500,
        source: 'fallback_retail',
      });
    });
  });

  it('labels every source, so a derived number never looks typed', () => {
    expect(VALUE_SOURCE_LABEL.fallback_retail).toBe('Estimated at 75% of retail');
    expect(VALUE_SOURCE_LABEL.fallback_new).toBe('Estimated at 75% of new');
    expect(Object.keys(VALUE_SOURCE_LABEL).toSorted()).toEqual(
      ['be', 'be_new', 'be_used', 'fallback_new', 'fallback_retail', 'own', 'retail'].toSorted(),
    );
  });
});
