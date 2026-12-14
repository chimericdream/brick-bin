'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { estimateSync, type SyncEstimate } from '@/server/brickeconomy/budget';

export interface BeUsage {
  quota: number;
  usedToday: number;
  remaining: number;
  resetsAt: string;
  writesEnabled: boolean;
}

export type UsageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; usage: BeUsage };

export interface PlannedChange {
  kind: 'add' | 'update' | 'remove' | 'remove_unknown';
  copies: number;
}

interface Value {
  usage: UsageState;
  /** What pressing Sync now would do with the calls left. Nothing is sent while the usage is unknown. */
  estimate: SyncEstimate;
  changes: PlannedChange[];
  openingPull: boolean;
  reload: () => Promise<void>;
}

const Ctx = createContext<Value | null>(null);

/**
 * Reads how many of today's calls are left, once the page is open (the call is free and BrickEconomy
 * does not count it), and works out what a sync would do with them. The connection panel, the sync
 * panel and the pending list all read the same answer.
 */
export function BeProvider({
  changes,
  openingPull,
  children,
}: {
  changes: PlannedChange[];
  openingPull: boolean;
  children: React.ReactNode;
}) {
  const [usage, setUsage] = useState<UsageState>({ status: 'loading' });
  // Bumped to read the usage again, for example when a run has finished.
  const [round, setRound] = useState(0);
  const reload = useCallback(async () => setRound((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    const failed = {
      status: 'error',
      message: 'Brick Bin could not read your BrickEconomy usage.',
    } as const;
    (async () => {
      try {
        const res = await fetch(`/api/brickeconomy/usage?round=${round}`, { cache: 'no-store' });
        const data = await res.json();
        if (live)
          setUsage(
            data.usage
              ? { status: 'ok', usage: data.usage }
              : { ...failed, message: data.error ?? failed.message },
          );
      } catch {
        if (live) setUsage(failed);
      }
    })();
    return () => {
      live = false;
    };
  }, [round]);

  const estimate = useMemo(
    () =>
      estimateSync({
        remaining:
          usage.status === 'ok' && usage.usage.writesEnabled ? usage.usage.remaining : null,
        changes,
        openingPull,
      }),
    [usage, changes, openingPull],
  );

  const value = useMemo(
    () => ({ usage, estimate, changes, openingPull, reload }),
    [usage, estimate, changes, openingPull, reload],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBe(): Value {
  const v = useContext(Ctx);
  if (!v) throw new Error('useBe must be used inside BeProvider');
  return v;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
