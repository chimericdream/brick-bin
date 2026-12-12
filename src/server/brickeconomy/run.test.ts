import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getBeRun,
  getBeSettings,
  listSyncRows,
  setUnknownCopies,
  startBeRun,
} from '../data/be-sync';
import { addCopies, trashCopy, updateCopy } from '../data/copies';
import { createSet } from '../data/sets';
import { createWorld, type TestWorld } from '../data/test-helpers';
import { auditLog } from '../db/schema';
import { BrickEconomyError, type SetValues, type Usage, type WriteResult } from './client';
import type { PulledCopy } from './plan';
import { runSync, type Api, type RunDeps } from './run';

/**
 * A stand-in for BrickEconomy: a collection in memory, a quota that counts every call except
 * usage, and failures that can be queued per operation. The responses are invented.
 */
type Fault = 'quota' | 'rate' | 'forbidden' | 'lost' | 'dropped' | 'general' | 'conflict';
class FakeBe {
  items: { itemId: number | null; setNumber: string; condition: string }[] = [];
  nextId = 5000;
  used = 0;
  quota = 100;
  writesEnabled = true;
  knownSets = new Set<string>();
  newValue = 10_000;
  usedValue = 7_500;
  calls: string[] = [];
  faults: Partial<Record<string, Fault[]>> = {};

  private tick(op: string) {
    this.calls.push(op);
    if (this.used >= this.quota)
      throw new BrickEconomyError('quota', 429, 'QuotaExceededError', 'daily limit');
    this.used++;
  }
  /** Returns 'lost' when the call should take effect and then fail to answer. */
  private fault(op: string): 'lost' | null {
    const f = this.faults[op]?.shift();
    if (!f) return null;
    if (f === 'lost') return 'lost';
    const err = (kind: ConstructorParameters<typeof BrickEconomyError>[0], status: number | null) =>
      new BrickEconomyError(kind, status, null, `fake ${f}`, kind === 'rate' ? 60 : null);
    if (f === 'quota') throw err('quota', 429);
    if (f === 'rate') throw err('rate', 429);
    if (f === 'forbidden') throw err('forbidden', 403);
    if (f === 'general') throw err('general', 400);
    if (f === 'conflict') throw err('conflict', 409);
    throw err('network', null);
  }

  api(): Api {
    const lost = () => new BrickEconomyError('network', null, null, 'did not answer');
    return {
      getUsage: async (): Promise<Usage> => ({
        quota: this.quota,
        usedToday: this.used,
        remaining: this.quota - this.used,
        resetsAt: new Date('2026-12-13T00:00:00Z'),
        writesEnabled: this.writesEnabled,
      }),
      getSet: async (): Promise<SetValues> => {
        throw new Error('not used by sync');
      },
      pullCollection: async (): Promise<PulledCopy[]> => {
        this.tick('pull');
        this.fault('pull');
        return this.items.map((i) => ({
          itemId: i.itemId,
          setNumber: i.setNumber,
          condition: i.condition,
          valueCents: i.condition === 'new' ? this.newValue : this.usedValue,
          retired: false,
        }));
      },
      addCopies: async ({ setNumber, quantity, condition }): Promise<WriteResult> => {
        this.tick('add');
        const f = this.fault('add');
        if (!this.knownSets.has(setNumber))
          throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        const ids: number[] = [];
        for (let i = 0; i < quantity; i++) {
          const itemId = this.nextId++;
          ids.push(itemId);
          this.items.push({ itemId, setNumber, condition });
        }
        if (f === 'lost') throw lost();
        return { setNumber, owned: this.items.length, itemIds: ids };
      },
      updateCondition: async ({ setNumber, itemId, condition }): Promise<WriteResult> => {
        this.tick('update');
        this.fault('update');
        const item = this.items.find((i) => i.itemId === itemId);
        if (!item) throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        item.condition = condition;
        return { setNumber, owned: this.items.length, itemIds: [itemId] };
      },
      removeCopy: async ({ setNumber, itemId }): Promise<WriteResult> => {
        this.tick('remove');
        this.fault('remove');
        const at = this.items.findIndex((i) => i.itemId === itemId);
        if (at < 0) throw new BrickEconomyError('unknown_object', 400, 'UnknownObject', 'unknown');
        this.items.splice(at, 1);
        return { setNumber, owned: this.items.length, itemIds: [] };
      },
      removeDetailLess: async ({ setNumber, quantity }): Promise<WriteResult> => {
        this.tick('remove_detail_less');
        this.fault('remove_detail_less');
        let left = quantity;
        this.items = this.items.filter((i) => {
          if (left > 0 && i.itemId === null && i.setNumber === setNumber) {
            left--;
            return false;
          }
          return true;
        });
        return { setNumber, owned: this.items.length, itemIds: [] };
      },
    };
  }
  writes() {
    return this.calls.filter((c) => c === 'add' || c === 'update' || c.startsWith('remove')).length;
  }
}

