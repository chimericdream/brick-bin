import { eq, inArray } from 'drizzle-orm';

import type { BeCondition } from '../brickeconomy/condition';
import {
  needsOpeningPull,
  planSync,
  type PendingChange,
  type SyncPlan,
} from '../brickeconomy/plan';
import { copies, locations, sets, users } from '../db/schema';
import {
  getBeSettings,
  listBeRuns,
  listSyncRows,
  loadDesired,
  type BeRunRow,
  type BeSettings,
  type NotSent,
  type NotSentReason,
  type SyncRowRecord,
} from './be-sync';
import type { BuildState } from './completeness';
import type { DataContext } from './context';
import { isUuid } from './ids';
import { assertAdmin } from './visibility';

/**
 * What Settings > BrickEconomy and the sync line on each copy card show: the pending changes the
 * next sync would send, the copies that cannot be sent, the ones that need a look, and the copies
 * Brick Bin did not add. Everything is derived from the same `planSync` the run uses, so the page
 * can never disagree with what pressing Sync does (docs/BRICKECONOMY_PLAN.md section 7). Admins only.
 */

const BUILD_STATE_WORD: Record<BuildState, string> = {
  sealed: 'Sealed',
  opened: 'Opened',
  in_progress: 'In progress',
  built: 'Built',
  disassembled: 'Disassembled',
  mixed: 'Mixed',
};

interface Loaded {
  plan: SyncPlan;
  notSent: NotSent[];
  rows: SyncRowRecord[];
  settings: BeSettings;
  openingPull: boolean;
}

/** The plan for the next sync, from the current state of every copy. */
async function loadPlan(ctx: DataContext, now: Date): Promise<Loaded> {
  const [{ desired, notSent }, rows, settings] = await Promise.all([
    loadDesired(ctx),
    listSyncRows(ctx),
    getBeSettings(ctx),
  ]);
  const plan = planSync({
    desired,
    rows,
    unknown: settings.lastPullUnknown,
    unknownMode: settings.unknownCopies,
    pullConfirmsOurs: settings.lastPullConfirmsOurs,
    now,
  });
  return {
    plan,
    notSent,
    rows,
    settings,
    openingPull: needsOpeningPull(rows, settings.lastPullAt, now),
  };
}

// ---------------------------------------------------------------------------
// One copy's sync line, for the set page
// ---------------------------------------------------------------------------

export type CopySyncState =
  | { kind: 'in_sync'; condition: BeCondition; sentAt: string | null }
  | { kind: 'pending_add' }
  | { kind: 'pending_update'; from: BeCondition; to: BeCondition; renumbered: boolean }
  | { kind: 'not_sent'; reason: NotSentReason | 'not_found'; retryAt: string | null }
  | { kind: 'attention'; reason: 'uncertain' | 'error'; text: string };

/** What each of the given copies looks like to the sync, so the set page can badge them. */
export async function getCopySyncStates(
  ctx: DataContext,
  setId: string,
  now = new Date(),
): Promise<Map<string, CopySyncState>> {
  assertAdmin(ctx);
  const out = new Map<string, CopySyncState>();
  if (!isUuid(setId)) return out;
  const [{ plan, notSent, rows }, setCopies] = await Promise.all([
    loadPlan(ctx, now),
    ctx.db.select({ id: copies.id }).from(copies).where(eq(copies.setId, setId)),
  ]);
  const mine = new Set(setCopies.map((c) => c.id));
  const rowByCopy = new Map(rows.flatMap((r) => (r.copyId ? [[r.copyId, r] as const] : [])));

  for (const n of notSent) if (mine.has(n.copyId)) out.set(n.copyId, notSentState(n.reason, null));
  for (const b of plan.blocked) {
    if (!mine.has(b.copyId)) continue;
    const row = rowByCopy.get(b.copyId);
    out.set(
      b.copyId,
      b.reason === 'not_found'
        ? notSentState('not_found', b.retryAt)
        : {
            kind: 'attention',
            reason: b.reason,
            text:
              row?.lastError ??
              (b.reason === 'uncertain'
                ? 'The last write may or may not have gone through.'
                : 'The last attempt failed.'),
          },
    );
  }
  const renumbered = new Set<string>();
  for (const c of plan.changes) {
    if (c.kind === 'remove' && c.reason === 'renumber' && c.copyId) renumbered.add(c.copyId);
  }
  for (const c of plan.changes) {
    if (c.kind === 'add') {
      for (const id of c.copyIds) if (mine.has(id)) out.set(id, { kind: 'pending_add' });
    } else if (c.kind === 'update' && mine.has(c.copyId)) {
      out.set(c.copyId, {
        kind: 'pending_update',
        from: c.from,
        to: c.to,
        renumbered: false,
      });
    }
  }
  // A renumber is a remove then an add: say it is a change to what BrickEconomy holds.
  for (const id of renumbered) {
    const row = rowByCopy.get(id);
    const add = plan.changes.find((c) => c.kind === 'add' && c.copyIds.includes(id));
    if (mine.has(id) && row && add && add.kind === 'add')
      out.set(id, {
        kind: 'pending_update',
        from: row.sentCondition,
        to: add.condition,
        renumbered: true,
      });
  }
  for (const id of mine) {
    if (out.has(id)) continue;
    const row = rowByCopy.get(id);
    if (row && row.beItemId !== null)
      out.set(id, {
        kind: 'in_sync',
        condition: row.sentCondition,
        sentAt: row.sentAt ? row.sentAt.toISOString() : null,
      });
  }
  return out;
}

