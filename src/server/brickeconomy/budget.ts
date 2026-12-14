import { RESERVE_CALLS } from './constants';

/**
 * What a sync will cost today, worked out the way the run works it out (`runSync` in `run.ts`):
 * an opening pull when one is due, then as many pending changes as the calls left allow after the
 * reserve and one call held back for the closing pull, then that closing pull if any copy was added
 * or changed. Pure, so the page and the confirm dialog say what the run will do.
 */
export interface SyncEstimateInput {
  /** Calls left today from `/usage`, or null when that could not be read. */
  remaining: number | null;
  /** What each pending change is, in the order the run sends them. */
  changes: { kind: 'add' | 'update' | 'remove' | 'remove_unknown' }[];
  openingPull: boolean;
}

export interface SyncEstimate {
  /** Changes this run sends. */
  today: number;
  /** Changes that wait for another day's calls. */
  later: number;
  pushes: number;
  /** Opening and closing pulls. */
  pulls: number;
  /** Everything this run spends: pushes plus pulls. */
  calls: number;
}

export function estimateSync(input: SyncEstimateInput): SyncEstimate {
  const { changes } = input;
  if (input.remaining === null) {
    return { today: 0, later: changes.length, pushes: 0, pulls: 0, calls: 0 };
  }
  const opening = input.openingPull && input.remaining >= 1 ? 1 : 0;
  const budget = Math.max(0, input.remaining - opening - RESERVE_CALLS - 1);
  const today = Math.min(changes.length, budget);
  const sent = changes.slice(0, today);
  const closing = sent.some((c) => c.kind === 'add' || c.kind === 'update') ? 1 : 0;
  return {
    today,
    later: changes.length - today,
    pushes: today,
    pulls: opening + closing,
    calls: opening + today + closing,
  };
}
