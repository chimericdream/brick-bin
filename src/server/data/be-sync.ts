import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import type { SetValues } from '../brickeconomy/client';
import { beCondition, isBeCondition, type BeCondition } from '../brickeconomy/condition';
import type { DesiredCopy, PulledCopy, SyncRow, UnknownMode } from '../brickeconomy/plan';
import type { RefreshCandidate } from '../brickeconomy/rotation';
import type { Db } from '../db/client';
import { beCopySync, beRuns, beSettings, brands, copies, setValues, sets } from '../db/schema';
import { recordAudit } from './audit';
import type { DataContext } from './context';
import { openMissingByCopy } from './missing';
import { assertAdmin, copyVisibilityCondition } from './visibility';

/**
 * Everything the BrickEconomy sync reads and writes in the database (docs/BRICKECONOMY_PLAN.md
 * section 3 and 4). It is for admins only: a sync changes a third-party account, and its settings
 * are not for kid profiles or members. A sync changes no Brick Bin data, so it writes no per-copy
 * audit rows, only one per run and one per settings change.
 */

// ---------------------------------------------------------------------------
// What each copy should look like at BrickEconomy
// ---------------------------------------------------------------------------

export type NotSentReason = 'off_brand' | 'no_set_number' | 'bad_number';

export interface NotSent {
  copyId: string;
  setId: string;
  setName: string;
  setNumber: string | null;
  reason: NotSentReason;
}

/**
 * The number BrickEconomy knows a LEGO set by: the Rebrickable number when the set is linked
 * (`10294-1`), else the printed number with the variation added (`10294` becomes `10294-1`).
 * Anything that is not a plain LEGO number (`C61042W`) is not sent.
 */
export function beSetNumberFor(set: {
  setNumber: string | null;
  rbSetNum: string | null;
}): string | null {
  const rb = set.rbSetNum?.trim();
  if (rb && /^\d+-\d+$/.test(rb)) return rb;
  const n = set.setNumber?.trim();
  if (!n) return null;
  if (/^\d+$/.test(n)) return `${n}-1`;
  if (/^\d+-\d+$/.test(n)) return n;
  return null;
}

export interface DesiredState {
  desired: DesiredCopy[];
  notSent: NotSent[];
}

/** Every live copy, sorted into "send this" and "cannot be sent, and why". */
export async function loadDesired(ctx: DataContext): Promise<DesiredState> {
  assertAdmin(ctx);
  const rows = await ctx.db
    .select({
      copyId: copies.id,
      buildState: copies.buildState,
      setId: sets.id,
      setName: sets.name,
      setNumber: sets.setNumber,
      rbSetNum: sets.rbSetNum,
      isLego: brands.isLego,
    })
    .from(copies)
    .innerJoin(sets, eq(sets.id, copies.setId))
    .innerJoin(brands, eq(brands.id, sets.brandId))
    .where(copyVisibilityCondition(ctx));
  const missing = await openMissingByCopy(
    ctx,
    rows.map((r) => r.copyId),
  );
  const desired: DesiredCopy[] = [];
  const notSent: NotSent[] = [];
  for (const r of rows) {
    const skip = (reason: NotSentReason) =>
      notSent.push({
        copyId: r.copyId,
        setId: r.setId,
        setName: r.setName,
        setNumber: r.setNumber,
        reason,
      });
    if (!r.isLego) {
      skip('off_brand');
      continue;
    }
    if (!r.setNumber?.trim() && !r.rbSetNum?.trim()) {
      skip('no_set_number');
      continue;
    }
    const number = beSetNumberFor(r);
    if (!number) {
      skip('bad_number');
      continue;
    }
    desired.push({
      copyId: r.copyId,
      beSetNumber: number,
      condition: beCondition({
        buildState: r.buildState,
        openMissingPieces: missing.get(r.copyId) ?? 0,
      }),
    });
  }
  return { desired, notSent };
}