function notSentState(
  reason: NotSentReason | 'not_found',
  retryAt: Date | null,
): Extract<CopySyncState, { kind: 'not_sent' }> {
  return { kind: 'not_sent', reason, retryAt: retryAt ? retryAt.toISOString() : null };
}

// ---------------------------------------------------------------------------
// The settings page
// ---------------------------------------------------------------------------

export interface PendingRow {
  id: string;
  kind: 'add' | 'update' | 'remove';
  setId: string | null;
  setLabel: string;
  copyLabel: string;
  copies: number;
  /** The condition after the change: sent by an add, changed to by an update. */
  condition: BeCondition | null;
  /** An update's condition before the change. */
  from: BeCondition | null;
  why: string;
  /** When the reason happened (a trashed copy), for the page to show in the viewer's time. */
  whyAt: string | null;
  /** Position in the order the run sends changes; only the first few fit today's calls. */
  callIndex: number;
}

export interface NotSentGroup {
  setId: string;
  setLabel: string;
  copies: number;
  reason: NotSentReason | 'not_found';
  /** For `not_found`: when BrickEconomy is asked again. */
  retryAt: string | null;
}

export interface AttentionItem {
  id: string;
  kind: 'uncertain' | 'error' | 'missing' | 'change_failed';
  setId: string | null;
  setLabel: string;
  copies: number;
  text: string;
  at: string | null;
}

export interface UnknownRow {
  setNumber: string;
  condition: string | null;
  itemId: number | null;
  valueCents: number | null;
  action: 'left' | 'removed' | 'held';
}

export interface BeOverview {
  summary: {
    toAdd: number;
    toUpdate: number;
    toRemove: number;
    inSync: number;
    notSent: number;
    needsAttention: number;
  };
  pending: PendingRow[];
  /** Every change in send order, including removals of copies Brick Bin did not add. */
  changes: { kind: PendingChange['kind']; copies: number }[];
  openingPull: boolean;
  notSent: NotSentGroup[];
  attention: AttentionItem[];
  unknownMode: BeSettings['unknownCopies'];
  unknown: UnknownRow[];
  /** When BrickEconomy's collection was last read, or null if it never was. */
  lastPullAt: string | null;
  lastSyncAt: string | null;
  runs: RunView[];
  /** The run in progress, if any. */
  running: RunView | null;
}

export interface RunView {
  id: string;
  kind: 'sync' | 'refresh';
  status: BeRunRow['status'];
  startedAt: string;
  finishedAt: string | null;
  adds: number;
  updates: number;
  removes: number;
  unknownRemoved: number;
  pulls: number;
  lookups: number;
  notFound: number;
  errors: number;
  removedUnknown: BeRunRow['removedUnknown'];
  quotaBefore: number | null;
  quotaAfter: number | null;
  error: string | null;
  planned: number | null;
  processed: number;
  step: string | null;
}

export const runView = (r: BeRunRow): RunView => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  startedAt: r.startedAt.toISOString(),
  finishedAt: r.finishedAt?.toISOString() ?? null,
  adds: r.adds,
  updates: r.updates,
  removes: r.removes,
  unknownRemoved: r.unknownRemoved,
  pulls: r.pulls,
  lookups: r.lookups,
  notFound: r.notFound,
  errors: r.errors,
  removedUnknown: r.removedUnknown,
  quotaBefore: r.quotaBefore,
  quotaAfter: r.quotaAfter,
  error: r.error,
  planned: r.planned,
  processed: r.processed,
  step: r.step,
});

interface CopyInfo {
  setId: string;
  setLabel: string;
  who: string;
  buildState: BuildState;
  deletedAt: Date | null;
}

const labelOf = (s: { setNumber: string | null; name: string }) =>
  s.setNumber ? `${s.setNumber} ${s.name}` : s.name;

