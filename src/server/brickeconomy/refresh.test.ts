import { beforeEach, describe, expect, it } from 'vitest';

import { getBeRun, listRefreshCandidates, startBeRun } from '../data/be-sync';
import { addCopies } from '../data/copies';
import { createSet } from '../data/sets';
import { createWorld, type TestWorld } from '../data/test-helpers';
import { setValues } from '../db/schema';
import { createBrand } from '../data/brands';
import { FakeBe } from './fake-be';
import { runRefresh, type RefreshOptions } from './refresh';
import { runSync, type RunDeps } from './run';

let w: TestWorld;
let be: FakeBe;
let clock: Date;
let n: number;

beforeEach(async () => {
  w = await createWorld();
  be = new FakeBe();
  clock = new Date('2026-12-12T12:00:00Z');
  n = 0;
});

const deps = (): RunDeps => ({
  api: be.api(),
  now: () => new Date(clock),
  sleep: async () => undefined,
});

async function lego(copies = 1, name?: string) {
  const setNumber = String(20000 + ++n);
  be.knownSets.add(`${setNumber}-1`);
  const set = await createSet(w.admin, {
    brandId: w.legoId,
    setNumber,
    name: name ?? `Invented ${setNumber}`,
  });
  if (copies > 0) await addCopies(w.admin, set.id, { buildState: 'built' }, copies);
  return set;
}

const refresh = async (opts: RefreshOptions = {}) => {
  const id = await startBeRun(w.admin, 'refresh', clock);
  await runRefresh(w.admin, id, deps(), opts);
  return (await getBeRun(w.admin, id))!;
};
const stored = () => w.db.select().from(setValues);
const day = (d: number) => new Date(clock.getTime() + d * 86_400_000);

describe('refreshing sets one at a time', () => {
  it('looks up each set with a live LEGO copy and keeps the values', async () => {
    be.setUsedValue = 50_000;
    const a = await lego();
    await lego(0);
    const run = await refresh();
    expect(run).toMatchObject({
      status: 'succeeded',
      lookups: 1,
      notFound: 0,
      quotaBefore: 100,
      quotaAfter: 99,
    });
    expect(await stored()).toEqual([
      expect.objectContaining({
        setId: a.id,
        beSetNumber: `${a.setNumber}-1`,
        status: 'ok',
        valueNewCents: 10_000,
        valueUsedCents: 50_000,
        retailPriceUsCents: 9_999,
        retired: true,
      }),
    ]);
  });

  it('leaves off-brand sets and sets BrickEconomy cannot be asked about alone', async () => {
    const other = await createBrand(w.admin, { name: 'Mould King' });
    const off = await createSet(w.admin, { brandId: other.id, setNumber: '31211', name: 'Off' });
    await addCopies(w.admin, off.id, {});
    const odd = await createSet(w.admin, { brandId: w.legoId, setNumber: 'C61042W', name: 'Odd' });
    await addCopies(w.admin, odd.id, {});
    expect(await listRefreshCandidates(w.admin)).toEqual([]);
    expect((await refresh()).lookups).toBe(0);
  });

  it('takes never-fetched sets first, then the stalest, and keeps ten calls back', async () => {
    for (let i = 0; i < 100; i++) await lego();
    const first = await refresh();
    expect(first.lookups).toBe(90);
    expect(be.used).toBe(90);

    be.used = 0; // the next day: the ten never fetched go first, then the stalest of the rest
    clock = day(1);
    const second = await refresh();
    expect(second.lookups).toBe(90);
    expect((await stored()).length).toBe(100);
    expect((await stored()).filter((v) => v.fetchedAt?.getTime() === clock.getTime())).toHaveLength(
      90,
    );
  });

  it('covers a larger collection over several days, and never asks about the same set twice in a day', async () => {
    for (let i = 0; i < 120; i++) await lego();
    await refresh(); // day 0: 90
    be.used = 0;
    clock = new Date(clock.getTime() + 3_600_000);
    const sameDay = await refresh();
    // Only the 30 never fetched; the 90 done an hour ago are within BrickEconomy's 24-hour cache.
    expect(sameDay.lookups).toBe(30);
    expect((await stored()).length).toBe(120);
  });

  it('honours a requested count', async () => {
    for (let i = 0; i < 10; i++) await lego();
    expect((await refresh({ requested: 3 })).lookups).toBe(3);
  });

  it('does only the sets it is told to', async () => {
    const a = await lego();
    await lego();
    const run = await refresh({ setIds: [a.id] });
    expect(run.lookups).toBe(1);
    expect((await stored()).map((v) => v.setId)).toEqual([a.id]);
  });

  it('skips sets whose copies the collection pull already values', async () => {
    const a = await lego();
    await lego();
    const id = await startBeRun(w.admin, 'sync', clock);
    await runSync(w.admin, id, deps()); // pushes both sets, pulls their values
    be.calls = [];
    const run = await refresh();
    expect(run.lookups).toBe(0);
    expect(be.calls).toEqual([]);
    expect(await stored()).toEqual([]);
    expect(a.id).toBeTruthy();
  });

  it('still looks up a pulled set when it is picked by name', async () => {
    const a = await lego();
    const id = await startBeRun(w.admin, 'sync', clock);
    await runSync(w.admin, id, deps());
    be.calls = [];
    const run = await refresh({ setIds: [a.id] });
    expect(run.lookups).toBe(1);
    expect((await stored()).map((v) => v.setId)).toEqual([a.id]);
  });

  it('records a set BrickEconomy does not know, and does not ask again for 30 days', async () => {
    const set = await createSet(w.admin, { brandId: w.legoId, setNumber: '99999', name: 'Nope' });
    await addCopies(w.admin, set.id, {});
    const run = await refresh();
    expect(run).toMatchObject({ status: 'succeeded', lookups: 1, notFound: 1 });
    expect((await stored())[0]).toMatchObject({ status: 'not_found', fetchedAt: null });

    be.calls = [];
    clock = day(29);
    await refresh();
    expect(be.calls).toEqual([]);
    clock = day(31);
    await refresh();
    expect(be.calls).toEqual(['set']);
  });

  it('keeps the last good values when a later lookup fails', async () => {
    await lego();
    await refresh();
    be.faults.set = ['general'];
    clock = day(2);
    const run = await refresh();
    expect(run).toMatchObject({ errors: 1 });
    expect((await stored())[0]).toMatchObject({ status: 'error', valueNewCents: 10_000 });
  });

  it('stops after three failures in a row', async () => {
    for (let i = 0; i < 6; i++) await lego();
    be.faults.set = ['general', 'general', 'general', 'general'];
    const run = await refresh();
    expect(run).toMatchObject({ status: 'failed', errors: 3 });
    expect(be.calls.filter((c) => c === 'set')).toHaveLength(3);
  });

  it('stops quietly when the day’s calls run out', async () => {
    for (let i = 0; i < 5; i++) await lego();
    be.used = 92; // 8 left: below the reserve
    const run = await refresh();
    expect(run.status).toBe('stopped_quota');
    expect(be.calls).toEqual([]);
  });

  it('is for admins only', async () => {
    await expect(runRefresh(w.member, 'x', deps())).rejects.toThrow(/admin/i);
  });
});