// ---------------------------------------------------------------------------
// What was last sent
// ---------------------------------------------------------------------------

export interface SyncRowRecord extends SyncRow {
  id: string;
  beValueCents: number | null;
  beRetired: boolean | null;
  beValueAt: Date | null;
  sentAt: Date | null;
  lastError: string | null;
}

export async function listSyncRows(ctx: DataContext): Promise<SyncRowRecord[]> {
  assertAdmin(ctx);
  const rows = await ctx.db
    .select()
    .from(beCopySync)
    .where(eq(beCopySync.householdId, ctx.householdId));
  return rows.map((r) => ({
    id: r.id,
    copyId: r.copyId,
    beItemId: r.beItemId,
    sentSetNumber: r.sentSetNumber,
    sentCondition: isBeCondition(r.sentCondition) ? r.sentCondition : 'new',
    status: r.status,
    lastAttemptAt: r.lastAttemptAt,
    beValueCents: r.beValueCents,
    beRetired: r.beRetired,
    beValueAt: r.beValueAt,
    sentAt: r.sentAt,
    lastError: r.lastError,
  }));
}

const scoped = (ctx: DataContext) => eq(beCopySync.householdId, ctx.householdId);

/** An add worked: remember each copy's item id and what was sent for it. */
export async function recordAdded(
  ctx: DataContext,
  input: {
    setNumber: string;
    condition: BeCondition;
    copyIds: string[];
    itemIds: number[];
    now: Date;
  },
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    for (const [i, copyId] of input.copyIds.entries()) {
      const itemId = input.itemIds[i];
      // BrickEconomy answered with fewer ids than copies: treat the rest as unclear, never as sent.
      const values = {
        householdId: ctx.householdId,
        copyId,
        beItemId: itemId ?? null,
        sentSetNumber: input.setNumber,
        sentCondition: input.condition,
        sentAt: itemId === undefined ? null : input.now,
        status: itemId === undefined ? ('uncertain' as const) : ('synced' as const),
        lastAttemptAt: input.now,
        lastError: itemId === undefined ? 'BrickEconomy returned too few item ids.' : null,
        beValueCents: null,
        beRetired: null,
        beValueAt: null,
        updatedAt: input.now,
      };
      await tx
        .insert(beCopySync)
        .values(values)
        .onConflictDoUpdate({ target: beCopySync.copyId, set: values });
    }
  });
}

/** An add was refused outright, so nothing was created: forget the record made before sending it. */
export async function forgetAddAttempt(ctx: DataContext, copyIds: string[]): Promise<void> {
  assertAdmin(ctx);
  if (copyIds.length === 0) return;
  await ctx.db
    .delete(beCopySync)
    .where(
      and(
        scoped(ctx),
        inArray(beCopySync.copyId, copyIds),
        isNull(beCopySync.beItemId),
        eq(beCopySync.status, 'uncertain'),
      ),
    );
}

/** An add did not work. `uncertain` means it may have: the next pull settles it. */
export async function recordAddFailed(
  ctx: DataContext,
  input: {
    setNumber: string;
    condition: BeCondition;
    copyIds: string[];
    status: 'not_found' | 'error' | 'uncertain';
    error: string;
    now: Date;
  },
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    for (const copyId of input.copyIds) {
      const values = {
        householdId: ctx.householdId,
        copyId,
        beItemId: null,
        sentSetNumber: input.setNumber,
        sentCondition: input.condition,
        sentAt: null,
        status: input.status,
        lastAttemptAt: input.now,
        lastError: input.error.slice(0, 500),
        beValueCents: null,
        beRetired: null,
        beValueAt: null,
        updatedAt: input.now,
      };
      await tx
        .insert(beCopySync)
        .values(values)
        .onConflictDoUpdate({ target: beCopySync.copyId, set: values });
    }
  });
}

