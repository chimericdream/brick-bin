import {
  finishBeRun,
  listRefreshCandidates,
  recordLookup,
  recordLookupFailed,
  startBeRun,
  updateBeRun,
  type BeRunPatch,
} from '../data/be-sync';
import type { DataContext } from '../data/context';
import { assertAdmin } from '../data/visibility';
import { BrickEconomyError } from './client';
import { READ_GAP_MS, RESERVE_CALLS } from './constants';
import { planRefresh } from './rotation';
import { describeFailure, realSleep, withRateRetry, type RunDeps } from './run';

/**
 * Refreshing values one set at a time (`set/{number}`): the fallback for sets the collection pull
 * does not value, and "Refresh now" on a single set. It takes the stalest sets first and stops when
 * the day's calls are spent (docs/BRICKECONOMY_PLAN.md section 5).
 */

export interface RefreshOptions {
  /** At most this many lookups. Omit for as many as today's budget allows. */
  requested?: number;
  /** A set fetched more recently than this is left alone. Defaults to BrickEconomy's 24-hour cache. */
  minAgeMs?: number;
  /** Only these sets (for "Refresh now" on one set). */
  setIds?: string[];
}

export async function startRefresh(
  ctx: DataContext,
  deps: RunDeps,
  opts: RefreshOptions = {},
): Promise<string> {
  assertAdmin(ctx);
  const runId = await startBeRun(ctx, 'refresh', (deps.now ?? (() => new Date()))());
  void runRefresh(ctx, runId, deps, opts).catch((e) =>
    console.error('BrickEconomy refresh crashed', e),
  );
  return runId;
}

export async function runRefresh(
  ctx: DataContext,
  runId: string,
  deps: RunDeps,
  opts: RefreshOptions = {},
): Promise<void> {
  assertAdmin(ctx);
  const { api } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? realSleep;
  const attempt = withRateRetry(sleep);
  const stats = { lookups: 0, notFound: 0, errors: 0 };
  const save = (extra: BeRunPatch = {}) => updateBeRun(ctx, runId, { ...stats, ...extra });
  let outcome: { status: 'succeeded' | 'failed' | 'stopped_quota'; error: string | null } = {
    status: 'succeeded',
    error: null,
  };

  try {
    const usage = await api.getUsage();
    await save({ quotaBefore: usage.remaining });

    const all = await listRefreshCandidates(ctx);
    const candidates = opts.setIds ? all.filter((c) => opts.setIds!.includes(c.setId)) : all;
    const plan = planRefresh({
      candidates,
      remaining: usage.remaining,
      requested: opts.requested,
      minAgeMs: opts.minAgeMs,
      chosen: opts.setIds !== undefined,
      now: now(),
    });
    const numberOf = new Map(all.map((c) => [c.setId, c.beSetNumber]));

    if (
      plan.budget === 0 &&
      candidates.length > 0 &&
      plan.skipped.some((s) => s.reason === 'over_budget')
    ) {
      outcome = {
        status: 'stopped_quota',
        error: `Only ${usage.remaining} calls are left today, and ${RESERVE_CALLS} are kept back.`,
      };
    }

    let inARow = 0;
    for (const c of plan.toFetch) {
      await sleep(READ_GAP_MS);
      const beSetNumber = numberOf.get(c.setId)!;
      try {
        const values = await attempt(() => api.getSet(beSetNumber));
        await recordLookup(ctx, { setId: c.setId, beSetNumber, values, now: now() });
        stats.lookups++;
        inARow = 0;
      } catch (e) {
        if (!(e instanceof BrickEconomyError)) throw e;
        // The daily limit, a bad key and going too fast end the run; the rest are about one set.
        if (['quota', 'auth', 'forbidden', 'rate'].includes(e.kind)) throw e;
        stats.lookups++;
        if (e.kind === 'unknown_object') {
          await recordLookupFailed(ctx, {
            setId: c.setId,
            beSetNumber,
            status: 'not_found',
            error: e.message,
            now: now(),
          });
          stats.notFound++;
          inARow = 0;
        } else {
          await recordLookupFailed(ctx, {
            setId: c.setId,
            beSetNumber,
            status: 'error',
            error: e.message,
            now: now(),
          });
          stats.errors++;
          if (++inARow >= 3) {
            outcome = {
              status: 'failed',
              error: 'BrickEconomy is not answering. Try again later.',
            };
            await save();
            break;
          }
        }
      }
      await save();
    }
  } catch (e) {
    outcome = describeFailure(e);
  }

  try {
    await save({ quotaAfter: (await api.getUsage()).remaining });
  } catch {
    await save().catch(() => undefined);
  }
  await finishBeRun(ctx, runId, { ...outcome, now: now() });
}
