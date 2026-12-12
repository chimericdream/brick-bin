/**
 * Limits and timings for the BrickEconomy integration. They are constants in code, not settings:
 * BrickEconomy's quota is a hard 100 calls a day per key, and its terms restrict automated access to
 * the API within the limits it publishes (docs/BRICKECONOMY_PLAN.md, sections 1 and 10).
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Calls kept back from every run, so a one-off "Refresh now" still works after a bulk run. */
export const RESERVE_CALLS = 10;
/** Calls a sync holds back for its two collection pulls (one before, one after). */
export const PULL_CALLS = 2;

/** BrickEconomy caches a set for 24 hours, so asking sooner only spends a call. */
export const MIN_REFETCH_AGE_MS = DAY;
/** The "Refresh stale" button leaves a set alone this long, so a small collection does not churn. */
export const STALE_REFETCH_AGE_MS = 7 * DAY;
/** A set BrickEconomy did not know is not asked about again for this long (it still costs a call). */
export const NOT_FOUND_COOLDOWN_MS = 30 * DAY;
/** After a failed call, the same item waits this long. */
export const ERROR_BACKOFF_MS = HOUR;
/** A pull is skipped when nothing changed and the last one is younger than this. */
export const PULL_MAX_AGE_MS = HOUR;

/** Writes are limited to 60 a minute; every other call we make to 30 a minute. */
export const WRITE_GAP_MS = 1_500;
export const READ_GAP_MS = 2_500;

/** `add` takes 1 to 100 copies per call. */
export const ADD_MAX_QUANTITY = 100;
export const REQUEST_TIMEOUT_MS = 20_000;