export async function recordUpdated(
  ctx: DataContext,
  input: { beItemId: number; condition: BeCondition; now: Date },
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db
    .update(beCopySync)
    .set({
      sentCondition: input.condition,
      sentAt: input.now,
      status: 'synced',
      lastAttemptAt: input.now,
      lastError: null,
      // The value pulled earlier belonged to the old condition.
      beValueCents: null,
      beRetired: null,
      beValueAt: null,
      updatedAt: input.now,
    })
    .where(and(scoped(ctx), eq(beCopySync.beItemId, input.beItemId)));
}

/** A change to a copy that already exists at BrickEconomy failed; the row keeps what it had. */
export async function recordChangeFailed(
  ctx: DataContext,
  input: { beItemId: number; error: string; now: Date },
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db
    .update(beCopySync)
    .set({ lastAttemptAt: input.now, lastError: input.error.slice(0, 500), updatedAt: input.now })
    .where(and(scoped(ctx), eq(beCopySync.beItemId, input.beItemId)));
}

/**
 * A copy was removed from BrickEconomy (or was already gone). A row whose copy was purged has
 * nothing left to say, so it goes; any other row stays, with no item id, ready to be added again.
 */
export async function recordRemoved(
  ctx: DataContext,
  input: { beItemId: number; now: Date },
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const where = and(scoped(ctx), eq(beCopySync.beItemId, input.beItemId));
    const [row] = await tx.select({ copyId: beCopySync.copyId }).from(beCopySync).where(where);
    if (!row) return;
    if (row.copyId === null) {
      await tx.delete(beCopySync).where(where);
      return;
    }
    await tx
      .update(beCopySync)
      .set({
        beItemId: null,
        status: 'synced',
        sentAt: null,
        lastAttemptAt: input.now,
        lastError: null,
        beValueCents: null,
        beRetired: null,
        beValueAt: null,
        updatedAt: input.now,
      })
      .where(where);
  });
}

/** Copies BrickEconomy no longer has: forget the item ids so they are added again. */
export async function forgetMissing(ctx: DataContext, itemIds: number[], now: Date): Promise<void> {
  assertAdmin(ctx);
  if (itemIds.length === 0) return;
  await ctx.db.transaction(async (tx) => {
    const where = and(scoped(ctx), inArray(beCopySync.beItemId, itemIds));
    // Rows with no copy have nothing to add again.
    await tx.delete(beCopySync).where(and(where, sql`${beCopySync.copyId} is null`));
    await tx
      .update(beCopySync)
      .set({
        beItemId: null,
        status: 'synced',
        sentAt: null,
        lastError: 'Missing at BrickEconomy.',
        beValueCents: null,
        beRetired: null,
        beValueAt: null,
        updatedAt: now,
      })
      .where(where);
  });
}

/** Uncertain adds that did turn up in the pull: record the ids BrickEconomy gave them. */
export async function adoptItemIds(
  ctx: DataContext,
  adopted: { copyId: string; beItemId: number }[],
  now: Date,
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    for (const a of adopted) {
      await tx
        .update(beCopySync)
        .set({
          beItemId: a.beItemId,
          status: 'synced',
          sentAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(and(scoped(ctx), eq(beCopySync.copyId, a.copyId)));
    }
  });
}

/** Uncertain adds that never appeared: clear them so they are tried again at once. */
export async function resetUncertain(
  ctx: DataContext,
  copyIds: string[],
  now: Date,
): Promise<void> {
  assertAdmin(ctx);
  if (copyIds.length === 0) return;
  await ctx.db
    .update(beCopySync)
    .set({ status: 'synced', lastError: null, updatedAt: now })
    .where(and(scoped(ctx), inArray(beCopySync.copyId, copyIds)));
}

