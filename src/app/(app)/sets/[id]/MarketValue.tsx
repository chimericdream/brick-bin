'use client';

import { useEffect, useState } from 'react';
import { Button } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useRouter } from 'next/navigation';

import { Note } from '@/components/Note';

import classes from './Detail.module.css';

export interface MarketView {
  /** Formatted dollars, or null. */
  newText: string | null;
  usedText: string | null;
  /** "3 days ago", or null when no lookup has ever worked. */
  asOf: string | null;
  /** Why the last lookup failed, when it did. */
  problem: string | null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * What BrickEconomy says the set is worth, with the credit its terms ask for. An admin can look the
 * set up again: one call, made only when they press the button.
 */
export function MarketValue({
  setId,
  market,
  canRefresh,
}: {
  setId: string;
  market: MarketView | null;
  /** Admin, with a key set, on a set BrickEconomy can look up. */
  canRefresh: boolean;
}) {
  const router = useRouter();
  const [left, setLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // How many of today's calls are left, for the line under the numbers. A courtesy only.
  const readLeft = () =>
    fetch('/api/brickeconomy/usage', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => d.usage && setLeft(d.usage.remaining))
      .catch(() => undefined);

  useEffect(() => {
    if (!canRefresh) return;
    let live = true;
    fetch('/api/brickeconomy/usage', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (live && d.usage) setLeft(d.usage.remaining);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canRefresh]);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/brickeconomy/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && data.code !== 'running') {
        setError(data.error ?? 'Something went wrong.');
        return;
      }
      // The lookup runs in the background: wait for it to end, then show the new numbers.
      for (let i = 0; i < 60; i++) {
        await wait(1500);
        const status = await fetch('/api/brickeconomy/status', { cache: 'no-store' });
        const body = (await status.json()) as { running: boolean };
        if (!body.running) break;
      }
      router.refresh();
      await readLeft();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={classes.section} aria-labelledby="market-heading">
      <div className={classes.sectionHead}>
        <h2 id="market-heading">Market value</h2>
        {canRefresh && (
          <Button
            variant="default"
            size="compact-md"
            leftSection={<IconRefresh size={16} stroke={1.75} />}
            loading={busy}
            onClick={refresh}
          >
            Refresh now
          </Button>
        )}
      </div>
      <div className={classes.market}>
        {market?.asOf ? (
          <dl className={classes.marketFacts}>
            <div>
              <dt>New in box</dt>
              <dd>{market.newText ?? '—'}</dd>
            </div>
            <div>
              <dt>Used</dt>
              <dd>{market.usedText ?? '—'}</dd>
            </div>
            <div>
              <dt>As of</dt>
              <dd>{market.asOf}</dd>
            </div>
          </dl>
        ) : (
          <p className={classes.small}>
            No market value yet.{canRefresh && ' Press Refresh now to look this set up.'}
          </p>
        )}
        {market?.problem && <Note variant="mind">{market.problem}</Note>}
        {error && <Note variant="error">{error}</Note>}
        <p className={classes.small}>
          Values from <a href="https://www.brickeconomy.com/">BrickEconomy</a>. Estimates, not
          financial advice.
          {canRefresh &&
            left !== null &&
            ` A refresh uses 1 of today’s ${left} API ${left === 1 ? 'call' : 'calls'}.`}
        </p>
      </div>
    </section>
  );
}
