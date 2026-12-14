'use client';

import { IconAlertTriangle, IconCheck, IconX } from '@tabler/icons-react';

import { LocalTime } from '@/components/LocalTime';
import ui from '@/components/ui/ui.module.css';

import { useBe } from './BeProvider';
import classes from './BrickEconomy.module.css';

/** "4 h 12 m", "35 m", or "under a minute", for the time until BrickEconomy's calls reset. */
function until(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((new Date(iso).getTime() - now) / 60_000));
  if (minutes < 1) return 'under a minute';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${m} m` : `${m} m`;
}

/** Whether the key is set, whether it may write, and how many of today's calls are left. */
export function ConnectionPanel({
  lastSyncAt,
  lastSyncAgo,
}: {
  lastSyncAt: string | null;
  lastSyncAgo: string | null;
}) {
  const { usage } = useBe();
  const ok = usage.status === 'ok' ? usage.usage : null;
  return (
    <section className={ui.panel} aria-labelledby="conn-heading">
      <div className={ui.pad}>
        <div className={ui.panelHead}>
          {lastSyncAt ? (
            <h2 id="conn-heading">
              Last synced <LocalTime iso={lastSyncAt} />
              {lastSyncAgo && <span className={classes.ago}>{lastSyncAgo}</span>}
            </h2>
          ) : (
            <h2 id="conn-heading">Never synced</h2>
          )}
        </div>
      </div>
      <dl className={`${ui.facts} ${classes.factRow}`}>
        <div>
          <dt>API key</dt>
          <dd className={classes.fact}>
            <IconCheck size={16} stroke={2.5} aria-hidden />
            Set
          </dd>
        </div>
        <div>
          <dt>Write access</dt>
          <dd className={classes.fact}>
            {!ok ? (
              <span className={classes.muted}>{usage.status === 'loading' ? '…' : 'Unknown'}</span>
            ) : ok.writesEnabled ? (
              <>
                <IconCheck size={16} stroke={2.5} aria-hidden />
                On
              </>
            ) : (
              <>
                <IconX size={16} stroke={2.5} aria-hidden />
                Off
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Used today</dt>
          <dd>
            {ok ? (
              `${ok.usedToday} of ${ok.quota}`
            ) : usage.status === 'error' ? (
              <IconAlertTriangle size={20} stroke={1.75} aria-label="Could not be read" />
            ) : (
              <span className={classes.muted}>…</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Resets in</dt>
          <dd>{ok ? until(ok.resetsAt) : <span className={classes.muted}>…</span>}</dd>
        </div>
      </dl>
    </section>
  );
}
