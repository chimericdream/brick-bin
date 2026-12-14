import { describe, expect, it } from 'vitest';

import type { BeCondition } from './condition';
import {
  planSync,
  reconcilePull,
  settleUncertain,
  splitByBudget,
  type DesiredCopy,
  type PulledCopy,
  type SyncRow,
} from './plan';

const NOW = new Date('2026-12-12T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const daysAgo = (d: number) => hoursAgo(d * 24);

const want = (
  copyId: string,
  beSetNumber = '10000-1',
  condition: BeCondition = 'new',
): DesiredCopy => ({
  copyId,
  beSetNumber,
  condition,
});
const row = (copyId: string | null, over: Partial<SyncRow> = {}): SyncRow => ({
  copyId,
  beItemId: 1000,
  sentSetNumber: '10000-1',
  sentCondition: 'new',
  status: 'synced',
  lastAttemptAt: hoursAgo(5),
  ...over,
});
const pulled = (over: Partial<PulledCopy> = {}): PulledCopy => ({
  itemId: 5000,
  setNumber: '10000-1',
  condition: 'new',
  valueCents: 10_000,
  retired: false,
  ...over,
});
const plan = (input: Partial<Parameters<typeof planSync>[0]> = {}) =>
  planSync({ desired: [], rows: [], now: NOW, ...input });

describe('planSync: what is pending', () => {
  it('has nothing to do when every copy was sent as it is', () => {
    const p = plan({
      desired: [want('a'), want('b', '10001-1', 'used_complete')],
      rows: [
        row('a', { beItemId: 1 }),
        row('b', { beItemId: 2, sentSetNumber: '10001-1', sentCondition: 'used_complete' }),
      ],
    });
    expect(p.changes).toEqual([]);
    expect(p.inSync).toBe(2);
    expect(p.blocked).toEqual([]);
  });

  it('adds a copy that was never sent', () => {
    const p = plan({ desired: [want('a')] });
    expect(p.changes).toEqual([
      { kind: 'add', setNumber: '10000-1', condition: 'new', copyIds: ['a'] },
    ]);
  });

  it('groups identical copies into one add, and splits a group at 100', () => {
    const ids = Array.from({ length: 101 }, (_, i) => `c${String(i).padStart(3, '0')}`);
    const p = plan({
      desired: [...ids.map((id) => want(id)), want('z', '10000-1', 'used_complete')],
    });
    const adds = p.changes.filter((c) => c.kind === 'add');
    expect(adds.map((a) => [a.condition, a.copyIds.length])).toEqual([
      ['new', 100],
      ['new', 1],
      ['used_complete', 1],
    ]);
  });

  it('updates a copy whose condition changed, without a second add', () => {
    const p = plan({
      desired: [want('a', '10000-1', 'used_complete')],
      rows: [row('a', { beItemId: 7, sentCondition: 'new' })],
    });
    expect(p.changes).toEqual([
      {
        kind: 'update',
        copyId: 'a',
        beItemId: 7,
        setNumber: '10000-1',
        from: 'new',
        to: 'used_complete',
      },
    ]);
  });

  it('removes a copy that was trashed, or is no longer eligible', () => {
    const p = plan({ desired: [], rows: [row('a', { beItemId: 7 })] });
    expect(p.changes).toEqual([
      { kind: 'remove', beItemId: 7, setNumber: '10000-1', copyId: 'a', reason: 'not_wanted' },
    ]);
  });

  it('still removes a copy that was purged, from the row that outlives it', () => {
    const p = plan({ rows: [row(null, { beItemId: 9 })] });
    expect(p.changes).toEqual([
      { kind: 'remove', beItemId: 9, setNumber: '10000-1', copyId: null, reason: 'copy_gone' },
    ]);
  });

  it('cancels a pending removal when the copy is restored before the sync', () => {
    const p = plan({ desired: [want('a')], rows: [row('a', { beItemId: 7 })] });
    expect(p.changes).toEqual([]);
  });

  it('removes and re-adds a copy whose set number changed', () => {
    const p = plan({
      desired: [want('a', '10002-1')],
      rows: [row('a', { beItemId: 7, sentSetNumber: '10000-1' })],
    });
    expect(p.changes.map((c) => c.kind)).toEqual(['remove', 'add']);
    expect(p.changes[0]).toMatchObject({ reason: 'renumber', setNumber: '10000-1' });
    expect(p.changes[1]).toMatchObject({ setNumber: '10002-1' });
  });

  it('adds a copy again when BrickEconomy no longer has it, and removes nothing', () => {
    const p = plan({
      desired: [want('a')],
      rows: [row('a', { beItemId: 7 })],
      missingAtBe: new Set([7]),
    });
    expect(p.changes).toEqual([
      { kind: 'add', setNumber: '10000-1', condition: 'new', copyIds: ['a'] },
    ]);
  });

  it('sends removes first, then updates, then adds', () => {
    const p = plan({
      desired: [want('u', '10000-1', 'used_complete'), want('n')],
      rows: [row('u', { beItemId: 1 }), row('gone', { beItemId: 2, sentSetNumber: '10009-1' })],
    });
    expect(p.changes.map((c) => c.kind)).toEqual(['remove', 'update', 'add']);
  });

  it('is deterministic: the same input gives the same plan whatever order it arrives in', () => {
    const desired = [want('b', '10003-1'), want('a', '10001-1'), want('c', '10002-1')];
    const a = plan({ desired });
    const b = plan({ desired: desired.toReversed() });
    expect(a.changes).toEqual(b.changes);
  });
});

describe('planSync: copies that cannot be added yet', () => {
  it('waits 30 days before asking about a set BrickEconomy did not know', () => {
    const r = row('a', { beItemId: null, status: 'not_found', lastAttemptAt: daysAgo(3) });
    const p = plan({ desired: [want('a')], rows: [r] });
    expect(p.changes).toEqual([]);
    expect(p.blocked).toEqual([
      {
        copyId: 'a',
        reason: 'not_found',
        retryAt: new Date(daysAgo(3).getTime() + 30 * 86_400_000),
      },
    ]);
    const later = plan({
      desired: [want('a')],
      rows: [{ ...r, lastAttemptAt: daysAgo(31) }],
    });
    expect(later.changes.map((c) => c.kind)).toEqual(['add']);
  });

  it('tries a not-found set again at once when its number was edited', () => {
    const r = row('a', {
      beItemId: null,
      status: 'not_found',
      sentSetNumber: '99999-1',
      lastAttemptAt: daysAgo(1),
    });
    expect(plan({ desired: [want('a', '10000-1')], rows: [r] }).changes.map((c) => c.kind)).toEqual(
      ['add'],
    );
  });

  it('backs off for an hour after an error', () => {
    const r = row('a', { beItemId: null, status: 'error', lastAttemptAt: hoursAgo(0.5) });
    expect(plan({ desired: [want('a')], rows: [r] }).blocked[0]).toMatchObject({ reason: 'error' });
    const later = plan({ desired: [want('a')], rows: [{ ...r, lastAttemptAt: hoursAgo(2) }] });
    expect(later.changes.map((c) => c.kind)).toEqual(['add']);
  });

  it('never resends an uncertain add: it waits for a pull to settle it', () => {
    const r = row('a', { beItemId: null, status: 'uncertain', lastAttemptAt: hoursAgo(9) });
    const p = plan({ desired: [want('a')], rows: [r] });
    expect(p.changes).toEqual([]);
    expect(p.blocked).toEqual([{ copyId: 'a', reason: 'uncertain', retryAt: null }]);
  });

  it('ignores a row with no item id and no wanted copy: nothing is at BrickEconomy', () => {
    expect(plan({ rows: [row('a', { beItemId: null, status: 'error' })] }).changes).toEqual([]);
  });
});

describe('planSync: copies BrickEconomy has that we did not add', () => {
  const unknown = [
    pulled({ itemId: 5001, setNumber: '10009-1' }),
    pulled({ itemId: null, setNumber: '10008-1' }),
    pulled({ itemId: null, setNumber: '10008-1' }),
  ];

  it('leaves them alone by default and lists them', () => {
    const p = plan({ unknown, pullConfirmsOurs: true });
    expect(p.changes).toEqual([]);
    expect(p.unknown.map((u) => u.action)).toEqual(['left', 'left', 'left']);
  });

  it('removes them in delete mode: by id, or by quantity for copies without details', () => {
    const p = plan({ unknown, unknownMode: 'delete', pullConfirmsOurs: true });
    expect(p.changes).toEqual([
      { kind: 'remove_unknown', setNumber: '10008-1', beItemId: null, quantity: 2 },
      { kind: 'remove_unknown', setNumber: '10009-1', beItemId: 5001, quantity: 1 },
    ]);
    expect(p.unknown.every((u) => u.action === 'removed')).toBe(true);
  });

  it('removes only what was confirmed: more copies than that and it removes none', () => {
    const base = { unknown, unknownMode: 'delete' as const, pullConfirmsOurs: true };
    expect(plan({ ...base, confirmedUnknownRemovals: 3 }).changes).toHaveLength(2);
    const over = plan({ ...base, confirmedUnknownRemovals: 2 });
    expect(over.changes).toEqual([]);
    expect(over.unknown.every((u) => u.action === 'held')).toBe(true);
    expect(plan({ ...base, confirmedUnknownRemovals: 0 }).changes).toEqual([]);
  });

  it('removes nothing unless the latest pull contained a copy of ours (a wrong or emptied account)', () => {
    const p = plan({ unknown, unknownMode: 'delete', pullConfirmsOurs: false });
    expect(p.changes).toEqual([]);
    expect(p.unknown.every((u) => u.action === 'held')).toBe(true);
    expect(plan({ unknown, unknownMode: 'delete' }).changes).toEqual([]);
  });

  it('puts unknown removals after our own pushes', () => {
    const p = plan({
      desired: [want('n')],
      unknown: [pulled({ itemId: 5001 })],
      unknownMode: 'delete',
      pullConfirmsOurs: true,
    });
    expect(p.changes.map((c) => c.kind)).toEqual(['add', 'remove_unknown']);
  });

  it('never removes one of our own copies as unknown', () => {
    // Our copy is in the pull, so reconcilePull never lists it as unknown.
    const rows = [row('a', { beItemId: 5000 })];
    const r = reconcilePull(rows, [pulled({ itemId: 5000 }), pulled({ itemId: 5001 })]);
    const p = plan({
      desired: [want('a')],
      rows,
      unknown: r.unknown,
      unknownMode: 'delete',
      pullConfirmsOurs: r.pullConfirmsOurs,
    });
    expect(p.changes).toEqual([
      { kind: 'remove_unknown', setNumber: '10000-1', beItemId: 5001, quantity: 1 },
    ]);
  });

  it('splits a large number of copies without details into calls of at most 100', () => {
    const many = Array.from({ length: 150 }, () => pulled({ itemId: null, setNumber: '10008-1' }));
    const p = plan({ unknown: many, unknownMode: 'delete', pullConfirmsOurs: true });
    expect(p.changes.map((c) => c.kind === 'remove_unknown' && c.quantity)).toEqual([100, 50]);
  });
});

describe('reconcilePull', () => {
  it('matches our copies by item id, and finds what is missing and what is not ours', () => {
    const rows = [
      row('a', { beItemId: 1 }),
      row('b', { beItemId: 2 }),
      row('c', { beItemId: null }),
    ];
    const r = reconcilePull(rows, [
      pulled({ itemId: 1, valueCents: 55_000, retired: true }),
      pulled({ itemId: 99 }),
      pulled({ itemId: null }),
    ]);
    expect(r.values.get(1)).toEqual({ valueCents: 55_000, retired: true });
    expect([...r.missingAtBe]).toEqual([2]);
    expect(r.unknown.map((u) => u.itemId)).toEqual([99, null]);
    expect(r.pullConfirmsOurs).toBe(true);
  });

  it('does not confirm ours when none came back', () => {
    const r = reconcilePull([row('a', { beItemId: 1 })], [pulled({ itemId: 99 })]);
    expect(r.pullConfirmsOurs).toBe(false);
    expect([...r.missingAtBe]).toEqual([1]);
  });

  it('does not confirm ours for an empty pull or when we have sent nothing', () => {
    expect(reconcilePull([], []).pullConfirmsOurs).toBe(false);
    expect(reconcilePull([], [pulled()]).pullConfirmsOurs).toBe(false);
  });
});

const uncertain = (copyId: string, over: Partial<SyncRow> = {}) =>
  row(copyId, { beItemId: null, status: 'uncertain', ...over });

describe('settleUncertain', () => {
  it('adopts as many unknown copies as it expected, lowest id first', () => {
    const s = settleUncertain(
      [uncertain('a'), uncertain('b')],
      [pulled({ itemId: 30 }), pulled({ itemId: 10 }), pulled({ itemId: 20 })],
    );
    expect(s.adopted).toEqual([
      { copyId: 'a', beItemId: 10 },
      { copyId: 'b', beItemId: 20 },
    ]);
    expect(s.unknown.map((u) => u.itemId)).toEqual([30]);
    expect(s.retry).toEqual([]);
  });

  it('leaves the row to try again when nothing matching appeared', () => {
    const s = settleUncertain([uncertain('a')], [pulled({ setNumber: '77777-1' })]);
    expect(s.adopted).toEqual([]);
    expect(s.retry).toEqual(['a']);
    expect(s.unknown).toHaveLength(1);
  });

  it('matches on set number and condition, and ignores copies without details', () => {
    const s = settleUncertain(
      [uncertain('a', { sentCondition: 'used_complete' })],
      [
        pulled({ itemId: 1, condition: 'new' }),
        pulled({ itemId: null, condition: 'used_complete' }),
      ],
    );
    expect(s.adopted).toEqual([]);
    expect(s.retry).toEqual(['a']);
  });

  it('never adopts a copy that was already in the account before the add', () => {
    const s = settleUncertain(
      [uncertain('a')],
      [pulled({ itemId: 10 }), pulled({ itemId: 20 })],
      new Set([10]),
    );
    expect(s.adopted).toEqual([{ copyId: 'a', beItemId: 20 }]);
    expect(s.unknown.map((u) => u.itemId)).toEqual([10]);
  });

  it('retries when the only matching copy was there before', () => {
    const s = settleUncertain([uncertain('a')], [pulled({ itemId: 10 })], new Set([10]));
    expect(s.adopted).toEqual([]);
    expect(s.retry).toEqual(['a']);
  });

  it('settles before anything is removed, so Delete mode cannot take a copy we just made', () => {
    const rows = [uncertain('a')];
    const unknown = [pulled({ itemId: 40 })];
    const s = settleUncertain(rows, unknown);
    const p = plan({
      unknown: s.unknown,
      unknownMode: 'delete',
      pullConfirmsOurs: true,
    });
    expect(s.adopted).toEqual([{ copyId: 'a', beItemId: 40 }]);
    expect(p.changes).toEqual([]);
  });
});

describe('splitByBudget', () => {
  it('does the first calls today and leaves the rest', () => {
    expect(splitByBudget([1, 2, 3, 4, 5], 3)).toEqual({ today: [1, 2, 3], later: [4, 5] });
    expect(splitByBudget([1, 2], 0)).toEqual({ today: [], later: [1, 2] });
    expect(splitByBudget([1, 2], 99)).toEqual({ today: [1, 2], later: [] });
    expect(splitByBudget([1, 2], -4)).toEqual({ today: [], later: [1, 2] });
  });
});
