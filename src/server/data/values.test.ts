import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { effectiveCopyValue } from '../../lib/value';
import { beCondition, type BeCondition } from '../brickeconomy/condition';
import { auditLog, beCopySync, setValues } from '../db/schema';
import { getCollection } from './collection';
import type { BuildState } from './completeness';
import { addCopies, freezeCopyValue } from './copies';
import { listLibrary } from './library';
import { parseLibraryFilters } from './library-filters';
import { createSet, type SetInput } from './sets';
import { createWorld, type TestWorld } from './test-helpers';
import { getSetValueView } from './values';

let w: TestWorld;
beforeEach(async () => {
  w = await createWorld();
});

let n = 0;
const mkSet = (over: Partial<SetInput> = {}) =>
  createSet(w.admin, {
    brandId: w.legoId,
    setNumber: String(1000 + n++),
    name: `Set ${n}`,
    ...over,
  });

const sync = (copyId: string, over: Partial<typeof beCopySync.$inferInsert> = {}) =>
  w.db.insert(beCopySync).values({
    householdId: w.admin.householdId,
    copyId,
    beItemId: 9000 + n++,
    sentSetNumber: '1000-1',
    sentCondition: 'new',
    sentAt: new Date('2026-12-09T20:00:00Z'),
    status: 'synced',
    beValueCents: 12_345,
    beValueAt: new Date('2026-12-09T20:00:00Z'),
    ...over,
  });

const lookup = (setId: string, over: Partial<typeof setValues.$inferInsert> = {}) =>
  w.db.insert(setValues).values({
    householdId: w.admin.householdId,
    setId,
    beSetNumber: '1000-1',
    status: 'ok',
    fetchedAt: new Date('2026-12-10T10:00:00Z'),
    valueNewCents: 13_144,
    valueUsedCents: 10_410,
    retailPriceUsCents: 11_999,
    ...over,
  });

describe('the value shown for a copy', () => {
  it("uses BrickEconomy's number for the copy when it was sent in the copy's current condition", async () => {
    const set = await mkSet({ retailPriceCents: 10_000 });
    const [copy] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    await sync(copy!.id, { sentCondition: 'new', beValueCents: 12_345 });
    const view = await getSetValueView(w.admin, set.id);
    expect(view.byCopy.get(copy!.id)).toMatchObject({
      cents: 12_345,
      source: 'be',
      readAt: new Date('2026-12-09T20:00:00Z'),
    });
  });

  it('ignores that number while a change of condition is waiting to be sent', async () => {
    const set = await mkSet({ retailPriceCents: 10_000 });
    const [copy] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    await sync(copy!.id, { sentCondition: 'used_complete', beValueCents: 7_000 });
    expect((await getSetValueView(w.admin, set.id)).byCopy.get(copy!.id)).toMatchObject({
      cents: 10_000,
      source: 'retail',
    });
  });

  it('ignores a row with no item id, or one that is not synced', async () => {
    const set = await mkSet({ retailPriceCents: 10_000 });
    const [a, b] = await addCopies(w.admin, set.id, { buildState: 'sealed' }, 2);
    await sync(a!.id, { beItemId: null });
    await sync(b!.id, { status: 'uncertain' });
    const view = await getSetValueView(w.admin, set.id);
    expect(view.byCopy.get(a!.id)?.source).toBe('retail');
    expect(view.byCopy.get(b!.id)?.source).toBe('retail');
  });

  it('keeps a number someone typed above BrickEconomy’s', async () => {
    const set = await mkSet();
    const [copy] = await addCopies(w.admin, set.id, { estimatedValueCents: 500 });
    await sync(copy!.id);
    expect((await getSetValueView(w.admin, set.id)).byCopy.get(copy!.id)).toMatchObject({
      cents: 500,
      source: 'own',
      readAt: null,
    });
  });

  it('falls back to the set lookup: new for a sealed copy, used or 75% of new for the rest', async () => {
    const set = await mkSet({ retailPriceCents: 9_000 });
    const [sealed] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    const [built] = await addCopies(w.admin, set.id, { buildState: 'built' });
    await lookup(set.id, { valueUsedCents: null });
    const view = await getSetValueView(w.admin, set.id);
    expect(view.byCopy.get(sealed!.id)).toMatchObject({ cents: 13_144, source: 'be_new' });
    expect(view.byCopy.get(built!.id)).toMatchObject({
      cents: Math.round(13_144 * 0.75),
      source: 'fallback_new',
    });
    await w.db.update(setValues).set({ valueUsedCents: 10_410 });
    expect((await getSetValueView(w.admin, set.id)).byCopy.get(built!.id)).toMatchObject({
      cents: 10_410,
      source: 'be_used',
    });
  });

  it('reports the set lookup, and keeps the last good numbers after a failed one', async () => {
    const set = await mkSet();
    await addCopies(w.admin, set.id, {});
    expect((await getSetValueView(w.admin, set.id)).market).toBeNull();
    await lookup(set.id);
    await w.db
      .update(setValues)
      .set({ status: 'error', lastError: 'BrickEconomy did not answer.' });
    const { market } = await getSetValueView(w.admin, set.id);
    expect(market).toMatchObject({
      status: 'error',
      valueNewCents: 13_144,
      valueUsedCents: 10_410,
      lastError: 'BrickEconomy did not answer.',
    });
  });

  it('does not count a lookup that never worked', async () => {
    const set = await mkSet({ retailPriceCents: 10_000 });
    const [copy] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    await lookup(set.id, {
      status: 'not_found',
      fetchedAt: null,
      valueNewCents: null,
      valueUsedCents: null,
      retailPriceUsCents: null,
    });
    expect((await getSetValueView(w.admin, set.id)).byCopy.get(copy!.id)?.source).toBe('retail');
  });

  it('is refused for kid profiles, and never reaches another household’s set', async () => {
    const set = await mkSet();
    await addCopies(w.admin, set.id, {});
    await expect(getSetValueView(w.kid, set.id)).rejects.toThrow();
    const view = await getSetValueView(w.other, set.id);
    expect(view.market).toBeNull();
    expect(view.byCopy.size).toBe(0);
  });

  it('copes with a set that does not exist', async () => {
    expect((await getSetValueView(w.admin, 'not-a-uuid')).byCopy.size).toBe(0);
    expect(
      (await getSetValueView(w.admin, '00000000-0000-4000-8000-000000000000')).byCopy.size,
    ).toBe(0);
  });
});

