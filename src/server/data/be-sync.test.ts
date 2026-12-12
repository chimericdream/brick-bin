import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { auditLog, beCopySync, copies } from '../db/schema';
import { createBrand } from './brands';
import { historyFor } from './audit';
import {
  RunAlreadyRunningError,
  adoptItemIds,
  beSetNumberFor,
  finishBeRun,
  forgetMissing,
  getBeSettings,
  getBeRun,
  listBeRuns,
  listSyncRows,
  loadDesired,
  markInterruptedBeRuns,
  recordAddFailed,
  recordAdded,
  recordChangeFailed,
  recordPullSnapshot,
  recordPullValues,
  recordRemoved,
  recordUpdated,
  resetUncertain,
  setUnknownCopies,
  startBeRun,
  updateBeRun,
} from './be-sync';
import { addCopies, trashCopy } from './copies';
import { addMissing } from './missing';
import { createSet, type SetInput } from './sets';
import { createWorld, type TestWorld } from './test-helpers';

let w: TestWorld;
beforeEach(async () => {
  w = await createWorld();
});

const NOW = new Date('2026-12-12T12:00:00Z');
let n = 0;
const mk = (over: Partial<SetInput> = {}) =>
  createSet(w.admin, {
    brandId: w.legoId,
    setNumber: `${10000 + ++n}`,
    name: `Invented ${n}`,
    ...over,
  });

describe('beSetNumberFor', () => {
  it('prefers the catalog number, and adds the variation to a bare number', () => {
    expect(beSetNumberFor({ setNumber: '10294', rbSetNum: '10294-1' })).toBe('10294-1');
    expect(beSetNumberFor({ setNumber: '10294', rbSetNum: null })).toBe('10294-1');
    expect(beSetNumberFor({ setNumber: '10236-2', rbSetNum: null })).toBe('10236-2');
    expect(beSetNumberFor({ setNumber: null, rbSetNum: '75192-1' })).toBe('75192-1');
  });

  it('sends nothing for a number that is not a plain LEGO number', () => {
    expect(beSetNumberFor({ setNumber: 'C61042W', rbSetNum: null })).toBeNull();
    expect(beSetNumberFor({ setNumber: ' ', rbSetNum: null })).toBeNull();
    expect(beSetNumberFor({ setNumber: null, rbSetNum: null })).toBeNull();
  });
});

describe('loadDesired', () => {
  it('sends live copies of LEGO sets, with the condition from build state and missing pieces', async () => {
    const set = await mk({ setNumber: '10001' });
    const [sealed] = await addCopies(w.admin, set.id, { buildState: 'sealed' });
    const [opened] = await addCopies(w.admin, set.id, { buildState: 'opened' });
    const [built] = await addCopies(w.admin, set.id, { buildState: 'built' });
    const [lacking] = await addCopies(w.admin, set.id, { buildState: 'built' });
    const [mixed] = await addCopies(w.admin, set.id, { buildState: 'mixed' });
    await addMissing(w.admin, lacking!.id, { kind: 'other', description: 'A tile', quantity: 1 });
    const { desired, notSent } = await loadDesired(w.admin);
    expect(notSent).toEqual([]);
    const byId = new Map(desired.map((d) => [d.copyId, d]));
    expect(byId.get(sealed!.id)).toEqual({
      copyId: sealed!.id,
      beSetNumber: '10001-1',
      condition: 'new',
    });
    expect(byId.get(opened!.id)?.condition).toBe('used_as_new');
    expect(byId.get(built!.id)?.condition).toBe('used_complete');
    expect(byId.get(lacking!.id)?.condition).toBe('used_incomplete');
    expect(byId.get(mixed!.id)?.condition).toBe('used_incomplete');
  });

  it('says why a copy cannot be sent: off-brand, no number, or not a LEGO number', async () => {
    const other = await createBrand(w.admin, { name: 'Mould King' });
    const offBrand = await mk({ brandId: other.id });
    const none = await mk({ setNumber: null });
    const odd = await mk({ setNumber: 'C61042W' });
    for (const s of [offBrand, none, odd]) await addCopies(w.admin, s.id, {});
    const { desired, notSent } = await loadDesired(w.admin);
    expect(desired).toEqual([]);
    expect(notSent.map((x) => [x.setName, x.reason]).toSorted()).toEqual(
      [
        [offBrand.name, 'off_brand'],
        [none.name, 'no_set_number'],
        [odd.name, 'bad_number'],
      ].toSorted(),
    );
  });

  it('leaves out trashed copies and never shows another household', async () => {
    const set = await mk();
    const [a, b] = await addCopies(w.admin, set.id, {}, 2);
    await trashCopy(w.admin, b!.id);
    expect((await loadDesired(w.admin)).desired.map((d) => d.copyId)).toEqual([a!.id]);
    expect((await loadDesired(w.other)).desired).toEqual([]);
  });

  it('is for admins only', async () => {
    await expect(loadDesired(w.member)).rejects.toThrow(/admin/i);
    await expect(loadDesired(w.kid)).rejects.toThrow(/admin/i);
  });
});

