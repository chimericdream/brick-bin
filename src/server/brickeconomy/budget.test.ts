import { describe, expect, it } from 'vitest';

import { estimateSync } from './budget';
import { RESERVE_CALLS } from './constants';

const adds = (n: number) => Array.from({ length: n }, () => ({ kind: 'add' as const }));

describe('estimateSync', () => {
  it('sends everything when the calls cover it, with a closing pull for adds', () => {
    expect(estimateSync({ remaining: 90, changes: adds(5), openingPull: false })).toEqual({
      today: 5,
      later: 0,
      pushes: 5,
      pulls: 1,
      calls: 6,
    });
  });

  it('counts an opening pull against the calls left', () => {
    expect(estimateSync({ remaining: 90, changes: adds(5), openingPull: true })).toMatchObject({
      pulls: 2,
      calls: 7,
    });
  });

  it('keeps the reserve and a call for the closing pull, and leaves the rest for tomorrow', () => {
    const e = estimateSync({ remaining: 52, changes: adds(60), openingPull: false });
    expect(e.today).toBe(52 - RESERVE_CALLS - 1);
    expect(e.later).toBe(60 - e.today);
    expect(e.calls).toBe(e.today + 1);
    expect(e.calls).toBeLessThanOrEqual(52 - RESERVE_CALLS);
  });

  it('adds no closing pull when only removals go', () => {
    expect(
      estimateSync({
        remaining: 90,
        changes: [{ kind: 'remove' }, { kind: 'remove_unknown' }],
        openingPull: false,
      }),
    ).toMatchObject({ today: 2, pulls: 0, calls: 2 });
  });

  it('does nothing with no calls to spare', () => {
    expect(
      estimateSync({ remaining: RESERVE_CALLS, changes: adds(3), openingPull: false }),
    ).toEqual({ today: 0, later: 3, pushes: 0, pulls: 0, calls: 0 });
  });

  it('is a plain read when nothing is waiting', () => {
    expect(estimateSync({ remaining: 90, changes: [], openingPull: true })).toEqual({
      today: 0,
      later: 0,
      pushes: 0,
      pulls: 1,
      calls: 1,
    });
  });

  it('says nothing can be sent when the usage is not known', () => {
    expect(estimateSync({ remaining: null, changes: adds(2), openingPull: true })).toEqual({
      today: 0,
      later: 2,
      pushes: 0,
      pulls: 0,
      calls: 0,
    });
  });
});