/** The values BrickEconomy gave our copies in the latest pull. */
export async function recordPullValues(
  ctx: DataContext,
  values: Map<number, { valueCents: number | null; retired: boolean | null }>,
  now: Date,
): Promise<void> {
  assertAdmin(ctx);
  if (values.size === 0) return;
  await ctx.db.transaction(async (tx) => {
    for (const [itemId, v] of values) {
      await tx
        .update(beCopySync)
        .set({ beValueCents: v.valueCents, beRetired: v.retired, beValueAt: now })
        .where(and(scoped(ctx), eq(beCopySync.beItemId, itemId)));
    }
  });
}

// ---------------------------------------------------------------------------
// Settings and the latest pull
// ---------------------------------------------------------------------------

export interface BeSettings {
  unknownCopies: UnknownMode;
  lastPullAt: Date | null;
  lastPullConfirmsOurs: boolean;
  lastPullUnknown: PulledCopy[];
}

export async function getBeSettings(ctx: DataContext): Promise<BeSettings> {
  assertAdmin(ctx);
  const [row] = await ctx.db
    .select()
    .from(beSettings)
    .where(eq(beSettings.householdId, ctx.householdId));
  return {
    unknownCopies: row?.unknownCopies ?? 'leave',
    lastPullAt: row?.lastPullAt ?? null,
    lastPullConfirmsOurs: row?.lastPullConfirmsOurs ?? false,
    lastPullUnknown: row?.lastPullUnknown ?? [],
  };
}

/** What to do with copies BrickEconomy has that Brick Bin did not add. Audited. */
export async function setUnknownCopies(ctx: DataContext, mode: UnknownMode): Promise<void> {
  assertAdmin(ctx);
  if (mode !== 'leave' && mode !== 'delete') throw new Error('Choose leave or delete.');
  await ctx.db.transaction(async (tx) => {
    const [before] = await tx
      .select({ unknownCopies: beSettings.unknownCopies })
      .from(beSettings)
      .where(eq(beSettings.householdId, ctx.householdId));
    const was = before?.unknownCopies ?? 'leave';
    await tx
      .insert(beSettings)
      .values({
        householdId: ctx.householdId,
        unknownCopies: mode,
        createdByUserId: ctx.viewer.userId,
        updatedByUserId: ctx.viewer.userId,
      })
      .onConflictDoUpdate({
        target: beSettings.householdId,
        set: { unknownCopies: mode, updatedByUserId: ctx.viewer.userId, updatedAt: new Date() },
      });
    if (was !== mode) {
      await recordAudit(tx, ctx, {
        entityType: 'be_settings',
        entityId: ctx.householdId,
        action: before ? 'update' : 'create',
        changes: { unknownCopies: [was, mode] },
      });
    }
  });
}