describe('every surface agrees on the value', () => {
  const states: BuildState[] = ['sealed', 'opened', 'built', 'mixed'];
  type Sync = 'none' | 'current' | 'stale';
  const cases: {
    name: string;
    state: BuildState;
    sync: Sync;
    looked: boolean;
    retail: number | null;
  }[] = [];
  for (const state of states)
    for (const s of ['none', 'current', 'stale'] as Sync[])
      for (const looked of [false, true])
        for (const retail of [null, 15_001])
          cases.push({
            name: `v${String(cases.length).padStart(2, '0')}`,
            state,
            sync: s,
            looked,
            retail,
          });

  const expectedCents = (c: (typeof cases)[number]) =>
    effectiveCopyValue({
      estimatedValueCents: null,
      sealed: c.state === 'sealed',
      retailPriceCents: c.retail,
      beCopyValueCents: c.sync === 'current' ? 12_345 : null,
      beSet: c.looked
        ? { valueNewCents: 13_144, valueUsedCents: null, retailPriceUsCents: 11_999 }
        : null,
    })?.cents ?? 0;

  it('sorts the library, totals the collection and shows the set page from one rule', async () => {
    let total = 0;
    for (const c of cases) {
      const set = await mkSet({ name: c.name, retailPriceCents: c.retail ?? undefined });
      const [copy] = await addCopies(w.admin, set.id, { buildState: c.state });
      const now: BeCondition = beCondition({ buildState: c.state, openMissingPieces: 0 });
      if (c.sync !== 'none') {
        const stale: BeCondition = now === 'new' ? 'used_complete' : 'new';
        await sync(copy!.id, { sentCondition: c.sync === 'current' ? now : stale });
      }
      if (c.looked) await lookup(set.id, { valueUsedCents: null });
      total += expectedCents(c);
      expect((await getSetValueView(w.admin, set.id)).byCopy.get(copy!.id)?.cents ?? 0).toBe(
        expectedCents(c),
      );
    }
    expect((await getCollection(w.admin)).estimatedCents).toBe(total);

    const order = cases
      .toSorted((a, b) => expectedCents(b) - expectedCents(a) || a.name.localeCompare(b.name))
      .map((c) => c.name);
    const filters = parseLibraryFilters({ sort: 'value' }, { allowValueSort: true });
    const one = await listLibrary(w.admin, filters);
    const two = await listLibrary(w.admin, { ...filters, page: 2 });
    expect([...one.tiles, ...two.tiles].map((t) => t.name)).toEqual(order);
  });
});

describe('freezing a value', () => {
  it('keeps the number shown as the copy’s own, dated today, and audits it', async () => {
    const set = await mkSet({ retailPriceCents: 10_000 });
    const [copy] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    await sync(copy!.id, { sentCondition: 'new', beValueCents: 12_345 });
    const row = await freezeCopyValue(w.member, copy!.id);
    expect(row.estimatedValueCents).toBe(12_345);
    expect(row.valuedOn).toBe(new Date().toISOString().slice(0, 10));
    // It is now the copy's own number, so BrickEconomy no longer moves it.
    await w.db.update(beCopySync).set({ beValueCents: 99_999 });
    expect((await getSetValueView(w.admin, set.id)).byCopy.get(copy!.id)).toMatchObject({
      cents: 12_345,
      source: 'own',
    });
    const trail = await w.db.select().from(auditLog).where(eq(auditLog.entityId, copy!.id));
    expect(trail.some((t) => JSON.stringify(t.changes).includes('12345'))).toBe(true);
  });

  it('refuses a copy that already has its own number, or no value at all', async () => {
    const set = await mkSet();
    const [own] = await addCopies(w.admin, set.id, { estimatedValueCents: 500 });
    await expect(freezeCopyValue(w.admin, own!.id)).rejects.toThrow('already has your own value');
    const [none] = await addCopies(w.admin, set.id, {});
    await expect(freezeCopyValue(w.admin, none!.id)).rejects.toThrow('no value to keep');
  });

  it('is not for kid profiles or another household’s copy', async () => {
    const set = await mkSet({ retailPriceCents: 10_000 });
    const [copy] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    await expect(freezeCopyValue(w.kid, copy!.id)).rejects.toThrow();
    await expect(freezeCopyValue(w.other, copy!.id)).rejects.toThrow('Copy not found');
  });
});
