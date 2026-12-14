import type { BeCondition } from './condition';
import {
  ADD_MAX_QUANTITY,
  ERROR_BACKOFF_MS,
  NOT_FOUND_COOLDOWN_MS,
  PULL_MAX_AGE_MS,
} from './constants';

/**
 * What to send to BrickEconomy, worked out by comparing what each copy should look like there with
 * what we last sent. Nothing here touches the network or the database, so the pending page and the
 * sync run share one answer and it is easy to test. docs/BRICKECONOMY_PLAN.md section 3.
 */

/** What BrickEconomy should hold for a copy, from its current state. */
export interface DesiredCopy {
  copyId: string;
  /** The number we send: `rb_set_num`, else the set number with `-1` added when it has no variation. */
  beSetNumber: string;
  condition: BeCondition;
}

export type SyncStatus = 'synced' | 'error' | 'not_found' | 'uncertain';

/** One row of `be_copy_sync`: what we last sent for a copy. */
export interface SyncRow {
  /** Null once the copy was purged: the row stays so the BrickEconomy copy can still be removed. */
  copyId: string | null;
  /** Null until an add has succeeded (a failed or uncertain add leaves a row with no id). */
  beItemId: number | null;
  /** The number last sent, or attempted. */
  sentSetNumber: string;
  sentCondition: BeCondition;
  status: SyncStatus;
  lastAttemptAt: Date | null;
}

/** A copy in the pulled collection that Brick Bin did not create. */
export interface PulledCopy {
  /** Null for a copy without details, which we never create. */
  itemId: number | null;
  setNumber: string;
  condition: string | null;
  valueCents: number | null;
  retired: boolean | null;
}

export type UnknownMode = 'leave' | 'delete';

export type PendingChange =
  | { kind: 'add'; setNumber: string; condition: BeCondition; copyIds: string[] }
  | {
      kind: 'update';
      copyId: string;
      beItemId: number;
      setNumber: string;
      from: BeCondition;
      to: BeCondition;
    }
  | {
      kind: 'remove';
      beItemId: number;
      setNumber: string;
      copyId: string | null;
      /** `copy_gone`: purged. `not_wanted`: trashed or no longer eligible. `renumber`: set number changed. */
      reason: 'copy_gone' | 'not_wanted' | 'renumber';
    }
  | {
      kind: 'remove_unknown';
      setNumber: string;
      /** The copy to remove, or null to remove `quantity` copies that have no details. */
      beItemId: number | null;
      quantity: number;
    };

export interface BlockedCopy {
  copyId: string;
  reason: 'not_found' | 'error' | 'uncertain';
  /** When it may be tried again, or null when it waits for a pull to settle it. */
  retryAt: Date | null;
}

/** How an unknown copy is treated this run. */
export interface UnknownEntry {
  copy: PulledCopy;
  /** `left`: leave-alone setting. `removed`: scheduled for removal. `held`: delete setting, but not safe yet. */
  action: 'left' | 'removed' | 'held';
}

export interface SyncPlanInput {
  desired: DesiredCopy[];
  rows: SyncRow[];
  /** Item ids the latest pull did not contain, so BrickEconomy no longer has them. */
  missingAtBe?: ReadonlySet<number>;
  /** Copies in the latest pull that we did not create. */
  unknown?: PulledCopy[];
  unknownMode?: UnknownMode;
  /** True only when the latest pull contained at least one copy of ours (the safeguard for deleting). */
  pullConfirmsOurs?: boolean;
  /**
   * How many unknown copies the admin agreed to remove. Delete mode removes none when more than this
   * are found (the pull may have found copies that appeared after they looked). Omit for no limit.
   */
  confirmedUnknownRemovals?: number;
  now: Date;
}