describe('what was sent', () => {
  const addTwo = async () => {
    const set = await mk();
    const [a, b] = await addCopies(w.admin, set.id, {}, 2);
    await recordAdded(w.admin, {
      setNumber: '10001-1',
      condition: 'new',
      copyIds: [a!.id, b!.id],
      itemIds: [501, 502],
      now: NOW,
    });
    return { a: a!.id, b: b!.id };
  };

  it('remembers the item id and what was sent for each copy', async () => {
    const { a, b } = await addTwo();
    const rows = await listSyncRows(w.admin);
    expect(
      rows.map((r) => [r.copyId, r.beItemId, r.sentSetNumber, r.sentCondition, r.status]),
    ).toEqual(
      expect.arrayContaining([
        [a, 501, '10001-1', 'new', 'synced'],
        [b, 502, '10001-1', 'new', 'synced'],
      ]),
    );
  });

  it('treats too few item ids as unclear rather than sent', async () => {
    const set = await mk();
    const [a, b] = await addCopies(w.admin, set.id, {}, 2);
    await recordAdded(w.admin, {
      setNumber: '10001-1',
      condition: 'new',
      copyIds: [a!.id, b!.id],
      itemIds: [900],
      now: NOW,
    });
    const rows = await listSyncRows(w.admin);
    expect(rows.find((r) => r.copyId === b!.id)).toMatchObject({
      beItemId: null,
      status: 'uncertain',
    });
    expect(rows.find((r) => r.copyId === a!.id)).toMatchObject({ beItemId: 900, status: 'synced' });
  });

  it('records a failed add without an item id, and replaces it when the add later works', async () => {
    const set = await mk();
    const [a] = await addCopies(w.admin, set.id, {});
    await recordAddFailed(w.admin, {
      setNumber: '10001-1',
      condition: 'used_complete',
      copyIds: [a!.id],
      status: 'not_found',
      error: 'BrickEconomy does not know that set number.',
      now: NOW,
    });
    expect((await listSyncRows(w.admin))[0]).toMatchObject({
      beItemId: null,
      status: 'not_found',
      sentSetNumber: '10001-1',
    });
    await recordAdded(w.admin, {
      setNumber: '10001-1',
      condition: 'used_complete',
      copyIds: [a!.id],
      itemIds: [77],
      now: NOW,
    });
    const rows = await listSyncRows(w.admin);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ beItemId: 77, status: 'synced', lastError: null });
  });

  it('records an update, and drops the value that belonged to the old condition', async () => {
    const { a } = await addTwo();
    await recordPullValues(w.admin, new Map([[501, { valueCents: 90_000, retired: false }]]), NOW);
    await recordUpdated(w.admin, { beItemId: 501, condition: 'used_complete', now: NOW });
    const row = (await listSyncRows(w.admin)).find((r) => r.copyId === a)!;
    expect(row).toMatchObject({ sentCondition: 'used_complete', beValueCents: null });
  });

  it('keeps a row as it was when a change fails, and notes the error', async () => {
    const { a } = await addTwo();
    await recordChangeFailed(w.admin, { beItemId: 501, error: 'Conflict', now: NOW });
    expect((await listSyncRows(w.admin)).find((r) => r.copyId === a)).toMatchObject({
      sentCondition: 'new',
      beItemId: 501,
      lastError: 'Conflict',
    });
  });

  it('removing a live copy leaves a row with no id, ready to be added again', async () => {
    const { a } = await addTwo();
    await recordRemoved(w.admin, { beItemId: 501, now: NOW });
    expect((await listSyncRows(w.admin)).find((r) => r.copyId === a)).toMatchObject({
      beItemId: null,
      status: 'synced',
    });
  });

  it('removing a purged copy deletes its row for good', async () => {
    const { a } = await addTwo();
    await w.db.delete(copies).where(eq(copies.id, a));
    expect((await listSyncRows(w.admin)).some((r) => r.copyId === null)).toBe(true);
    await recordRemoved(w.admin, { beItemId: 501, now: NOW });
    expect((await listSyncRows(w.admin)).some((r) => r.beItemId === 501)).toBe(false);
  });

  it('forgets copies BrickEconomy no longer has, so they are added again', async () => {
    const { a } = await addTwo();
    await forgetMissing(w.admin, [501], NOW);
    expect((await listSyncRows(w.admin)).find((r) => r.copyId === a)).toMatchObject({
      beItemId: null,
      lastError: 'Missing at BrickEconomy.',
    });
  });

  it('adopts the ids of uncertain adds, and resets the ones that never appeared', async () => {
    const set = await mk();
    const [a, b] = await addCopies(w.admin, set.id, {}, 2);
    await recordAddFailed(w.admin, {
      setNumber: '10001-1',
      condition: 'new',
      copyIds: [a!.id, b!.id],
      status: 'uncertain',
      error: 'timeout',
      now: NOW,
    });
    await adoptItemIds(w.admin, [{ copyId: a!.id, beItemId: 600 }], NOW);
    await resetUncertain(w.admin, [b!.id], NOW);
    const rows = await listSyncRows(w.admin);
    expect(rows.find((r) => r.copyId === a!.id)).toMatchObject({ beItemId: 600, status: 'synced' });
    expect(rows.find((r) => r.copyId === b!.id)).toMatchObject({
      beItemId: null,
      status: 'synced',
    });
  });

  it('stores the values of the latest pull', async () => {
    const { a } = await addTwo();
    await recordPullValues(w.admin, new Map([[501, { valueCents: 70_000, retired: true }]]), NOW);
    expect((await listSyncRows(w.admin)).find((r) => r.copyId === a)).toMatchObject({
      beValueCents: 70_000,
      beRetired: true,
      beValueAt: NOW,
    });
  });

  it('never touches another household, and is for admins only', async () => {
    const { a } = await addTwo();
    expect(await listSyncRows(w.other)).toEqual([]);
    await recordRemoved(w.other, { beItemId: 501, now: NOW });
    expect((await listSyncRows(w.admin)).find((r) => r.copyId === a)?.beItemId).toBe(501);
    await expect(listSyncRows(w.member)).rejects.toThrow(/admin/i);
    await expect(
      recordAdded(w.member, {
        setNumber: 'x',
        condition: 'new',
        copyIds: [],
        itemIds: [],
        now: NOW,
      }),
    ).rejects.toThrow(/admin/i);
  });
});

