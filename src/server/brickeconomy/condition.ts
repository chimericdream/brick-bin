import type { BuildState } from '../data/completeness';

/** The four conditions BrickEconomy accepts for a set in a collection. */
export const BE_CONDITIONS = ['new', 'used_as_new', 'used_complete', 'used_incomplete'] as const;
export type BeCondition = (typeof BE_CONDITIONS)[number];

export const isBeCondition = (v: unknown): v is BeCondition =>
  typeof v === 'string' && (BE_CONDITIONS as readonly string[]).includes(v);

/**
 * What a copy is called at BrickEconomy (approved 2026-12-12):
 *
 * | Brick Bin copy                                           | Sent as           |
 * | -------------------------------------------------------- | ----------------- |
 * | sealed                                                   | `new`             |
 * | opened (not built), no open missing pieces               | `used_as_new`     |
 * | in progress, built or disassembled, no missing pieces    | `used_complete`   |
 * | mixed, or any non-sealed copy with open missing pieces   | `used_incomplete` |
 *
 * Moving between in progress, built and disassembled changes nothing, so it costs no call. A sealed
 * copy never counts as incomplete: its missing pieces, if any were recorded, are not open yet.
 */
export function beCondition(copy: {
  buildState: BuildState;
  openMissingPieces: number;
}): BeCondition {
  if (copy.buildState === 'sealed') return 'new';
  if (copy.buildState === 'mixed' || copy.openMissingPieces > 0) return 'used_incomplete';
  if (copy.buildState === 'opened') return 'used_as_new';
  return 'used_complete';
}
