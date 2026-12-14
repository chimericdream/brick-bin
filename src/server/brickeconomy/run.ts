import {
  adoptItemIds,
  finishBeRun,
  forgetAddAttempt,
  forgetMissing,
  getBeSettings,
  listSyncRows,
  loadDesired,
  recordAddFailed,
  recordAdded,
  recordChangeFailed,
  recordPullSnapshot,
  recordPullValues,
  recordRemoved,
  recordUpdated,
  resetUncertain,
  startBeRun,
  updateBeRun,
  type BeRunPatch,
} from '../data/be-sync';
import type { DataContext } from '../data/context';
import { assertAdmin } from '../data/visibility';
import {
  addCopies,
  BrickEconomyError,
  getSet,
  getUsage,
  isUncertainWrite,
  pullCollection,
  removeCopy,
  removeDetailLess,
  updateCondition,
  type BeConfig,
  type SetValues,
  type Usage,
  type WriteResult,
} from './client';
import type { BeCondition } from './condition';
import { RESERVE_CALLS, WRITE_GAP_MS } from './constants';
import {
  needsOpeningPull,
  planSync,
  reconcilePull,
  settleUncertain,
  splitByBudget,
  type PendingChange,
  type PulledCopy,
} from './plan';

/**
 * The sync run: what happens when an admin presses Sync (docs/BRICKECONOMY_PLAN.md section 3.4). It
 * reads the usage, pulls the collection, pushes as many pending changes as today's calls allow, and
 * pulls again if it added anything. Each result is saved as it arrives, so a crash keeps its
 * progress, and anything that does not fit stays pending for the next run. The network is behind
 * `Api`, so tests run the whole thing with a fake.
 */

export interface Api {
  getUsage(): Promise<Usage>;
  getSet(setNumber: string): Promise<SetValues>;
  pullCollection(): Promise<PulledCopy[]>;
  addCopies(i: {
    setNumber: string;
    quantity: number;
    condition: BeCondition;
  }): Promise<WriteResult>;
  updateCondition(i: {
    setNumber: string;
    itemId: number;
    condition: BeCondition;
  }): Promise<WriteResult>;
  removeCopy(i: { setNumber: string; itemId: number }): Promise<WriteResult>;
  removeDetailLess(i: { setNumber: string; quantity: number }): Promise<WriteResult>;
}

export const makeApi = (cfg: BeConfig): Api => ({
  getUsage: () => getUsage(cfg),
  getSet: (n) => getSet(cfg, n),
  pullCollection: () => pullCollection(cfg),
  addCopies: (i) => addCopies(cfg, i),
  updateCondition: (i) => updateCondition(cfg, i),
  removeCopy: (i) => removeCopy(cfg, i),
  removeDetailLess: (i) => removeDetailLess(cfg, i),
});

export interface RunDeps {
  api: Api;
  /**
   * How many copies BrickEconomy has that Brick Bin did not add the admin agreed to remove. Delete mode
   * removes none when the run finds more. Defaults to 0.
   */
  confirmedUnknownRemovals?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/** Ends a run early with a status and a message a person can act on. */
export class StopRun extends Error {
  constructor(
    public status: 'failed' | 'stopped_quota',
    message: string,
  ) {
    super(message);
  }
}

export const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Retries once when BrickEconomy says we are going too fast; a second time ends the run. */
export const withRateRetry =
  (sleep: (ms: number) => Promise<void>) =>
  async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof BrickEconomyError && e.kind === 'rate') {
        await sleep((e.retryAfterSeconds ?? 60) * 1000);
        return fn();
      }
      throw e;
    }
  };

/** Stats a run keeps, and saves as it goes. */
interface Stats {
  adds: number;
  updates: number;
  removes: number;
  unknownRemoved: number;
  pulls: number;
  notFound: number;
  errors: number;
  /** Copies dealt with, whether or not BrickEconomy took them: the progress bar's numerator. */
  processed: number;
  removedUnknown: { setNumber: string; condition: string | null; itemId: number | null }[];
}
const emptyStats = (): Stats => ({
  adds: 0,
  updates: 0,
  removes: 0,
  unknownRemoved: 0,
  pulls: 0,
  notFound: 0,
  errors: 0,
  processed: 0,
  removedUnknown: [],
});