describe('settings', () => {
  it('leaves unknown copies alone until told otherwise', async () => {
    expect(await getBeSettings(w.admin)).toMatchObject({
      unknownCopies: 'leave',
      lastPullAt: null,
      lastPullUnknown: [],
    });
  });

  it('changes the setting with an audit entry, and not for a no-op', async () => {
    await setUnknownCopies(w.admin, 'delete');
    expect((await getBeSettings(w.admin)).unknownCopies).toBe('delete');
    await setUnknownCopies(w.admin, 'delete');
    await setUnknownCopies(w.admin, 'leave');
    const entries = await historyFor(w.admin, 'be_settings', w.admin.householdId);
    expect(entries.map((e) => e.changes)).toEqual([
      { unknownCopies: ['delete', 'leave'] },
      { unknownCopies: ['leave', 'delete'] },
    ]);
  });

  it('is for admins only, and rejects anything but leave or delete', async () => {
    await expect(setUnknownCopies(w.member, 'delete')).rejects.toThrow(/admin/i);
    await expect(setUnknownCopies(w.admin, 'purge' as never)).rejects.toThrow();
    await expect(getBeSettings(w.kid)).rejects.toThrow(/admin/i);
  });

  it('keeps what the latest pull held that was not ours, without losing the setting', async () => {
    await setUnknownCopies(w.admin, 'delete');
    await recordPullSnapshot(w.admin, {
      at: NOW,
      confirmsOurs: true,
      unknown: [
        { itemId: 5, setNumber: '10001-1', condition: 'new', valueCents: 100, retired: false },
      ],
    });
    expect(await getBeSettings(w.admin)).toMatchObject({
      unknownCopies: 'delete',
      lastPullAt: NOW,
      lastPullConfirmsOurs: true,
      lastPullUnknown: [{ itemId: 5, setNumber: '10001-1' }],
    });
  });
});

