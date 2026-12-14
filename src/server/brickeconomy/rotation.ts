import {
  ERROR_BACKOFF_MS,
  MIN_REFETCH_AGE_MS,
  NOT_FOUND_COOLDOWN_MS,
  RESERVE_CALLS,
} from './constants';

/**
 * The fallback: asking BrickEconomy about one set at a time (`set/{number}`), for sets the
 * collection pull does not value. The quota is 100 calls a day, so this takes the stalest sets first
 * and stops when the day's budget is spent. docs/BRICKECONOMY_PLAN.md section 5.
 */

export interface RefreshCandidate {
  setId: string;
  name: string;
  /** The result of the last lookup, or null if we never asked. */
  status: 'ok' | 'not_found' | 'error' | null;
  fetchedAt: Date | null;
  lastAttemptAt: Date | null;
  /** True when the collection pull already values this set's copies, so a lookup would be wasted. */
  valuedByPull: boolean;
}

export type SkipReason = 'pulled' | 'fresh' | 'not_found' | 'backoff' | 'over_budget';

export interface RefreshPlan {
  toFetch: RefreshCandidate[];
  skipped: { setId: string; reason: SkipReason }[];
  /** Calls this run may spend. */
  budget: number;
}

export interface RefreshInput {
  candidates: RefreshCandidate[];
  /** `remaining` from `GET /usage`. */
  remaining: number;
  /** Cap from the button ("Refresh 20 sets"). Omit for as many as the budget allows. */
  requested?: number;
  /** A set fetched more recently than this is left alone. */
  minAgeMs?: number;
  /** The candidates were picked by name (a set's own "Refresh now"), so a pulled value does not skip them. */
  chosen?: boolean;
  now: Date;
}

const byName = (a: RefreshCandidate, b: RefreshCandidate) =>
  a.name.toLowerCase() < b.name.toLowerCase()
    ? -1
    : a.name.toLowerCase() > b.name.toLowerCase()
      ? 1
      : a.setId < b.setId
        ? -1
        : 1;

export function planRefresh(input: RefreshInput): RefreshPlan {
  const { now } = input;
  const minAge = input.minAgeMs ?? MIN_REFETCH_AGE_MS;
  const budget = Math.max(
    0,
    Math.min(input.requested ?? Number.POSITIVE_INFINITY, input.remaining - RESERVE_CALLS),
  );

  const skipped: RefreshPlan['skipped'] = [];
  const eligible: RefreshCandidate[] = [];
  for (const c of input.candidates) {
    const sinceFetch = c.fetchedAt ? now.getTime() - c.fetchedAt.getTime() : Infinity;
    const sinceTry = c.lastAttemptAt ? now.getTime() - c.lastAttemptAt.getTime() : Infinity;
    if (c.valuedByPull && !input.chosen) skipped.push({ setId: c.setId, reason: 'pulled' });
    else if (sinceFetch < minAge) skipped.push({ setId: c.setId, reason: 'fresh' });
    else if (c.status === 'not_found' && sinceTry < NOT_FOUND_COOLDOWN_MS)
      skipped.push({ setId: c.setId, reason: 'not_found' });
    else if (c.status === 'error' && sinceTry < ERROR_BACKOFF_MS)
      skipped.push({ setId: c.setId, reason: 'backoff' });
    else eligible.push(c);
  }

  // Never fetched first, then the oldest fetch, then by name.
  const ordered = eligible.toSorted((a, b) => {
    if ((a.fetchedAt === null) !== (b.fetchedAt === null)) return a.fetchedAt === null ? -1 : 1;
    if (a.fetchedAt && b.fetchedAt && a.fetchedAt.getTime() !== b.fetchedAt.getTime())
      return a.fetchedAt.getTime() - b.fetchedAt.getTime();
    return byName(a, b);
  });
  const toFetch = ordered.slice(0, budget);
  for (const c of ordered.slice(budget)) skipped.push({ setId: c.setId, reason: 'over_budget' });
  return { toFetch, skipped, budget };
}