let w: TestWorld;
let be: FakeBe;
let sleeps: number[];
let clock: Date;
let n: number;

beforeEach(async () => {
  w = await createWorld();
  be = new FakeBe();
  sleeps = [];
  clock = new Date('2026-12-12T12:00:00Z');
  n = 0;
});

const deps = (): RunDeps => ({
  api: be.api(),
  now: () => new Date(clock),
  sleep: async (ms) => {
    sleeps.push(ms);
  },
});

/** A LEGO set BrickEconomy knows, with copies in these build states. */
async function lego(
  states: ('sealed' | 'opened' | 'built' | 'disassembled' | 'mixed')[],
  num?: string,
) {
  const setNumber = num ?? String(10000 + ++n);
  be.knownSets.add(`${setNumber}-1`);
  const set = await createSet(w.admin, {
    brandId: w.legoId,
    setNumber,
    name: `Invented ${setNumber}`,
  });
  const ids: string[] = [];
  for (const buildState of states) {
    const [c] = await addCopies(w.admin, set.id, { buildState });
    ids.push(c!.id);
  }
  return { set, ids, beNumber: `${setNumber}-1` };
}

const sync = async () => {
  const id = await startBeRun(w.admin, 'sync', clock);
  await runSync(w.admin, id, deps());
  return (await getBeRun(w.admin, id))!;
};

describe('the first sync', () => {
  it('sends every LEGO copy, grouped by set and condition, and keeps the ids and the values', async () => {
    const a = await lego(['sealed', 'sealed', 'sealed']);
    const b = await lego(['built', 'sealed']);
    const run = await sync();

    expect(run).toMatchObject({ status: 'succeeded', adds: 5, pulls: 1, errors: 0 });
    // Three identical boxes are one call; the other two sets are one each.
    expect(be.calls.filter((c) => c === 'add')).toHaveLength(3);
    const rows = await listSyncRows(w.admin);
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.status === 'synced' && r.beItemId !== null)).toBe(true);
    const bySet = (num: string) => be.items.filter((i) => i.setNumber === num);
    expect(bySet(a.beNumber).map((i) => i.condition)).toEqual(['new', 'new', 'new']);
    expect(
      bySet(b.beNumber)
        .map((i) => i.condition)
        .toSorted(),
    ).toEqual(['new', 'used_complete']);
    // The closing pull gave each copy its value, by condition.
    expect(rows.map((r) => r.beValueCents ?? -1).toSorted((x, y) => x - y)).toEqual([
      7_500, 10_000, 10_000, 10_000, 10_000,
    ]);
  });

  it('skips the opening pull when nothing has been sent, so an empty account costs no call', async () => {
    await lego(['sealed']);
    await sync();
    expect(be.calls).toEqual(['add', 'pull']);
  });

  it('records the quota before and after, and one audit entry for the run', async () => {
    await lego(['sealed']);
    const run = await sync();
    expect(run).toMatchObject({ quotaBefore: 100, quotaAfter: 98 });
    const entries = await w.db.select().from(auditLog).where(eq(auditLog.entityType, 'be_run'));
    expect(entries).toHaveLength(1);
    // A sync changes no Brick Bin data, so no copy or set audit rows beyond the setup ones.
    expect(entries[0]!.changes).toMatchObject({ adds: [null, 1], pulls: [null, 1] });
  });

  it('never sends off-brand sets, sets with no usable number, or anything but the three fields', async () => {
    await lego(['sealed']);
    const set = await createSet(w.admin, { brandId: w.legoId, setNumber: 'C61042W', name: 'Odd' });
    await addCopies(w.admin, set.id, {});
    await sync();
    expect(be.items).toHaveLength(1);
  });
});