/** Who owns each copy and where it is kept, for the "Copy" column. Includes trashed copies. */
async function loadCopyInfo(ctx: DataContext, ids: string[]): Promise<Map<string, CopyInfo>> {
  const out = new Map<string, CopyInfo>();
  if (ids.length === 0) return out;
  const [rows, locs] = await Promise.all([
    ctx.db
      .select({
        id: copies.id,
        buildState: copies.buildState,
        deletedAt: copies.deletedAt,
        locationId: copies.locationId,
        owner: users.name,
        setId: sets.id,
        setName: sets.name,
        setNumber: sets.setNumber,
      })
      .from(copies)
      .innerJoin(sets, eq(sets.id, copies.setId))
      .leftJoin(users, eq(users.id, copies.ownerUserId))
      .where(inArray(copies.id, ids)),
    ctx.db
      .select({ id: locations.id, name: locations.name, parentId: locations.parentId })
      .from(locations)
      .where(eq(locations.householdId, ctx.householdId)),
  ]);
  const byId = new Map(locs.map((l) => [l.id, l]));
  const pathOf = (id: string | null) => {
    const parts: string[] = [];
    const seen = new Set<string>();
    for (let cur = id ? byId.get(id) : undefined; cur && !seen.has(cur.id);) {
      seen.add(cur.id);
      parts.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return parts.length ? parts.join(' › ') : null;
  };
  for (const r of rows) {
    const where = pathOf(r.locationId);
    out.set(r.id, {
      setId: r.setId,
      setLabel: labelOf({ setNumber: r.setNumber, name: r.setName }),
      who: `${r.owner ? `${r.owner}’s` : 'Ours'}${where ? `, ${where}` : ''}`,
      buildState: r.buildState,
      deletedAt: r.deletedAt,
    });
  }
  return out;
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

export async function getBeOverview(ctx: DataContext, now = new Date()): Promise<BeOverview> {
  assertAdmin(ctx);
  const [{ plan, notSent, rows, settings, openingPull }, runRows] = await Promise.all([
    loadPlan(ctx, now),
    listBeRuns(ctx, 20),
  ]);
  const rowByCopy = new Map(rows.flatMap((r) => (r.copyId ? [[r.copyId, r] as const] : [])));

  const wanted = new Set<string>();
  for (const c of plan.changes) {
    if (c.kind === 'add') c.copyIds.forEach((id) => wanted.add(id));
    else if ((c.kind === 'update' || c.kind === 'remove') && c.copyId) wanted.add(c.copyId);
  }
  plan.blocked.forEach((b) => wanted.add(b.copyId));
  for (const r of rows) if (r.copyId && r.lastError) wanted.add(r.copyId);
  const info = await loadCopyInfo(ctx, [...wanted]);

  // --- Waiting to be sent
  const pending: PendingRow[] = [];
  const changes: BeOverview['changes'] = [];
  plan.changes.forEach((c, callIndex) => {
    changes.push({
      kind: c.kind,
      copies: c.kind === 'add' ? c.copyIds.length : c.kind === 'remove_unknown' ? c.quantity : 1,
    });
    if (c.kind === 'add') {
      const first = info.get(c.copyIds[0]!);
      const whys = uniq(
        c.copyIds.map((id) => {
          const row = rowByCopy.get(id);
          if (!row) return 'Never sent';
          if (row.lastError === 'Missing at BrickEconomy.') return 'Missing at BrickEconomy';
          if (row.sentSetNumber !== c.setNumber) return 'Set number changed';
          return 'Tried again';
        }),
      );
      pending.push({
        id: `add-${callIndex}`,
        kind: 'add',
        setId: first?.setId ?? null,
        setLabel: first?.setLabel ?? c.setNumber,
        copyLabel: c.copyIds.length === 1 ? (first?.who ?? 'A copy') : `${c.copyIds.length} copies`,
        copies: c.copyIds.length,
        condition: c.condition,
        from: null,
        why:
          c.copyIds.length > 1 && whys.length === 1
            ? `${whys[0]}, grouped in one call`
            : whys.join(', '),
        whyAt: null,
        callIndex,
      });
    } else if (c.kind === 'update') {
      const i = info.get(c.copyId);
      pending.push({
        id: `update-${callIndex}`,
        kind: 'update',
        setId: i?.setId ?? null,
        setLabel: i?.setLabel ?? c.setNumber,
        copyLabel: i?.who ?? 'A copy',
        copies: 1,
        condition: c.to,
        from: c.from,
        why: i ? `Now ${BUILD_STATE_WORD[i.buildState]}` : 'Its condition changed',
        whyAt: null,
        callIndex,
      });
    } else if (c.kind === 'remove') {
      const i = c.copyId ? info.get(c.copyId) : undefined;
      let why: string;
      let whyAt: string | null = null;
      if (c.reason === 'renumber') why = 'Set number changed';
      else if (!c.copyId || !i) why = 'Copy deleted';
      else if (i.deletedAt) {
        why = 'Copy moved to trash';
        whyAt = i.deletedAt.toISOString();
      } else why = 'No longer sent: brand or set number changed';
      pending.push({
        id: `remove-${callIndex}`,
        kind: 'remove',
        setId: i?.setId ?? null,
        setLabel: i?.setLabel ?? c.setNumber,
        copyLabel: i?.who ?? 'A copy that is no longer in Brick Bin',
        copies: 1,
        condition: null,
        from: null,
        why,
        whyAt,
        callIndex,
      });
    }
  });

  // --- Not sent
  const groups = new Map<string, NotSentGroup>();
  const bump = (g: Omit<NotSentGroup, 'copies'>) => {
    const key = `${g.setId}|${g.reason}`;
    const cur = groups.get(key);
    if (cur) cur.copies++;
    else groups.set(key, { ...g, copies: 1 });
  };
  for (const n of notSent)
    bump({
      setId: n.setId,
      setLabel: labelOf({ setNumber: n.setNumber, name: n.setName }),
      reason: n.reason,
      retryAt: null,
    });
  for (const b of plan.blocked) {
    if (b.reason !== 'not_found') continue;
    const i = info.get(b.copyId);
    if (!i) continue;
    bump({
      setId: i.setId,
      setLabel: i.setLabel,
      reason: 'not_found',
      retryAt: b.retryAt ? b.retryAt.toISOString() : null,
    });
  }
  const notSentGroups = [...groups.values()].toSorted(
    (a, b) => a.setLabel.localeCompare(b.setLabel) || a.reason.localeCompare(b.reason),
  );

  // --- Needs attention
  const attention = new Map<string, AttentionItem>();
  const note = (item: Omit<AttentionItem, 'id' | 'copies'>) => {
    const key = `${item.kind}|${item.setId}|${item.text}`;
    const cur = attention.get(key);
    if (cur) cur.copies++;
    else attention.set(key, { ...item, id: key, copies: 1 });
  };
  for (const b of plan.blocked) {
    if (b.reason === 'not_found') continue;
    const row = rowByCopy.get(b.copyId);
    const i = info.get(b.copyId);
    note({
      kind: b.reason,
      setId: i?.setId ?? null,
      setLabel: i?.setLabel ?? row?.sentSetNumber ?? 'A set',
      text:
        b.reason === 'uncertain'
          ? 'BrickEconomy did not answer, so Brick Bin cannot tell if the copy was added. It will not be sent again blindly: the next sync reads your BrickEconomy collection first and sorts it out.'
          : (row?.lastError ?? 'The last attempt failed.'),
      at: row?.lastAttemptAt?.toISOString() ?? null,
    });
  }
  for (const r of rows) {
    if (!r.copyId || !r.lastError) continue;
    const i = info.get(r.copyId);
    if (r.beItemId === null && r.lastError === 'Missing at BrickEconomy.')
      note({
        kind: 'missing',
        setId: i?.setId ?? null,
        setLabel: i?.setLabel ?? r.sentSetNumber,
        text: 'This copy is no longer in your BrickEconomy collection. The next sync adds it again.',
        at: r.lastAttemptAt?.toISOString() ?? null,
      });
    else if (r.beItemId !== null)
      note({
        kind: 'change_failed',
        setId: i?.setId ?? null,
        setLabel: i?.setLabel ?? r.sentSetNumber,
        text: r.lastError,
        at: r.lastAttemptAt?.toISOString() ?? null,
      });
  }
  const attentionItems = [...attention.values()];

  const count = (k: PendingChange['kind']) => plan.changes.filter((c) => c.kind === k).length;
  const toAdd = plan.changes.reduce((n, c) => n + (c.kind === 'add' ? c.copyIds.length : 0), 0);

  const lastSync = runRows.find(
    (r) =>
      r.kind === 'sync' &&
      r.finishedAt &&
      (r.status === 'succeeded' || r.status === 'stopped_quota'),
  );
  const running = runRows.find((r) => r.status === 'running');

  return {
    summary: {
      toAdd,
      toUpdate: count('update'),
      toRemove: count('remove'),
      inSync: plan.inSync,
      notSent: notSentGroups.reduce((n, g) => n + g.copies, 0),
      needsAttention: attentionItems.reduce((n, a) => n + a.copies, 0),
    },
    pending,
    changes,
    openingPull,
    notSent: notSentGroups,
    attention: attentionItems,
    unknownMode: settings.unknownCopies,
    unknown: plan.unknown.map((u) => ({
      setNumber: u.copy.setNumber,
      condition: u.copy.condition,
      itemId: u.copy.itemId,
      valueCents: u.copy.valueCents,
      action: u.action,
    })),
    lastPullAt: settings.lastPullAt?.toISOString() ?? null,
    lastSyncAt: lastSync?.finishedAt?.toISOString() ?? null,
    runs: runRows.map(runView),
    running: running ? runView(running) : null,
  };
}