/** Keeps what the latest pull held that was not ours, for the pending page and the next run. */
export async function recordPullSnapshot(
  ctx: DataContext,
  input: { at: Date; confirmsOurs: boolean; unknown: PulledCopy[] },
): Promise<void> {
  assertAdmin(ctx);
  const values = {
    lastPullAt: input.at,
    lastPullConfirmsOurs: input.confirmsOurs,
    lastPullUnknown: input.unknown,
  };
  await ctx.db
    .insert(beSettings)
    .values({ householdId: ctx.householdId, ...values })
    .onConflictDoUpdate({ target: beSettings.householdId, set: values });
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export type BeRunRow = typeof beRuns.$inferSelect;
export type BeRunKind = BeRunRow['kind'];

export class RunAlreadyRunningError extends Error {
  constructor() {
    super('A BrickEconomy run is already in progress.');
    this.name = 'RunAlreadyRunningError';
  }
}

/** Creates the `running` row. A partial unique index makes a second concurrent run impossible. */
export async function startBeRun(
  ctx: DataContext,
  kind: BeRunKind,
  now = new Date(),
): Promise<string> {
  assertAdmin(ctx);
  try {
    const [row] = await ctx.db
      .insert(beRuns)
      .values({
        householdId: ctx.householdId,
        kind,
        startedAt: now,
        startedByUserId: ctx.viewer.userId,
        status: 'running',
      })
      .returning({ id: beRuns.id });
    return row!.id;
  } catch (e) {
    // The driver wraps the Postgres error; the unique-violation code is on the error or its cause.
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    const code = (e as { code?: string }).code ?? cause?.code;
    const text = `${(e as { message?: string }).message} ${cause?.message ?? ''}`;
    if (code === '23505' || text.includes('be_runs_one_running'))
      throw new RunAlreadyRunningError();
    throw e;
  }
}

export type BeRunPatch = Partial<
  Pick<
    BeRunRow,
    | 'adds'
    | 'updates'
    | 'removes'
    | 'unknownRemoved'
    | 'pulls'
    | 'lookups'
    | 'notFound'
    | 'errors'
    | 'removedUnknown'
    | 'quotaBefore'
    | 'quotaAfter'
    | 'planned'
    | 'processed'
    | 'step'
  >
>;

export async function updateBeRun(ctx: DataContext, id: string, patch: BeRunPatch): Promise<void> {
  assertAdmin(ctx);
  await ctx.db
    .update(beRuns)
    .set(patch)
    .where(and(eq(beRuns.id, id), eq(beRuns.householdId, ctx.householdId)));
}

/** Closes a run and writes its one audit row, in the same transaction. */
export async function finishBeRun(
  ctx: DataContext,
  id: string,
  input: { status: 'succeeded' | 'failed' | 'stopped_quota'; error?: string | null; now?: Date },
): Promise<void> {
  assertAdmin(ctx);
  await ctx.db.transaction(async (tx) => {
    const [run] = await tx
      .update(beRuns)
      .set({
        status: input.status,
        finishedAt: input.now ?? new Date(),
        error: input.error ? input.error.slice(0, 2000) : null,
      })
      .where(and(eq(beRuns.id, id), eq(beRuns.householdId, ctx.householdId)))
      .returning();
    if (!run) return;
    await recordAudit(tx, ctx, {
      entityType: 'be_run',
      entityId: run.id,
      action: 'create',
      changes: {
        kind: [null, run.kind],
        status: [null, run.status],
        adds: [null, run.adds],
        updates: [null, run.updates],
        removes: [null, run.removes],
        unknownRemoved: [null, run.unknownRemoved],
        pulls: [null, run.pulls],
        lookups: [null, run.lookups],
      },
    });
  });
}

export async function listBeRuns(ctx: DataContext, limit = 20): Promise<BeRunRow[]> {
  assertAdmin(ctx);
  return ctx.db
    .select()
    .from(beRuns)
    .where(eq(beRuns.householdId, ctx.householdId))
    .orderBy(desc(beRuns.startedAt))
    .limit(limit);
}

export async function getBeRun(ctx: DataContext, id: string): Promise<BeRunRow | null> {
  assertAdmin(ctx);
  const [row] = await ctx.db
    .select()
    .from(beRuns)
    .where(and(eq(beRuns.id, id), eq(beRuns.householdId, ctx.householdId)));
  return row ?? null;
}

/** At server start: a run still marked running was cut off by a restart, so it failed. */
export async function markInterruptedBeRuns(db: Db, now = new Date()): Promise<number> {
  const rows = await db
    .update(beRuns)
    .set({ status: 'failed', finishedAt: now, error: 'Interrupted: the server restarted.' })
    .where(eq(beRuns.status, 'running'))
    .returning({ id: beRuns.id });
  return rows.length;
}

// ---------------------------------------------------------------------------
// Single-set lookups (the fallback for sets the collection pull does not value)
// ---------------------------------------------------------------------------

export interface RefreshCandidateRow extends RefreshCandidate {
  /** The number to ask BrickEconomy for. */
  beSetNumber: string;
}

/**
 * Sets with at least one live copy in a LEGO brand and a number BrickEconomy can look up, with
 * what the last lookup said. A set whose copies the pull already values is marked so the rotation
 * skips it.
 */
export async function listRefreshCandidates(ctx: DataContext): Promise<RefreshCandidateRow[]> {
  assertAdmin(ctx);
  const [setRows, copyRows, syncRows, valueRows] = await Promise.all([
    ctx.db
      .select({ id: sets.id, name: sets.name, setNumber: sets.setNumber, rbSetNum: sets.rbSetNum })
      .from(sets)
      .innerJoin(brands, eq(brands.id, sets.brandId))
      .where(
        and(eq(sets.householdId, ctx.householdId), isNull(sets.deletedAt), eq(brands.isLego, true)),
      ),
    ctx.db
      .select({ id: copies.id, setId: copies.setId })
      .from(copies)
      .where(and(eq(copies.householdId, ctx.householdId), isNull(copies.deletedAt))),
    listSyncRows(ctx),
    ctx.db.select().from(setValues).where(eq(setValues.householdId, ctx.householdId)),
  ]);
  const copiesBySet = new Map<string, string[]>();
  for (const c of copyRows) copiesBySet.set(c.setId, [...(copiesBySet.get(c.setId) ?? []), c.id]);
  const syncByCopy = new Map(syncRows.flatMap((r) => (r.copyId ? [[r.copyId, r] as const] : [])));
  const valueBySet = new Map(valueRows.map((v) => [v.setId, v]));

  const out: RefreshCandidateRow[] = [];
  for (const s of setRows) {
    const ids = copiesBySet.get(s.id) ?? [];
    const beSetNumber = beSetNumberFor(s);
    if (ids.length === 0 || !beSetNumber) continue;
    const v = valueBySet.get(s.id);
    out.push({
      setId: s.id,
      name: s.name,
      beSetNumber,
      status: v?.status ?? null,
      fetchedAt: v?.fetchedAt ?? null,
      lastAttemptAt: v?.lastAttemptAt ?? null,
      valuedByPull: ids.every((id) => {
        const r = syncByCopy.get(id);
        return r !== undefined && r.beItemId !== null && r.beValueCents !== null;
      }),
    });
  }
  return out;
}

/** A lookup worked: keep the values it returned. */
export async function recordLookup(
  ctx: DataContext,
  input: { setId: string; beSetNumber: string; values: SetValues; now: Date },
): Promise<void> {
  assertAdmin(ctx);
  const v = input.values;
  const row = {
    householdId: ctx.householdId,
    setId: input.setId,
    beSetNumber: input.beSetNumber,
    status: 'ok' as const,
    fetchedAt: input.now,
    lastAttemptAt: input.now,
    lastError: null,
    valueNewCents: v.valueNewCents,
    valueUsedCents: v.valueUsedCents,
    valueUsedLowCents: v.valueUsedLowCents,
    valueUsedHighCents: v.valueUsedHighCents,
    retired: v.retired,
    retiredDate: v.retiredDate,
    retailPriceUsCents: v.retailPriceUsCents,
    updatedAt: input.now,
  };
  await ctx.db
    .insert(setValues)
    .values(row)
    .onConflictDoUpdate({ target: [setValues.householdId, setValues.setId], set: row });
}

/** A lookup failed. Whatever an earlier lookup returned stays, so the last good values still show. */
export async function recordLookupFailed(
  ctx: DataContext,
  input: {
    setId: string;
    beSetNumber: string;
    status: 'not_found' | 'error';
    error: string;
    now: Date;
  },
): Promise<void> {
  assertAdmin(ctx);
  const failure = {
    status: input.status,
    lastAttemptAt: input.now,
    lastError: input.error.slice(0, 500),
    updatedAt: input.now,
  };
  await ctx.db
    .insert(setValues)
    .values({
      householdId: ctx.householdId,
      setId: input.setId,
      beSetNumber: input.beSetNumber,
      ...failure,
    })
    .onConflictDoUpdate({
      target: [setValues.householdId, setValues.setId],
      set: { ...failure, beSetNumber: input.beSetNumber },
    });
}