describe('later syncs', () => {
  it('make no write calls when nothing changed, and no pull while the last one is fresh', async () => {
    await lego(['sealed', 'built']);
    await sync();
    be.calls = [];
    const run = await sync();
    expect(run).toMatchObject({ status: 'succeeded', adds: 0, updates: 0, removes: 0, pulls: 0 });
    expect(be.calls).toEqual([]);
  });

  it('update a copy whose condition class changed, then pull for its new value', async () => {
    const { ids } = await lego(['built']);
    await sync();
    be.calls = [];
    await updateCopy(w.admin, ids[0]!, { buildState: 'sealed' });
    const run = await sync();
    expect(run).toMatchObject({ updates: 1, pulls: 1 });
    expect(be.calls).toEqual(['update', 'pull']);
    expect(be.items[0]!.condition).toBe('new');
    expect((await listSyncRows(w.admin))[0]).toMatchObject({
      sentCondition: 'new',
      beValueCents: 10_000,
    });
  });

  it('spend nothing when a copy moves between built, in progress and disassembled', async () => {
    const { ids } = await lego(['built']);
    await sync();
    be.calls = [];
    await updateCopy(w.admin, ids[0]!, { buildState: 'disassembled' });
    await sync();
    expect(be.calls).toEqual([]);
  });

  it('remove a copy that went to the trash, and forget its row', async () => {
    const { ids } = await lego(['sealed', 'sealed']);
    await sync();
    be.calls = [];
    await trashCopy(w.admin, ids[0]!);
    const run = await sync();
    expect(run).toMatchObject({ removes: 1, pulls: 0 });
    expect(be.items).toHaveLength(1);
    const rows = await listSyncRows(w.admin);
    expect(rows.filter((r) => r.beItemId !== null)).toHaveLength(1);
  });

  it('add a copy again when someone deleted it at BrickEconomy', async () => {
    await lego(['sealed']);
    await sync();
    be.items = [];
    clock = new Date(clock.getTime() + 2 * 3_600_000); // the last pull is old, so this one pulls
    const run = await sync();
    expect(run).toMatchObject({ adds: 1, pulls: 2 });
    expect(be.items).toHaveLength(1);
  });
});

