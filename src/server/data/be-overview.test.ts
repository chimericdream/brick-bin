import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { beCopySync } from '../db/schema';
import { createBrand } from './brands';
import {
  recordAddFailed,
  recordAdded,
  recordPullSnapshot,
  setUnknownCopies,
  startBeRun,
  finishBeRun,
} from './be-sync';
import { getBeOverview, getCopySyncStates } from './be-overview';
import { addCopies, setBuildState, trashCopy, updateCopy } from './copies';
import { createLocation } from './places';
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
    setNumber: `${20000 + ++n}`,
    name: `Invented ${n}`,
    ...over,
  });

/** A copy that BrickEconomy already has, sent in its current condition. */
async function synced(
  set: { id: string; setNumber: string | null },
  state: 'sealed' | 'built' = 'sealed',
) {
  const [copy] = await addCopies(w.admin, set.id, { buildState: state });
  await recordAdded(w.admin, {
    setNumber: `${set.setNumber}-1`,
    condition: state === 'sealed' ? 'new' : 'used_complete',
    copyIds: [copy!.id],
    itemIds: [7000 + n++],
    now: NOW,
  });
  return copy!;
}

describe('the pending list', () => {
  it('lists adds with who owns the copy and where it is, and groups identical copies', async () => {
    const attic = await createLocation(w.admin, 'Attic');
    const shelf = await createLocation(w.admin, 'Shelf 1', attic.id);
    const set = await mk({ setNumber: '10294', name: 'Titanic' });
    await addCopies(w.admin, set.id, {
      buildState: 'sealed',
      ownerUserId: w.member.viewer.userId,
      locationId: shelf.id,
    });
    const crowd = await mk({ setNumber: '10497', name: 'Galaxy Explorer' });
    await addCopies(w.admin, crowd.id, { buildState: 'built' }, 3);

    const o = await getBeOverview(w.admin, NOW);
    expect(o.summary).toMatchObject({ toAdd: 4, toUpdate: 0, toRemove: 0, inSync: 0 });
    expect(o.pending).toHaveLength(2);
    const single = o.pending.find((p) => p.setLabel === '10294 Titanic')!;
    expect(single).toMatchObject({
      kind: 'add',
      condition: 'new',
      copies: 1,
      why: 'Never sent',
      setId: set.id,
    });
    expect(single.copyLabel).toBe('Mia’s, Attic › Shelf 1');
    const grouped = o.pending.find((p) => p.setLabel === '10497 Galaxy Explorer')!;
    expect(grouped).toMatchObject({ copies: 3, copyLabel: '3 copies', condition: 'used_complete' });
    expect(grouped.why).toBe('Never sent, grouped in one call');
    // One call each, in the order the run sends them.
    expect(o.pending.map((p) => p.callIndex)).toEqual([0, 1]);
    expect(o.changes).toEqual([
      { kind: 'add', copies: 1 },
      { kind: 'add', copies: 3 },
    ]);
    expect(o.openingPull).toBe(false);
  });

  it('lists an update when the build state changes the condition, and none when it does not', async () => {
    const set = await mk();
    const copy = await synced(set, 'built');
    await setBuildState(w.admin, copy.id, 'disassembled'); // still used_complete
    expect((await getBeOverview(w.admin, NOW)).pending).toEqual([]);
    await setBuildState(w.admin, copy.id, 'sealed');
    const o = await getBeOverview(w.admin, NOW);
    expect(o.summary).toMatchObject({ toUpdate: 1, inSync: 0 });
    expect(o.pending[0]).toMatchObject({
      kind: 'update',
      from: 'used_complete',
      condition: 'new',
      why: 'Now Sealed',
    });
  });

  it('lists a removal when a copy goes to the trash, and what was in sync stays counted', async () => {
    const set = await mk();
    const keep = await synced(set);
    const gone = await synced(set);
    await trashCopy(w.admin, gone.id);
    const o = await getBeOverview(w.admin, NOW);
    expect(o.summary).toMatchObject({ toRemove: 1, inSync: 1 });
    expect(o.pending[0]).toMatchObject({
      kind: 'remove',
      why: 'Copy moved to trash',
      setId: set.id,
    });
    expect(o.pending[0]!.whyAt).not.toBeNull();
    void keep;
  });

  it('tells a copy BrickEconomy lost from one that was never sent', async () => {
    const set = await mk();
    const copy = await synced(set);
    await w.db.update(beCopySync).set({ beItemId: null, lastError: 'Missing at BrickEconomy.' });
    const o = await getBeOverview(w.admin, NOW);
    expect(o.pending[0]).toMatchObject({ kind: 'add', why: 'Missing at BrickEconomy' });
    expect(o.attention).toEqual([
      expect.objectContaining({ kind: 'missing', setId: set.id, copies: 1 }),
    ]);
    void copy;
  });

  it('asks for an opening pull once something has been pushed and the last pull is old', async () => {
    const set = await mk();
    await synced(set);
    expect((await getBeOverview(w.admin, NOW)).openingPull).toBe(true);
    await recordPullSnapshot(w.admin, { at: NOW, confirmsOurs: true, unknown: [] });
    expect((await getBeOverview(w.admin, NOW)).openingPull).toBe(false);
  });
});