/** How many copies a change covers. */
export const copiesIn = (c: PendingChange): number =>
  c.kind === 'add' ? c.copyIds.length : c.kind === 'remove_unknown' ? c.quantity : 1;

/** What the page says the run is doing while it sends this change. */
export function stepFor(c: PendingChange): string {
  switch (c.kind) {
    case 'add':
      return `Adding ${c.setNumber}${c.copyIds.length > 1 ? ` (${c.copyIds.length} copies)` : ''}`;
    case 'update':
      return `Changing ${c.setNumber}`;
    case 'remove':
      return `Removing ${c.setNumber}`;
    case 'remove_unknown':
      return `Removing ${c.setNumber}, which Brick Bin did not add`;
  }
}

/**
 * Starts a sync: creates the run row (so a second press is refused) and carries on in the
 * background. The page reads progress from the run row.
 */
export async function startSync(ctx: DataContext, deps: RunDeps): Promise<string> {
  assertAdmin(ctx);
  const runId = await startBeRun(ctx, 'sync', (deps.now ?? (() => new Date()))());
  void runSync(ctx, runId, deps).catch((e) => console.error('BrickEconomy sync crashed', e));
  return runId;
}

export async function runSync(ctx: DataContext, runId: string, deps: RunDeps): Promise<void> {
  assertAdmin(ctx);
  const { api } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? realSleep;
  const stats = emptyStats();
  const save = (extra: BeRunPatch = {}) => updateBeRun(ctx, runId, { ...stats, ...extra });
  let outcome: { status: 'succeeded' | 'failed' | 'stopped_quota'; error: string | null } = {
    status: 'succeeded',
    error: null,
  };

  const attempt = withRateRetry(sleep);

  let unknown: PulledCopy[] = [];
  let confirmsOurs = false;

  /** Sends one change. Returns a message to end the run with, or null to carry on. */
  const execute = async (change: PendingChange): Promise<string | null> => {
    switch (change.kind) {
      case 'add':
        try {
          // Written down before it is sent: if we stop before the answer is saved, the copies stay
          // "uncertain" and the next pull settles them, instead of looking unsent and being added twice.
          await recordAddFailed(ctx, {
            setNumber: change.setNumber,
            condition: change.condition,
            copyIds: change.copyIds,
            status: 'uncertain',
            error: 'Sent to BrickEconomy; its answer has not been saved yet.',
            now: now(),
          });
          const r = await attempt(() =>
            api.addCopies({
              setNumber: change.setNumber,
              quantity: change.copyIds.length,
              condition: change.condition,
            }),
          );
          await recordAdded(ctx, {
            setNumber: change.setNumber,
            condition: change.condition,
            copyIds: change.copyIds,
            itemIds: r.itemIds,
            now: now(),
          });
          stats.adds += change.copyIds.length;
        } catch (e) {
          const failed = async (status: 'not_found' | 'error' | 'uncertain', message: string) =>
            recordAddFailed(ctx, {
              setNumber: change.setNumber,
              condition: change.condition,
              copyIds: change.copyIds,
              status,
              error: message,
              now: now(),
            });
          if (!(e instanceof BrickEconomyError)) throw e;
          if (e.kind === 'unknown_object') {
            await failed('not_found', e.message);
            stats.notFound++;
          } else if (isUncertainWrite(e)) {
            await failed('uncertain', e.message);
            stats.errors++;
            return `An add may or may not have gone through (${e.message}) The next sync checks before sending anything again.`;
          } else if (['quota', 'auth', 'forbidden', 'rate'].includes(e.kind)) {
            // Refused outright, so nothing was created: the copies are simply still waiting.
            await forgetAddAttempt(ctx, change.copyIds);
            throw e;
          } else {
            await failed('error', e.message);
            stats.errors++;
          }
        }
        return null;

      case 'update':
        try {
          await attempt(() =>
            api.updateCondition({
              setNumber: change.setNumber,
              itemId: change.beItemId,
              condition: change.to,
            }),
          );
          await recordUpdated(ctx, { beItemId: change.beItemId, condition: change.to, now: now() });
          stats.updates++;
        } catch (e) {
          if (!(e instanceof BrickEconomyError)) throw e;
          if (['quota', 'auth', 'forbidden', 'rate'].includes(e.kind)) throw e;
          if (e.kind === 'unknown_object') {
            // BrickEconomy no longer has the copy: forget it so it is added again.
            await forgetMissing(ctx, [change.beItemId], now());
          } else {
            await recordChangeFailed(ctx, {
              beItemId: change.beItemId,
              error: e.message,
              now: now(),
            });
          }
          stats.errors++;
          if (isUncertainWrite(e))
            return `A change may or may not have gone through (${e.message})`;
        }
        return null;

      case 'remove':
        try {
          await attempt(() =>
            api.removeCopy({ setNumber: change.setNumber, itemId: change.beItemId }),
          );
          await recordRemoved(ctx, { beItemId: change.beItemId, now: now() });
          stats.removes++;
        } catch (e) {
          if (!(e instanceof BrickEconomyError)) throw e;
          if (['quota', 'auth', 'forbidden', 'rate'].includes(e.kind)) throw e;
          if (e.kind === 'unknown_object') {
            // Already gone.
            await recordRemoved(ctx, { beItemId: change.beItemId, now: now() });
            stats.removes++;
          } else {
            await recordChangeFailed(ctx, {
              beItemId: change.beItemId,
              error: e.message,
              now: now(),
            });
            stats.errors++;
            if (isUncertainWrite(e))
              return `A removal may or may not have gone through (${e.message})`;
          }
        }
        return null;

      case 'remove_unknown':
        try {
          if (change.beItemId !== null) {
            await attempt(() =>
              api.removeCopy({ setNumber: change.setNumber, itemId: change.beItemId! }),
            );
          } else {
            await attempt(() =>
              api.removeDetailLess({ setNumber: change.setNumber, quantity: change.quantity }),
            );
          }
          stats.unknownRemoved += change.quantity;
          const was = unknown.find(
            (u) =>
              u.setNumber === change.setNumber &&
              (change.beItemId === null ? u.itemId === null : u.itemId === change.beItemId),
          );
          for (let i = 0; i < change.quantity; i++) {
            stats.removedUnknown.push({
              setNumber: change.setNumber,
              condition: was?.condition ?? null,
              itemId: change.beItemId,
            });
          }
          // Forget what was removed, so the pending page does not list it again.
          let toDrop = change.quantity;
          unknown = unknown.filter((u) => {
            const match =
              u.setNumber === change.setNumber &&
              (change.beItemId === null ? u.itemId === null : u.itemId === change.beItemId);
            if (match && toDrop > 0) {
              toDrop--;
              return false;
            }
            return true;
          });
          await recordPullSnapshot(ctx, { at: now(), confirmsOurs: confirmsOurs, unknown });
        } catch (e) {
          if (!(e instanceof BrickEconomyError)) throw e;
          if (['quota', 'auth', 'forbidden', 'rate'].includes(e.kind)) throw e;
          stats.errors++;
          if (isUncertainWrite(e))
            return `A removal may or may not have gone through (${e.message})`;
        }
        return null;
    }
  };

  try {
    const usage = await api.getUsage();
    await save({ quotaBefore: usage.remaining });
    if (!usage.writesEnabled)
      throw new StopRun(
        'failed',
        'Write access is switched off for this API key. Switch it on in your BrickEconomy API profile.',
      );

    const settings = await getBeSettings(ctx);
    let rows = await listSyncRows(ctx);
    unknown = settings.lastPullUnknown;
    confirmsOurs = settings.lastPullConfirmsOurs;

    /** Reads the whole collection and brings our records in line with it. */
    const pull = async () => {
      const pulled = await attempt(() => api.pullCollection());
      stats.pulls++;
      // Our records as they are now: adds made earlier in this run must count as ours.
      rows = await listSyncRows(ctx);
      const at = now();
      const rec = reconcilePull(rows, pulled);
      await forgetMissing(ctx, [...rec.missingAtBe], at);
      // Copies the previous pull already showed were in the account before our add: never ours.
      const before = new Set(unknown.flatMap((u) => (u.itemId === null ? [] : [u.itemId])));
      const settled = settleUncertain(rows, rec.unknown, before);
      await adoptItemIds(ctx, settled.adopted, at);
      await resetUncertain(ctx, settled.retry, at);
      const values = new Map(rec.values);
      for (const a of settled.adopted) {
        const p = pulled.find((x) => x.itemId === a.beItemId);
        if (p) values.set(a.beItemId, { valueCents: p.valueCents, retired: p.retired });
      }
      await recordPullValues(ctx, values, at);
      unknown = settled.unknown;
      confirmsOurs = rec.pullConfirmsOurs || settled.adopted.length > 0;
      await recordPullSnapshot(ctx, { at, confirmsOurs, unknown });
      rows = await listSyncRows(ctx);
      await save();
    };

    // Opening pull. Skipped when nothing has been pushed (it would cost a call to learn the account
    // is empty), or when a recent pull is still current and nothing is waiting to be settled.
    if (needsOpeningPull(rows, settings.lastPullAt, now())) {
      await sleep(WRITE_GAP_MS);
      await save({ step: 'Reading your collection' });
      await pull();
    }

    const { desired } = await loadDesired(ctx);
    const plan = planSync({
      desired,
      rows,
      unknown,
      unknownMode: settings.unknownCopies,
      pullConfirmsOurs: confirmsOurs,
      confirmedUnknownRemovals: deps.confirmedUnknownRemovals ?? 0,
      now: now(),
    });
    const heldForConfirm =
      settings.unknownCopies === 'delete' &&
      confirmsOurs &&
      plan.unknown.length > (deps.confirmedUnknownRemovals ?? 0)
        ? plan.unknown.length
        : 0;

    // The budget comes from /usage, which is free and counts every call, ours or not.
    const fresh = await api.getUsage();
    const budget = fresh.remaining - RESERVE_CALLS - 1;
    const { today, later } = splitByBudget(plan.changes, budget);

    await save({ planned: today.reduce((n, c) => n + copiesIn(c), 0), step: 'Sending changes' });
    for (const change of today) {
      await sleep(WRITE_GAP_MS);
      await save({ step: stepFor(change) });
      const stop = await execute(change);
      stats.processed += copiesIn(change);
      await save();
      if (stop) throw new StopRun('failed', stop);
    }

    // Closing pull, only if something was added or changed: that is when new values appear.
    if (stats.adds + stats.updates > 0) {
      const left = await api.getUsage();
      if (left.remaining >= 1) {
        await sleep(WRITE_GAP_MS);
        await save({ step: 'Reading your values' });
        await pull();
      }
    }

    if (later.length > 0) {
      outcome = {
        status: 'stopped_quota',
        error: `${later.length} ${later.length === 1 ? 'change waits' : 'changes wait'} for another day's calls.`,
      };
    } else if (heldForConfirm > 0) {
      outcome = {
        status: 'succeeded',
        error: `BrickEconomy has ${heldForConfirm} ${heldForConfirm === 1 ? 'copy' : 'copies'} Brick Bin did not add, more than the ${deps.confirmedUnknownRemovals ?? 0} you agreed to remove. None were removed. Check the list and sync again.`,
      };
    }
  } catch (e) {
    outcome = describeFailure(e);
  }

  try {
    const after = await deps.api.getUsage();
    await save({ quotaAfter: after.remaining });
  } catch {
    await save().catch(() => undefined);
  }
  await finishBeRun(ctx, runId, { ...outcome, now: now() });
}

/** What a failure means for the run, in words a person can act on. */
export function describeFailure(e: unknown): { status: 'failed' | 'stopped_quota'; error: string } {
  if (e instanceof StopRun) return { status: e.status, error: e.message };
  if (e instanceof BrickEconomyError) {
    switch (e.kind) {
      case 'quota':
        return {
          status: 'stopped_quota',
          error: "BrickEconomy's daily limit of calls is used up. It resets at 00:00 UTC.",
        };
      case 'auth':
        return { status: 'failed', error: 'BrickEconomy did not accept the API key.' };
      case 'forbidden':
        return {
          status: 'failed',
          error:
            'Write access is switched off for this API key. Switch it on in your BrickEconomy API profile.',
        };
      case 'rate':
        return {
          status: 'failed',
          error: 'BrickEconomy asked us to slow down. Try again in a minute.',
        };
      default:
        return { status: 'failed', error: e.message };
    }
  }
  console.error('BrickEconomy sync failed', e);
  return { status: 'failed', error: 'Something went wrong. See the server log.' };
}
