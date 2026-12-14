import { describe, expect, it } from 'vitest';

import { planRefresh, type RefreshCandidate } from './rotation';

const NOW = new Date('2026-12-12T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const set = (name: string, over: Partial<RefreshCandidate> = {}): RefreshCandidate => ({
  setId: `id-${name}`,
  name,
  status: null,
  fetchedAt: null,
  lastAttemptAt: null,
  valuedByPull: false,
  ...over,
});
const names = (r: ReturnType<typeof planRefresh>) => r.toFetch.map((c) => c.name);
const run = (
  candidates: RefreshCandidate[],
  over: Partial<Parameters<typeof planRefresh>[0]> = {},
) => planRefresh({ candidates, remaining: 100, now: NOW, ...over });

describe('planRefresh', () => {
  it('takes never-fetched sets first, then the oldest fetch, then by name', () => {
    const r = run([
      set('Newer', { fetchedAt: daysAgo(3), status: 'ok' }),
      set('Older', { fetchedAt: daysAgo(9), status: 'ok' }),
      set('Zeta'),
      set('Alpha'),
    ]);
    expect(names(r)).toEqual(['Alpha', 'Zeta', 'Older', 'Newer']);
  });

  it('keeps a reserve back from the day', () => {
    const many = Array.from({ length: 200 }, (_, i) => set(`S${String(i).padStart(3, '0')}`));
    expect(run(many, { remaining: 100 }).toFetch).toHaveLength(90);
    expect(run(many, { remaining: 12 }).toFetch).toHaveLength(2);
    expect(run(many, { remaining: 10 }).toFetch).toHaveLength(0);
    expect(run(many, { remaining: 3 }).budget).toBe(0);
  });

  it('honours a smaller requested count', () => {
    const many = Array.from({ length: 50 }, (_, i) => set(`S${String(i).padStart(2, '0')}`));
    const r = run(many, { requested: 20 });
    expect(r.toFetch).toHaveLength(20);
    expect(r.skipped.filter((s) => s.reason === 'over_budget')).toHaveLength(30);
  });

  it('leaves a set alone for 24 hours after a fetch, since BrickEconomy caches it that long', () => {
    const r = run([
      set('Fresh', { fetchedAt: hoursAgo(23), status: 'ok' }),
      set('Due', { fetchedAt: hoursAgo(25), status: 'ok' }),
    ]);
    expect(names(r)).toEqual(['Due']);
    expect(r.skipped).toEqual([{ setId: 'id-Fresh', reason: 'fresh' }]);
  });

  it('uses a longer minimum age for "refresh stale"', () => {
    const r = run([set('Week', { fetchedAt: daysAgo(5), status: 'ok' })], {
      minAgeMs: 7 * 86_400_000,
    });
    expect(r.toFetch).toEqual([]);
  });

  it('does not ask again about a set BrickEconomy did not know until 30 days have passed', () => {
    const r = run([
      set('Unknown', { status: 'not_found', lastAttemptAt: daysAgo(10) }),
      set('Retry', { status: 'not_found', lastAttemptAt: daysAgo(31) }),
    ]);
    expect(names(r)).toEqual(['Retry']);
    expect(r.skipped).toEqual([{ setId: 'id-Unknown', reason: 'not_found' }]);
  });

  it('backs off for an hour after an error', () => {
    const r = run([
      set('Wait', { status: 'error', lastAttemptAt: hoursAgo(0.5) }),
      set('Go', { status: 'error', lastAttemptAt: hoursAgo(2) }),
    ]);
    expect(names(r)).toEqual(['Go']);
  });

  it('skips sets the collection pull already values', () => {
    const r = run([set('Pulled', { valuedByPull: true }), set('Other')]);
    expect(names(r)).toEqual(['Other']);
    expect(r.skipped).toEqual([{ setId: 'id-Pulled', reason: 'pulled' }]);
  });

  it('does not skip a pulled set when it was picked by name, but still honors the other rules', () => {
    const r = run([set('Pulled', { valuedByPull: true })], { chosen: true });
    expect(names(r)).toEqual(['Pulled']);
    const fresh = run(
      [set('Pulled', { valuedByPull: true, fetchedAt: daysAgo(0), status: 'ok' })],
      {
        chosen: true,
      },
    );
    expect(fresh.skipped).toEqual([{ setId: 'id-Pulled', reason: 'fresh' }]);
  });

  it('covers a 300-set collection in four daily runs, and a skipped day only delays the cycle', () => {
    let all = Array.from({ length: 300 }, (_, i) => set(`S${String(i).padStart(3, '0')}`));
    let day = 0;
    const fetchedOn: Record<string, number> = {};
    while (all.some((s) => s.fetchedAt === null) && day < 10) {
      const now = new Date(NOW.getTime() + day * 86_400_000);
      const r = planRefresh({ candidates: all, remaining: 100, now });
      for (const c of r.toFetch) fetchedOn[c.setId] = day;
      all = all.map((s) =>
        r.toFetch.includes(s) ? { ...s, status: 'ok' as const, fetchedAt: now } : s,
      );
      day++;
    }
    expect(Object.keys(fetchedOn)).toHaveLength(300);
    expect(day).toBe(4); // 90 + 90 + 90 + 30
  });
});