describe('what is not sent, and what needs a look', () => {
  it('groups copies that cannot be sent by set and reason', async () => {
    const mega = await createBrand(w.admin, { name: 'Mega Bloks' });
    const pirates = await mk({ brandId: mega.id, name: 'Pirate Ship', setNumber: 'C1' });
    await addCopies(w.admin, pirates.id, {}, 2);
    const castle = await mk({ name: 'Kitchen Table Castle', setNumber: null });
    await addCopies(w.admin, castle.id, {});
    const o = await getBeOverview(w.admin, NOW);
    expect(o.summary.notSent).toBe(3);
    expect(o.notSent).toEqual([
      expect.objectContaining({ setLabel: 'C1 Pirate Ship', reason: 'off_brand', copies: 2 }),
      expect.objectContaining({ setLabel: 'Kitchen Table Castle', reason: 'no_set_number' }),
    ]);
    expect(o.pending).toEqual([]);
  });

  it('lists a number BrickEconomy does not know as not sent, with when it is asked again', async () => {
    const set = await mk({ setNumber: '12345', name: 'Garage' });
    const [copy] = await addCopies(w.admin, set.id, {});
    await recordAddFailed(w.admin, {
      setNumber: '12345-1',
      condition: 'new',
      copyIds: [copy!.id],
      status: 'not_found',
      error: 'unknown',
      now: new Date('2026-12-11T12:00:00Z'),
    });
    const o = await getBeOverview(w.admin, NOW);
    expect(o.pending).toEqual([]);
    expect(o.notSent).toEqual([
      expect.objectContaining({
        setLabel: '12345 Garage',
        reason: 'not_found',
        retryAt: '2027-01-10T12:00:00.000Z',
      }),
    ]);
    expect(o.summary.notSent).toBe(1);
  });

  it('puts an uncertain add in needs attention, once per set', async () => {
    const set = await mk({ setNumber: '10497', name: 'Galaxy Explorer' });
    const copies = await addCopies(w.admin, set.id, { buildState: 'built' }, 2);
    await recordAddFailed(w.admin, {
      setNumber: '10497-1',
      condition: 'used_complete',
      copyIds: copies.map((c) => c.id),
      status: 'uncertain',
      error: 'did not answer',
      now: NOW,
    });
    const o = await getBeOverview(w.admin, NOW);
    expect(o.summary.needsAttention).toBe(2);
    expect(o.attention).toHaveLength(1);
    expect(o.attention[0]).toMatchObject({
      kind: 'uncertain',
      setLabel: '10497 Galaxy Explorer',
      copies: 2,
    });
    expect(o.pending).toEqual([]);
  });
});

describe('copies Brick Bin did not add', () => {
  it('lists them with what the setting does to them', async () => {
    const set = await mk();
    await synced(set);
    const unknown = [
      { itemId: 31, setNumber: '10294-1', condition: 'new', valueCents: 80_000, retired: false },
      { itemId: null, setNumber: '75192-1', condition: 'new', valueCents: null, retired: null },
    ];
    await recordPullSnapshot(w.admin, { at: NOW, confirmsOurs: true, unknown });
    let o = await getBeOverview(w.admin, NOW);
    expect(o.unknownMode).toBe('leave');
    expect(o.unknown.map((u) => u.action)).toEqual(['left', 'left']);
    expect(o.changes).toEqual([]);

    await setUnknownCopies(w.admin, 'delete');
    o = await getBeOverview(w.admin, NOW);
    expect(o.unknown.map((u) => u.action)).toEqual(['removed', 'removed']);
    // They cost calls but are not in "waiting to be sent".
    expect(o.pending).toEqual([]);
    expect(o.changes).toEqual([
      { kind: 'remove_unknown', copies: 1 },
      { kind: 'remove_unknown', copies: 1 },
    ]);
  });

  it('holds them back when the last pull held none of ours', async () => {
    await recordPullSnapshot(w.admin, {
      at: NOW,
      confirmsOurs: false,
      unknown: [
        { itemId: 31, setNumber: '10294-1', condition: 'new', valueCents: 1, retired: null },
      ],
    });
    await setUnknownCopies(w.admin, 'delete');
    const o = await getBeOverview(w.admin, NOW);
    expect(o.unknown[0]!.action).toBe('held');
    expect(o.changes).toEqual([]);
  });
});