export interface SyncPlan {
  /** In the order they should be sent: removes, updates, adds, then removals of unknown copies. */
  changes: PendingChange[];
  blocked: BlockedCopy[];
  inSync: number;
  unknown: UnknownEntry[];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function planSync(input: SyncPlanInput): SyncPlan {
  const { now } = input;
  const missing = input.missingAtBe ?? new Set<number>();
  const desired = new Map(input.desired.map((d) => [d.copyId, d]));
  const rowByCopy = new Map<string, SyncRow>();
  for (const r of input.rows) if (r.copyId) rowByCopy.set(r.copyId, r);

  const removes: Extract<PendingChange, { kind: 'remove' }>[] = [];
  const updates: Extract<PendingChange, { kind: 'update' }>[] = [];
  const toAdd = new Map<string, { setNumber: string; condition: BeCondition; copyIds: string[] }>();
  const blocked: BlockedCopy[] = [];
  let inSync = 0;

  const queueAdd = (d: DesiredCopy) => {
    const key = `${d.beSetNumber}\u0000${d.condition}`;
    const group = toAdd.get(key) ?? {
      setNumber: d.beSetNumber,
      condition: d.condition,
      copyIds: [],
    };
    group.copyIds.push(d.copyId);
    toAdd.set(key, group);
  };

  // Rows with no wanted copy: remove whatever BrickEconomy holds for them.
  for (const r of input.rows) {
    const wanted = r.copyId !== null && desired.has(r.copyId);
    if (wanted || r.beItemId === null || missing.has(r.beItemId)) continue;
    removes.push({
      kind: 'remove',
      beItemId: r.beItemId,
      setNumber: r.sentSetNumber,
      copyId: r.copyId,
      reason: r.copyId === null ? 'copy_gone' : 'not_wanted',
    });
  }

  for (const d of input.desired) {
    const row = rowByCopy.get(d.copyId);
    if (!row || (row.beItemId !== null && missing.has(row.beItemId))) {
      queueAdd(d);
      continue;
    }
    if (row.beItemId === null) {
      // An add that did not stick. It waits, or is tried again.
      if (row.status === 'uncertain') {
        blocked.push({ copyId: d.copyId, reason: 'uncertain', retryAt: null });
        continue;
      }
      const sameNumber = row.sentSetNumber === d.beSetNumber;
      const last = row.lastAttemptAt?.getTime() ?? null;
      const wait =
        row.status === 'not_found' && sameNumber
          ? NOT_FOUND_COOLDOWN_MS
          : row.status === 'error'
            ? ERROR_BACKOFF_MS
            : 0;
      if (last !== null && wait > 0 && now.getTime() < last + wait) {
        blocked.push({
          copyId: d.copyId,
          reason: row.status === 'not_found' ? 'not_found' : 'error',
          retryAt: new Date(last + wait),
        });
        continue;
      }
      queueAdd(d);
      continue;
    }
    if (row.sentSetNumber !== d.beSetNumber) {
      removes.push({
        kind: 'remove',
        beItemId: row.beItemId,
        setNumber: row.sentSetNumber,
        copyId: d.copyId,
        reason: 'renumber',
      });
      queueAdd(d);
      continue;
    }
    if (row.sentCondition !== d.condition) {
      updates.push({
        kind: 'update',
        copyId: d.copyId,
        beItemId: row.beItemId,
        setNumber: row.sentSetNumber,
        from: row.sentCondition,
        to: d.condition,
      });
      continue;
    }
    inSync++;
  }

  const adds: Extract<PendingChange, { kind: 'add' }>[] = [];
  for (const g of [...toAdd.values()].toSorted(
    (a, b) => byText(a.setNumber, b.setNumber) || byText(a.condition, b.condition),
  )) {
    const ids = g.copyIds.toSorted(byText);
    for (let i = 0; i < ids.length; i += ADD_MAX_QUANTITY) {
      adds.push({
        kind: 'add',
        setNumber: g.setNumber,
        condition: g.condition,
        copyIds: ids.slice(i, i + ADD_MAX_QUANTITY),
      });
    }
  }

  // Copies BrickEconomy has that we did not add.
  const mode = input.unknownMode ?? 'leave';
  const confirmed = input.confirmedUnknownRemovals;
  const safe =
    input.pullConfirmsOurs === true &&
    (confirmed === undefined || (input.unknown ?? []).length <= confirmed);
  const unknown: UnknownEntry[] = [];
  const unknownRemovals: Extract<PendingChange, { kind: 'remove_unknown' }>[] = [];
  const detailLess = new Map<string, number>();
  for (const copy of input.unknown ?? []) {
    const action: UnknownEntry['action'] = mode === 'leave' ? 'left' : safe ? 'removed' : 'held';
    unknown.push({ copy, action });
    if (action !== 'removed') continue;
    if (copy.itemId === null) {
      detailLess.set(copy.setNumber, (detailLess.get(copy.setNumber) ?? 0) + 1);
    } else {
      unknownRemovals.push({
        kind: 'remove_unknown',
        setNumber: copy.setNumber,
        beItemId: copy.itemId,
        quantity: 1,
      });
    }
  }
  for (const [setNumber, n] of detailLess) {
    for (let left = n; left > 0; left -= ADD_MAX_QUANTITY) {
      unknownRemovals.push({
        kind: 'remove_unknown',
        setNumber,
        beItemId: null,
        quantity: Math.min(left, ADD_MAX_QUANTITY),
      });
    }
  }

  return {
    changes: [
      ...removes.toSorted((a, b) => byText(a.setNumber, b.setNumber) || a.beItemId - b.beItemId),
      ...updates.toSorted((a, b) => byText(a.setNumber, b.setNumber) || byText(a.copyId, b.copyId)),
      ...adds,
      ...unknownRemovals.toSorted(
        (a, b) => byText(a.setNumber, b.setNumber) || (a.beItemId ?? 0) - (b.beItemId ?? 0),
      ),
    ],
    blocked: blocked.toSorted((a, b) => byText(a.copyId, b.copyId)),
    inSync,
    unknown,
  };
}

/**
 * Whether a sync starts by reading the collection. Not when nothing has been pushed (it would cost a
 * call to learn an empty account is empty), and not when a recent read is still current and nothing
 * is waiting to be settled.
 */
export function needsOpeningPull(
  rows: Pick<SyncRow, 'beItemId' | 'status'>[],
  lastPullAt: Date | null,
  now: Date,
): boolean {
  const pushedBefore = rows.some((r) => r.beItemId !== null || r.status === 'uncertain');
  if (!pushedBefore) return false;
  const stale = !lastPullAt || now.getTime() - lastPullAt.getTime() >= PULL_MAX_AGE_MS;
  return stale || rows.some((r) => r.status === 'uncertain');
}

/** Every change is one call. A run does the first `budget` of them; the rest wait for the next. */
export function splitByBudget<T>(changes: T[], budget: number): { today: T[]; later: T[] } {
  const n = Math.max(0, Math.floor(budget));
  return { today: changes.slice(0, n), later: changes.slice(n) };
}

export interface PullReconciliation {
  /** BrickEconomy's value and retired flag for each copy of ours it returned, by item id. */
  values: Map<number, { valueCents: number | null; retired: boolean | null }>;
  /** Copies in the response that we did not create. */
  unknown: PulledCopy[];
  /** Item ids we hold that the response did not contain. */
  missingAtBe: Set<number>;
  /** True when at least one of our copies came back. */
  pullConfirmsOurs: boolean;
}

/** Matches a pulled collection to our rows by item id. */
export function reconcilePull(rows: SyncRow[], pulled: PulledCopy[]): PullReconciliation {
  const ours = new Set(rows.flatMap((r) => (r.beItemId === null ? [] : [r.beItemId])));
  const seen = new Set<number>();
  const values: PullReconciliation['values'] = new Map();
  const unknown: PulledCopy[] = [];
  for (const p of pulled) {
    if (p.itemId !== null && ours.has(p.itemId)) {
      seen.add(p.itemId);
      values.set(p.itemId, { valueCents: p.valueCents, retired: p.retired });
    } else {
      unknown.push(p);
    }
  }
  return {
    values,
    unknown,
    missingAtBe: new Set([...ours].filter((id) => !seen.has(id))),
    pullConfirmsOurs: seen.size > 0,
  };
}

export interface Settlement {
  /** Uncertain adds that turned out to have worked: the copy and the item id to record. */
  adopted: { copyId: string; beItemId: number }[];
  /** Uncertain adds with no matching copy at BrickEconomy: safe to try again. */
  retry: string[];
  /** The unknown copies left once the adopted ones are taken out. */
  unknown: PulledCopy[];
}

/**
 * Settles adds whose outcome was unclear (a timeout, a 5xx, a `GeneralError`). For each set number
 * and condition it adopts as many unknown copies as we expected, lowest item id first, and leaves
 * the rest to retry. Done before any unknown copy is removed, so the Delete setting can never remove
 * a copy we just made.
 */
export function settleUncertain(
  rows: SyncRow[],
  unknown: PulledCopy[],
  /** Item ids the previous pull already showed as unknown: those were there before our add. */
  before: ReadonlySet<number> = new Set(),
): Settlement {
  const uncertain = rows.filter(
    (r) => r.status === 'uncertain' && r.beItemId === null && r.copyId !== null,
  );
  const groups = new Map<string, string[]>();
  for (const r of uncertain) {
    const key = `${r.sentSetNumber}\u0000${r.sentCondition}`;
    groups.set(key, [...(groups.get(key) ?? []), r.copyId!]);
  }
  const adopted: Settlement['adopted'] = [];
  const retry: string[] = [];
  const taken = new Set<PulledCopy>();
  for (const [key, copyIds] of groups) {
    const [setNumber, condition] = key.split('\u0000');
    const candidates = unknown
      .filter(
        (u) =>
          u.itemId !== null &&
          !before.has(u.itemId) &&
          u.setNumber === setNumber &&
          u.condition === condition,
      )
      .toSorted((a, b) => a.itemId! - b.itemId!);
    copyIds.toSorted(byText).forEach((copyId, i) => {
      const c = candidates[i];
      if (c) {
        adopted.push({ copyId, beItemId: c.itemId! });
        taken.add(c);
      } else {
        retry.push(copyId);
      }
    });
  }
  return { adopted, retry, unknown: unknown.filter((u) => !taken.has(u)) };
}
