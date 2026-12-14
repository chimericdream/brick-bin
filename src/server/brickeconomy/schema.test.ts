import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { addCopies } from '../data/copies';
import { createSet } from '../data/sets';
import { createWorld, type TestWorld } from '../data/test-helpers';
import { beCopySync, beRuns, beSettings, copies, setValues } from '../db/schema';

let w: TestWorld;
beforeEach(async () => {
  w = await createWorld();
});

const newSet = (n = 1) =>
  createSet(w.admin, { brandId: w.legoId, setNumber: `1000${n}`, name: `Invented ${n}` });

const syncRow = (copyId: string | null, over: Partial<typeof beCopySync.$inferInsert> = {}) => ({
  householdId: w.admin.householdId,
  copyId,
  sentSetNumber: '10001-1',
  sentCondition: 'new',
  ...over,
});

describe('be_copy_sync', () => {
  it('keeps its row, and the item id, when the copy is deleted for good', async () => {
    const set = await newSet();
    const [copy] = await addCopies(w.admin, set.id, {});
    await w.db.insert(beCopySync).values(syncRow(copy!.id, { beItemId: 9001 }));
    await w.db.delete(copies).where(eq(copies.id, copy!.id));
    const rows = await w.db.select().from(beCopySync);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ copyId: null, beItemId: 9001 });
  });

  it('allows many rows with no item id or no copy, but never two for one copy', async () => {
    const set = await newSet();
    const [a, b] = await addCopies(w.admin, set.id, {}, 2);
    await w.db
      .insert(beCopySync)
      .values([
        syncRow(a!.id, { status: 'error' }),
        syncRow(b!.id, { status: 'not_found' }),
        syncRow(null, { beItemId: 1 }),
        syncRow(null, { beItemId: 2 }),
      ]);
    await expect(w.db.insert(beCopySync).values(syncRow(a!.id))).rejects.toThrow();
  });

  it('never has one BrickEconomy item id twice in a household, but two households may', async () => {
    await w.db.insert(beCopySync).values(syncRow(null, { beItemId: 5 }));
    await expect(w.db.insert(beCopySync).values(syncRow(null, { beItemId: 5 }))).rejects.toThrow();
    await w.db
      .insert(beCopySync)
      .values(syncRow(null, { beItemId: 5, householdId: w.other.householdId }));
  });
});

describe('be_runs', () => {
  it('allows one running run per household, and any number finished', async () => {
    const base = { householdId: w.admin.householdId, kind: 'sync' as const };
    await w.db.insert(beRuns).values({ ...base, status: 'running' });
    await expect(w.db.insert(beRuns).values({ ...base, status: 'running' })).rejects.toThrow();
    await w.db.insert(beRuns).values([
      { ...base, status: 'succeeded' },
      { ...base, status: 'failed' },
      { ...base, status: 'stopped_quota' },
    ]);
    // Another household is not blocked.
    await w.db
      .insert(beRuns)
      .values({ ...base, householdId: w.other.householdId, status: 'running' });
  });
});

describe('set_values', () => {
  it('has one row per set', async () => {
    const set = await newSet();
    const row = {
      householdId: w.admin.householdId,
      setId: set.id,
      beSetNumber: '10001-1',
      status: 'ok' as const,
    };
    await w.db.insert(setValues).values(row);
    await expect(w.db.insert(setValues).values(row)).rejects.toThrow();
  });

  it('goes with its set', async () => {
    const set = await newSet();
    await w.db.insert(setValues).values({
      householdId: w.admin.householdId,
      setId: set.id,
      beSetNumber: '10001-1',
      status: 'not_found',
    });
    await w.db.execute(`delete from sets where id = '${set.id}'`);
    expect(await w.db.select().from(setValues)).toHaveLength(0);
  });
});

describe('be_settings', () => {
  it('defaults to leaving unknown copies alone', async () => {
    await w.db.insert(beSettings).values({ householdId: w.admin.householdId });
    const [s] = await w.db.select().from(beSettings);
    expect(s!.unknownCopies).toBe('leave');
  });

  it('has one row per household', async () => {
    await w.db.insert(beSettings).values({ householdId: w.admin.householdId });
    await expect(
      w.db.insert(beSettings).values({ householdId: w.admin.householdId, unknownCopies: 'delete' }),
    ).rejects.toThrow();
  });
});