describe('runs', () => {
  it('reports the last finished sync and the run in progress', async () => {
    expect((await getBeOverview(w.admin, NOW)).lastSyncAt).toBeNull();
    const id = await startBeRun(w.admin, 'sync', new Date('2026-12-10T10:00:00Z'));
    let o = await getBeOverview(w.admin, NOW);
    expect(o.running).toMatchObject({ id, status: 'running' });
    expect(o.lastSyncAt).toBeNull();
    await finishBeRun(w.admin, id, { status: 'succeeded', now: new Date('2026-12-10T10:05:00Z') });
    o = await getBeOverview(w.admin, NOW);
    expect(o.running).toBeNull();
    expect(o.lastSyncAt).toBe('2026-12-10T10:05:00.000Z');
    expect(o.runs).toHaveLength(1);
  });

  it('does not call a failed sync the last sync', async () => {
    const id = await startBeRun(w.admin, 'sync', new Date('2026-12-10T10:00:00Z'));
    await finishBeRun(w.admin, id, { status: 'failed', error: 'key refused' });
    expect((await getBeOverview(w.admin, NOW)).lastSyncAt).toBeNull();
  });
});

describe('the sync state of each copy on a set', () => {
  it('names in sync, pending add, pending update and not sent', async () => {
    const set = await mk({ setNumber: '75001' });
    const fine = await synced(set, 'sealed');
    const changed = await synced(set, 'built');
    await setBuildState(w.admin, changed.id, 'sealed');
    const [fresh] = await addCopies(w.admin, set.id, { buildState: 'built' });
    const states = await getCopySyncStates(w.admin, set.id, NOW);
    expect(states.get(fine.id)).toMatchObject({ kind: 'in_sync', condition: 'new' });
    expect(states.get(fine.id)).toMatchObject({ sentAt: NOW.toISOString() });
    expect(states.get(changed.id)).toMatchObject({
      kind: 'pending_update',
      from: 'used_complete',
      to: 'new',
    });
    expect(states.get(fresh!.id)).toEqual({ kind: 'pending_add' });

    const mega = await createBrand(w.admin, { name: 'Cobi' });
    const off = await mk({ brandId: mega.id });
    const [offCopy] = await addCopies(w.admin, off.id, {});
    expect((await getCopySyncStates(w.admin, off.id, NOW)).get(offCopy!.id)).toEqual({
      kind: 'not_sent',
      reason: 'off_brand',
      retryAt: null,
    });
  });

  it('calls an uncertain add attention, and a renumbered set a pending update', async () => {
    const set = await mk({ setNumber: '75002' });
    const [lost] = await addCopies(w.admin, set.id, {});
    await recordAddFailed(w.admin, {
      setNumber: '75002-1',
      condition: 'new',
      copyIds: [lost!.id],
      status: 'uncertain',
      error: 'timed out',
      now: NOW,
    });
    const other = await mk({ setNumber: '75003' });
    const moved = await synced(other);
    await w.db
      .update(beCopySync)
      .set({ sentSetNumber: '75009-1' })
      .where(eq(beCopySync.copyId, moved.id));
    expect((await getCopySyncStates(w.admin, set.id, NOW)).get(lost!.id)).toMatchObject({
      kind: 'attention',
      reason: 'uncertain',
    });
    expect((await getCopySyncStates(w.admin, other.id, NOW)).get(moved.id)).toMatchObject({
      kind: 'pending_update',
      renumbered: true,
    });
  });

  it('ignores a set that does not exist', async () => {
    expect((await getCopySyncStates(w.admin, 'nope', NOW)).size).toBe(0);
  });
});

describe('access', () => {
  it('is for admins only, and never shows another household’s copies', async () => {
    const set = await mk();
    await addCopies(w.admin, set.id, {});
    await expect(getBeOverview(w.member, NOW)).rejects.toThrow();
    await expect(getBeOverview(w.kid, NOW)).rejects.toThrow();
    await expect(getCopySyncStates(w.member, set.id, NOW)).rejects.toThrow();
    const theirs = await getBeOverview(w.other, NOW);
    expect(theirs.pending).toEqual([]);
    expect(theirs.summary).toMatchObject({ toAdd: 0, inSync: 0, notSent: 0 });
  });

  it('shows a copy edited to a different owner under the new owner', async () => {
    const set = await mk();
    const [copy] = await addCopies(w.admin, set.id, {});
    await updateCopy(w.admin, copy!.id, {
      buildState: 'sealed',
      ownerUserId: w.member.viewer.userId,
    });
    expect((await getBeOverview(w.admin, NOW)).pending[0]!.copyLabel).toBe('Mia’s');
  });
});
