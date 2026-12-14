import { describe, expect, it } from 'vitest';

import type { BuildState } from '../data/completeness';
import { beCondition, isBeCondition } from './condition';

const c = (buildState: BuildState, openMissingPieces = 0) =>
  beCondition({ buildState, openMissingPieces });

describe('beCondition', () => {
  it('sends a sealed copy as new, whatever is recorded as missing', () => {
    expect(c('sealed')).toBe('new');
    expect(c('sealed', 3)).toBe('new');
  });

  it('sends an opened copy with nothing missing as used_as_new', () => {
    expect(c('opened')).toBe('used_as_new');
  });

  it('sends in-progress, built and disassembled copies with nothing missing as used_complete', () => {
    expect(c('in_progress')).toBe('used_complete');
    expect(c('built')).toBe('used_complete');
    expect(c('disassembled')).toBe('used_complete');
  });

  it('sends a mixed copy, or any opened one with open missing pieces, as used_incomplete', () => {
    expect(c('mixed')).toBe('used_incomplete');
    expect(c('opened', 1)).toBe('used_incomplete');
    expect(c('built', 2)).toBe('used_incomplete');
    expect(c('disassembled', 5)).toBe('used_incomplete');
  });

  it('costs no call to move between built, in progress and disassembled', () => {
    expect(new Set([c('in_progress'), c('built'), c('disassembled')]).size).toBe(1);
  });

  it('recognises BrickEconomy condition names', () => {
    expect(isBeCondition('used_as_new')).toBe(true);
    expect(isBeCondition('mint')).toBe(false);
    expect(isBeCondition(null)).toBe(false);
  });
});