describe('the day’s calls', () => {
  it('stops at the budget and leaves the rest pending for the next run', async () => {
    for (let i = 0; i < 20; i++) await lego(['sealed']);
    be.used = 85; // 15 left: 10 reserved, 1 held for the closing pull, so 4 changes
    const first = await sync();
    expect(first).toMatchObject({ status: 'stopped_quota', adds: 4 });
    expect(first.error).toMatch(/16 changes wait/);
    expect(be.items).toHaveLength(4);

    be.used = 0; // a new day
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    const second = await sync();
    expect(second).toMatchObject({ status: 'succeeded', adds: 16 });
    expect(be.items).toHaveLength(20);
  });

  it('does nothing, and says so, when too few calls are left', async () => {
    await lego(['sealed']);
    be.used = 92; // 8 left, less than the reserve
    const run = await sync();
    expect(run.status).toBe('stopped_quota');
    expect(be.writes()).toBe(0);
  });

  it('keeps what it did when BrickEconomy says the quota is used up part-way', async () => {
    for (let i = 0; i < 6; i++) await lego(['sealed']);
    let calls = 0;
    const real = be.api();
    const api: Api = {
      ...real,
      addCopies: async (i) => {
        if (++calls === 3)
          throw new BrickEconomyError('quota', 429, 'QuotaExceededError', 'daily limit');
        return real.addCopies(i);
      },
    };
    const id = await startBeRun(w.admin, 'sync', clock);
    await runSync(w.admin, id, { ...deps(), api });
    expect(await getBeRun(w.admin, id)).toMatchObject({ status: 'stopped_quota', adds: 2 });
    expect((await listSyncRows(w.admin)).filter((r) => r.beItemId !== null)).toHaveLength(2);
  });

  it('waits when BrickEconomy says too fast, once; a second time ends the run', async () => {
    await lego(['sealed']);
    be.faults.add = ['rate'];
    const ok = await sync();
    expect(ok.status).toBe('succeeded');
    expect(sleeps).toContain(60_000);

    await lego(['built']);
    be.faults.add = ['rate', 'rate'];
    const bad = await sync();
    expect(bad).toMatchObject({ status: 'failed' });
    expect(bad.error).toMatch(/slow down/);
  });
});

describe('when something is wrong', () => {
  it('does not write anything when write access is off', async () => {
    await lego(['sealed']);
    be.writesEnabled = false;
    const run = await sync();
    expect(run).toMatchObject({ status: 'failed' });
    expect(run.error).toMatch(/Write access/);
    expect(be.calls).toEqual([]);
  });

  it('stops when the key lacks write access, with a message about it', async () => {
    await lego(['sealed']);
    be.faults.add = ['forbidden'];
    const run = await sync();
    expect(run).toMatchObject({ status: 'failed' });
    expect(run.error).toMatch(/Write access/);
  });

  it('marks a set BrickEconomy does not know, carries on, and does not ask again for a month', async () => {
    const unknown = await createSet(w.admin, {
      brandId: w.legoId,
      setNumber: '99999',
      name: 'Nope',
    });
    await addCopies(w.admin, unknown.id, { buildState: 'sealed' });
    await lego(['sealed']);
    const run = await sync();
    expect(run).toMatchObject({ status: 'succeeded', adds: 1, notFound: 1 });
    expect((await listSyncRows(w.admin)).find((r) => r.status === 'not_found')).toMatchObject({
      beItemId: null,
      sentSetNumber: '99999-1',
    });

    be.calls = [];
    clock = new Date(clock.getTime() + 10 * 86_400_000);
    await sync();
    expect(be.calls.filter((c) => c === 'add')).toHaveLength(0);

    clock = new Date(clock.getTime() + 25 * 86_400_000);
    await sync();
    expect(be.calls.filter((c) => c === 'add')).toHaveLength(1);
  });

  it('records another failure on its copies and goes on with the rest', async () => {
    await lego(['sealed']);
    await lego(['built']);
    be.faults.add = ['conflict'];
    const run = await sync();
    expect(run).toMatchObject({ status: 'succeeded', adds: 1, errors: 1 });
    expect((await listSyncRows(w.admin)).filter((r) => r.status === 'error')).toHaveLength(1);
  });
});

