'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Modal } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useRouter } from 'next/navigation';

import { DialogFoot } from '@/components/DialogFoot';
import { Note } from '@/components/Note';
import ui from '@/components/ui/ui.module.css';
import type { RunView } from '@/server/data/be-overview';

import { plural, useBe } from './BeProvider';
import classes from './BrickEconomy.module.css';

/** The stalest sets a Refresh looks up. Each lookup is one call, and 10 calls stay in reserve. */
const REFRESH_COUNT = 20;

interface Problem {
  error: string;
}

export function SyncPanel({
  initialRun,
  lastRun,
  deleteUnknown,
}: {
  /** A run already going when the page loaded. */
  initialRun: RunView | null;
  /** The newest run that finished, so a failure stays on the page until another run replaces it. */
  lastRun: RunView | null;
  /** The "Delete them" setting is on, so a sync also removes copies Brick Bin did not add. */
  deleteUnknown: boolean;
}) {
  const router = useRouter();
  const { usage, estimate, changes, reload } = useBe();
  const [run, setRun] = useState<RunView | null>(initialRun);
  const [finished, setFinished] = useState<RunView | null>(lastRun);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const wasRunning = useRef(initialRun !== null);

  const active = run?.status === 'running' ? run : null;
  const running = active !== null;

  const poll = useCallback(async () => {
    const res = await fetch('/api/brickeconomy/status', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { runs: RunView[] };
    const current = data.runs.find((r) => r.status === 'running') ?? null;
    setRun(current);
    if (current) {
      wasRunning.current = true;
    } else if (wasRunning.current) {
      wasRunning.current = false;
      setFinished(data.runs[0] ?? null);
      reload();
      router.refresh();
    }
  }, [reload, router]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(poll, 1500);
    return () => clearInterval(id);
  }, [running, poll]);

  async function start(url: string, body?: object) {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && data.code !== 'running') {
        setProblem({ error: data.error ?? 'Something went wrong.' });
        return;
      }
      wasRunning.current = true;
      setConfirming(false);
      await poll();
    } finally {
      setBusy(false);
    }
  }

  const ok = usage.status === 'ok' ? usage.usage : null;
  const writesOff = ok !== null && !ok.writesEnabled;

  // What the confirm step lists: only the changes today's calls reach.
  const today = changes.slice(0, estimate.today);
  const sum = (kind: string) => today.reduce((n, c) => n + (c.kind === kind ? c.copies : 0), 0);
  const adds = sum('add');
  const updates = sum('update');
  const removes = sum('remove');
  const unknownRemoves = sum('remove_unknown');
  const dangerous = deleteUnknown && unknownRemoves > 0;
  // What the admin agrees to by pressing the button. The server removes none of them if its own
  // reading of the collection finds more than this.
  const unknownTotal = changes.reduce(
    (n, c) => n + (c.kind === 'remove_unknown' ? c.copies : 0),
    0,
  );
  const canSync = ok !== null && !writesOff && estimate.calls > 0;
  const total = changes.length;

  const sentence = (() => {
    if (usage.status === 'loading') return 'Checking how many calls are left today.';
    if (usage.status === 'error') return null;
    if (writesOff) return null;
    if (total === 0 && estimate.calls === 0)
      return `Nothing is waiting to be sent. ${plural(ok!.remaining, 'call is', 'calls are')} left today.`;
    if (total === 0)
      return `Nothing is waiting to be sent. Syncing reads your values from BrickEconomy again, which uses ${plural(estimate.calls, 'call', 'calls')}.`;
    if (estimate.today === 0)
      return `${plural(total, 'change is', 'changes are')} waiting, but there are not enough calls left today to send them: ${plural(ok!.remaining, 'call is', 'calls are')} left and 10 are kept in reserve. They come back at 00:00 UTC.`;
    return null;
  })();

  return (
    <section
      className={`${ui.panel} ${ui.pad}`}
      aria-labelledby="sync-heading"
      aria-busy={running || undefined}
    >
      {active ? (
        <>
          <h2 id="sync-heading" className={classes.runTitle}>
            {active.kind === 'sync' ? 'Sync running' : 'Refresh running'}
            {active.kind === 'sync' && active.planned !== null && active.planned > 0 && (
              <>
                : <span className="app-num">{Math.min(active.processed, active.planned)}</span> of{' '}
                <span className="app-num">{active.planned}</span> copies
              </>
            )}
          </h2>
          {active.kind === 'sync' && active.planned !== null && active.planned > 0 && (
            <div
              className={classes.progress}
              role="progressbar"
              aria-label="Copies sent"
              aria-valuemin={0}
              aria-valuemax={active.planned}
              aria-valuenow={Math.min(active.processed, active.planned)}
            >
              {active.processed > 0 && (
                <span
                  className={`${classes.progressFill} app-studs`}
                  style={{
                    width: `${(Math.min(active.processed, active.planned) / active.planned) * 100}%`,
                  }}
                />
              )}
            </div>
          )}
          <p className={ui.muted} role="status">
            {active.kind === 'refresh'
              ? `${plural(active.lookups, 'set', 'sets')} looked up so far. `
              : ''}
            {active.step ? `${active.step}. ` : ''}
            You can leave this page. It carries on, and it saves as it goes, so a restart loses
            nothing.
          </p>
          <div className={ui.actions}>
            <Button disabled>Sync now</Button>
            <Button variant="default" disabled>
              Refresh {REFRESH_COUNT} stalest sets
            </Button>
          </div>
        </>
      ) : (
        <>
          <h2 id="sync-heading">Sync with BrickEconomy</h2>
          {finished && finished.status === 'failed' && (
            <Note variant="error">
              <b>The last {finished.kind === 'sync' ? 'sync' : 'refresh'} failed</b>
              {finished.error}
            </Note>
          )}
          {problem && <Note variant="error">{problem.error}</Note>}
          {usage.status === 'error' && <Note variant="error">{usage.message}</Note>}
          {writesOff && (
            <Note variant="mind">
              <b>Write access is off for this key</b>
              Switch it on in your BrickEconomy API profile. Syncing is paused until then; looking
              up a set&apos;s value still works.
            </Note>
          )}
          {ok && !writesOff && estimate.calls > 0 && estimate.today > 0 && (
            <p className={classes.p}>
              Sending uses <b>{plural(estimate.calls, 'call', 'calls')}</b>:{' '}
              {plural(estimate.pushes, 'change', 'changes')} sent
              {estimate.pulls > 0 && (
                <>, and {plural(estimate.pulls, 'read', 'reads')} of your values</>
              )}
              . {plural(ok.remaining, 'call is', 'calls are')} left today
              {estimate.later > 0 ? (
                <>
                  , so{' '}
                  <b>{plural(estimate.later, 'change waits', 'changes wait')} until tomorrow</b>
                </>
              ) : null}
              . Calls are spent only when you press a button.
            </p>
          )}
          {sentence && <p className={classes.p}>{sentence}</p>}
          <div className={ui.actions}>
            <Button
              leftSection={<IconRefresh size={20} stroke={1.75} />}
              onClick={() => setConfirming(true)}
              disabled={!canSync}
            >
              Sync now
            </Button>
            <Button
              variant="default"
              loading={busy && !confirming}
              disabled={usage.status !== 'ok'}
              onClick={() => start('/api/brickeconomy/refresh', { requested: REFRESH_COUNT })}
            >
              Refresh {REFRESH_COUNT} stalest sets
            </Button>
          </div>
          <p className={ui.small}>
            Sync sends a set number, a quantity and a condition for each copy, and nothing else,
            then reads the values back. Refresh looks up sets one at a time and keeps 10 calls in
            reserve.
          </p>
        </>
      )}

      <Modal
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={
          estimate.pushes > 0
            ? `Sync ${plural(adds + updates + removes + unknownRemoves, 'change', 'changes')}?`
            : 'Read your values from BrickEconomy?'
        }
        size={440}
      >
        <div className={ui.stack}>
          {estimate.pushes > 0 ? (
            <>
              <ul className={classes.list}>
                {adds > 0 && (
                  <li>
                    Add <b>{adds}</b> {adds === 1 ? 'copy' : 'copies'}
                  </li>
                )}
                {updates > 0 && (
                  <li>
                    Update <b>{updates}</b> {updates === 1 ? 'copy' : 'copies'}
                  </li>
                )}
                {removes > 0 && (
                  <li>
                    Remove <b>{removes}</b> {removes === 1 ? 'copy' : 'copies'} that{' '}
                    {removes === 1 ? 'is' : 'are'} in the trash or gone from here
                  </li>
                )}
              </ul>
              {dangerous && (
                <Note variant="error">
                  <b>
                    Also removes {unknownRemoves} {unknownRemoves === 1 ? 'copy' : 'copies'} you
                    didn’t add here
                  </b>
                  Your setting is “Delete them”. These {unknownRemoves} are in your BrickEconomy
                  collection but not in Brick Bin, and they will be deleted there. This can’t be
                  undone from here.
                  {unknownTotal > unknownRemoves &&
                    ` Today’s calls reach ${unknownRemoves} of ${unknownTotal}; the rest wait for a later sync.`}{' '}
                  If Brick Bin finds more than {unknownTotal} when it reads your collection, it
                  deletes none and asks again.
                </Note>
              )}
              <p className={classes.p}>
                That is {plural(estimate.pushes, 'push', 'pushes')}
                {estimate.pulls > 0 && <> and {plural(estimate.pulls, 'pull', 'pulls')}</>},{' '}
                {estimate.calls} of the {ok?.remaining ?? 0} calls left today.
                {estimate.later > 0 &&
                  ` ${plural(estimate.later, 'more change waits', 'more changes wait')} until tomorrow.`}
                {!dangerous && ' Brick Bin never removes anything else from BrickEconomy.'}
              </p>
            </>
          ) : (
            <p className={classes.p}>
              Nothing is waiting to be sent. This reads your BrickEconomy collection once and brings
              the values up to date. It uses {plural(estimate.calls, 'call', 'calls')}.
            </p>
          )}
          {problem && <Note variant="error">{problem.error}</Note>}
          <DialogFoot>
            <Button variant="default" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant={dangerous ? 'danger' : undefined}
              loading={busy}
              onClick={() =>
                start('/api/brickeconomy/sync', {
                  confirmedUnknownRemovals: dangerous ? unknownTotal : 0,
                })
              }
            >
              {dangerous ? `Sync and delete ${unknownRemoves}` : 'Sync now'}
            </Button>
          </DialogFoot>
        </div>
      </Modal>
    </section>
  );
}
