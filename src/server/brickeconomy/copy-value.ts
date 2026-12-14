import { beCondition, isBeCondition, type BeCondition } from './condition';

/**
 * Whether BrickEconomy's number for a copy can be shown (docs/BRICKECONOMY_PLAN.md section 6, row 2).
 * It can when the copy is synced, was last sent in the condition it has now, and the pull gave it a
 * value. After a change of condition the old number belongs to the old condition, so it is not used
 * until the next sync has sent the change and read a new one back.
 *
 * The library sort does the same test in SQL (`beCopyValueSql` in `src/server/data/library.ts`); a
 * test keeps the two in step.
 */
export interface SyncValueRow {
  beItemId: number | null;
  status: string;
  sentCondition: string;
  beValueCents: number | null;
}

export function currentBeValue(
  row: SyncValueRow | null | undefined,
  now: { buildState: Parameters<typeof beCondition>[0]['buildState']; openMissingPieces: number },
): number | null {
  if (!row || row.beItemId === null || row.status !== 'synced' || row.beValueCents === null)
    return null;
  if (!isBeCondition(row.sentCondition)) return null;
  const wanted: BeCondition = beCondition(now);
  return row.sentCondition === wanted ? row.beValueCents : null;
}