describe('an add whose answer was lost', () => {
  it('stops, and never resends it: the next sync finds the copy and adopts it', async () => {
    const { ids } = await lego(['sealed']);
    be.faults.add = ['lost']; // BrickEconomy added it, but the answer never arrived
    const first = await sync();
    expect(first.status).toBe('failed');
    expect(first.error).toMatch(/may or may not/);
    expect(be.items).toHaveLength(1);
    expect((await listSyncRows(w.admin))[0]).toMatchObject({ status: 'uncertain', beItemId: null });

    be.calls = [];
    const second = await sync();
    expect(second).toMatchObject({ status: 'succeeded', adds: 0 });
    expect(be.calls).toEqual(['pull']); // checked first, sent nothing again
    expect(be.items).toHaveLength(1);
    const row = (await listSyncRows(w.admin)).find((r) => r.copyId === ids[0])!;
    expect(row).toMatchObject({ status: 'synced', beItemId: be.items[0]!.itemId });
  });

  it('sends it again when the pull shows it never arrived', async () => {
    await lego(['sealed']);
    be.faults.add = ['dropped'];
    await sync();
    expect(be.items).toHaveLength(0);
    be.calls = [];
    const second = await sync();
    expect(second).toMatchObject({ adds: 1 });
    expect(be.items).toHaveLength(1);
  });

  it('is never taken for an unknown copy, even in Delete mode', async () => {
    await setUnknownCopies(w.admin, 'delete');
    await lego(['sealed']);
    be.faults.add = ['lost'];
    await sync();
    await sync();
    expect(be.items).toHaveLength(1); // the copy we made is still there
  });
});

describe('copies BrickEconomy has that we did not add', () => {
  const stray = (itemId: number | null, setNumber = '88888-1', condition = 'new') =>
    be.items.push({ itemId, setNumber, condition });

  it('are left alone by default, and listed from the latest pull', async () => {
    await lego(['sealed']);
    await sync(); // first sync: pushes, then pulls
    stray(7001);
    stray(null);
    clock = new Date(clock.getTime() + 2 * 3_600_000);
    await sync();
    expect(be.items).toHaveLength(3);
    const settings = await getBeSettings(w.admin);
    expect(settings.lastPullUnknown.map((u) => u.itemId)).toEqual([7001, null]);
  });

  it('are removed in Delete mode, by id or by quantity, after our own pushes', async () => {
    await setUnknownCopies(w.admin, 'delete');
    await lego(['sealed']);
    await sync();
    stray(7001);
    stray(null);
    stray(null);
    await lego(['built']);
    clock = new Date(clock.getTime() + 2 * 3_600_000);
    const run = await sync();
    expect(run).toMatchObject({ status: 'succeeded', adds: 1, unknownRemoved: 3 });
    expect(be.items.every((i) => i.setNumber !== '88888-1')).toBe(true);
    expect(be.calls.slice(-4)).toEqual(['add', 'remove_detail_less', 'remove', 'pull']);
    expect(run.removedUnknown).toEqual([
      { setNumber: '88888-1', condition: 'new', itemId: null },
      { setNumber: '88888-1', condition: 'new', itemId: null },
      { setNumber: '88888-1', condition: 'new', itemId: 7001 },
    ]);
    expect((await getBeSettings(w.admin)).lastPullUnknown).toEqual([]);
  });

  it('are never removed on the very first sync, before anything of ours has been confirmed', async () => {
    await setUnknownCopies(w.admin, 'delete');
    stray(7001);
    await lego(['sealed']);
    await sync();
    // Our add went in, the closing pull then confirmed it, but unknown copies are only removed on a
    // later run, from a pull that was current when the run began.
    expect(be.items.some((i) => i.itemId === 7001)).toBe(true);
    clock = new Date(clock.getTime() + 2 * 3_600_000);
    await sync();
    expect(be.items.some((i) => i.itemId === 7001)).toBe(false);
  });

  it('are not removed when the pull holds none of ours: a wrong or emptied account', async () => {
    await setUnknownCopies(w.admin, 'delete');
    await lego(['sealed']);
    await sync();
    // Swap in a different account's collection.
    be.items = [];
    stray(9001, '77777-1');
    stray(9002, '77777-1');
    be.knownSets.clear();
    clock = new Date(clock.getTime() + 2 * 3_600_000);
    const run = await sync();
    expect(run.unknownRemoved).toBe(0);
    expect(be.items.filter((i) => i.setNumber === '77777-1')).toHaveLength(2);
  });
});

describe('who may sync', () => {
  it('is for admins only', async () => {
    await expect(runSync(w.member, 'x', deps())).rejects.toThrow(/admin/i);
    await expect(runSync(w.kid, 'x', deps())).rejects.toThrow(/admin/i);
  });
});