describe('runs', () => {
  it('allows one running run per household', async () => {
    const id = await startBeRun(w.admin, 'sync', NOW);
    await expect(startBeRun(w.admin, 'refresh', NOW)).rejects.toBeInstanceOf(
      RunAlreadyRunningError,
    );
    await finishBeRun(w.admin, id, { status: 'succeeded' });
    await startBeRun(w.admin, 'refresh', NOW);
    // The other household is not blocked.
    await startBeRun(w.other, 'sync', NOW);
  });

  it('closes a run with its counts and one audit entry', async () => {
    const id = await startBeRun(w.admin, 'sync', NOW);
    await updateBeRun(w.admin, id, {
      adds: 4,
      updates: 1,
      pulls: 2,
      quotaBefore: 90,
      quotaAfter: 80,
    });
    await finishBeRun(w.admin, id, { status: 'stopped_quota', error: 'out of calls', now: NOW });
    expect(await getBeRun(w.admin, id)).toMatchObject({
      status: 'stopped_quota',
      adds: 4,
      quotaAfter: 80,
      error: 'out of calls',
    });
    const entries = await w.db.select().from(auditLog).where(eq(auditLog.entityType, 'be_run'));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.changes).toMatchObject({ adds: [null, 4], status: [null, 'stopped_quota'] });
  });

  it('marks runs the server was restarted under as failed', async () => {
    const id = await startBeRun(w.admin, 'sync', NOW);
    expect(await markInterruptedBeRuns(w.db, NOW)).toBe(1);
    expect(await getBeRun(w.admin, id)).toMatchObject({
      status: 'failed',
      error: 'Interrupted: the server restarted.',
    });
    await startBeRun(w.admin, 'sync', NOW);
  });

  it('lists the newest first, for the admin only', async () => {
    const first = await startBeRun(w.admin, 'sync', new Date('2026-12-01T00:00:00Z'));
    await finishBeRun(w.admin, first, { status: 'succeeded' });
    await startBeRun(w.admin, 'refresh', new Date('2026-12-02T00:00:00Z'));
    expect((await listBeRuns(w.admin)).map((r) => r.kind)).toEqual(['refresh', 'sync']);
    expect(await listBeRuns(w.other)).toEqual([]);
    await expect(listBeRuns(w.member)).rejects.toThrow(/admin/i);
  });
});

describe('the key', () => {
  it('has no place to be stored: nothing here writes it to the database', async () => {
    const tables = (await w.db.execute(
      "select column_name from information_schema.columns where table_name like 'be\\_%' or table_name = 'set_values'",
    )) as { rows?: { column_name: string }[] } | { column_name: string }[];
    const cols = (Array.isArray(tables) ? tables : (tables.rows ?? [])).map((r) => r.column_name);
    expect(cols.length).toBeGreaterThan(10);
    expect(cols.filter((c) => /key|secret|token|password/i.test(c))).toEqual([]);
  });
});

// Keep the unused table import honest: the sync table is what every test above reads through.
void beCopySync;
