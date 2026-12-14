'use client';

import { useState, useTransition } from 'react';
import { Button, Modal } from '@mantine/core';
import { IconAlertTriangle, IconBan, IconClock } from '@tabler/icons-react';

import { DialogFoot } from '@/components/DialogFoot';
import { Note } from '@/components/Note';
import { Tag } from '@/components/sets/Badges';
import { Seg } from '@/components/ui/Seg';
import { TableScroll } from '@/components/ui/TableScroll';
import ui from '@/components/ui/ui.module.css';
import { formatMoney } from '@/lib/money';
import type { UnknownRow } from '@/server/data/be-overview';

import { setUnknownCopiesAction } from '../actions';
import { plural } from './BeProvider';
import classes from './BrickEconomy.module.css';

type Mode = 'leave' | 'delete';

const STATUS: Record<
  UnknownRow['action'],
  { word: string; variant: 'line' | 'dash' | 'solid'; icon: typeof IconBan }
> = {
  left: { word: 'Left alone', variant: 'line', icon: IconBan },
  removed: { word: 'Will be removed', variant: 'solid', icon: IconAlertTriangle },
  held: { word: 'Held back for now', variant: 'dash', icon: IconClock },
};

/**
 * The one setting on this page: what a sync does with copies in BrickEconomy that Brick Bin did not
 * add. Leaving them alone is the default. Switching to Delete asks first, and says how many copies
 * are there right now.
 */
export function UnknownCopies({
  saved,
  rows,
  lastPullAt,
}: {
  saved: Mode;
  rows: UnknownRow[];
  lastPullAt: string | null;
}) {
  const [mode, setMode] = useState<Mode>(saved);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();

  const changed = mode !== saved;
  const save = () =>
    start(async () => {
      setError(null);
      const r = await setUnknownCopiesAction(mode);
      if (r.error) {
        setError(r.error);
        return;
      }
      setConfirming(false);
      setDone(true);
    });

  return (
    <section className={`${ui.panel} ${ui.pad}`} aria-labelledby="unknown-heading">
      <h2 id="unknown-heading">Copies Brick Bin didn’t add</h2>
      {lastPullAt === null ? (
        <p className={classes.p}>
          Brick Bin hasn’t read your BrickEconomy collection yet, so it can’t say if there are
          copies it didn’t add. Run a sync first.
        </p>
      ) : rows.length === 0 ? (
        <p className={classes.p}>
          Your BrickEconomy collection has <b>no copies</b> that Brick Bin didn’t add.
        </p>
      ) : (
        <p className={classes.p}>
          Your BrickEconomy collection has <b>{plural(rows.length, 'copy', 'copies')}</b> that Brick
          Bin didn’t add. They might be from the BrickEconomy site or app.
        </p>
      )}

      <div className={ui.field}>
        <span className={ui.label} id="unknown-label">
          When you sync
        </span>
        <Seg
          labelledBy="unknown-label"
          value={mode}
          onChange={(m) => {
            setMode(m);
            setDone(false);
          }}
          options={[
            { value: 'leave', label: 'Leave them alone' },
            { value: 'delete', label: 'Delete them' },
          ]}
        />
        <p className={ui.small}>
          Leave them alone: Brick Bin never touches a copy it didn’t add. Delete them: Brick Bin is
          the source of truth, so anything else in BrickEconomy is removed on the next sync.
        </p>
      </div>

      {rows.length > 0 && (
        <TableScroll label="Copies Brick Bin didn’t add">
          <table className={`${ui.table} ${classes.unknown}`}>
            <thead>
              <tr>
                <th scope="col">Set</th>
                <th scope="col">Condition</th>
                <th scope="col" className={ui.r}>
                  Value
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const { word, variant, icon: Glyph } = STATUS[r.action];
                return (
                  <tr key={`${r.itemId ?? 'none'}-${i}`}>
                    <th scope="row" style={{ fontWeight: 500 }}>
                      <span className="app-mono">{r.setNumber}</span>
                    </th>
                    <td>
                      {r.itemId === null ? (
                        <span className={classes.muted}>No details</span>
                      ) : (
                        <span className="app-mono">{r.condition ?? '—'}</span>
                      )}
                    </td>
                    <td className={ui.r}>{formatMoney(r.valueCents) || '—'}</td>
                    <td>
                      <Tag variant={variant}>
                        <Glyph size={16} stroke={1.75} aria-hidden />
                        {word}
                      </Tag>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      )}

      {saved === 'delete' && rows.some((r) => r.action === 'held') && (
        <Note variant="mind">
          <b>Nothing will be deleted yet</b>
          Brick Bin only deletes once the latest read of your BrickEconomy collection has held at
          least one copy it added itself. That stops a wrong or emptied account from being wiped.
        </Note>
      )}
      {error && <Note variant="error">{error}</Note>}
      {done && !changed && (
        <div role="status">
          <Note>Saved.</Note>
        </div>
      )}
      <div>
        <Button
          variant="default"
          disabled={!changed}
          loading={pending && !confirming}
          onClick={() => (mode === 'delete' ? setConfirming(true) : save())}
        >
          Save
        </Button>
      </div>

      <Modal
        opened={confirming}
        onClose={() => setConfirming(false)}
        title="Delete copies Brick Bin didn’t add?"
        size={440}
      >
        <div className={ui.stack}>
          <Note variant="error">
            <b>This deletes data in your BrickEconomy account</b>
            {rows.length > 0
              ? `${plural(rows.length, 'copy', 'copies')} that Brick Bin didn’t add will be removed on the next sync, along with any price paid, dates and notes you saved on them there. Brick Bin has never seen those, and they can’t be restored from here.`
              : 'Any copy that Brick Bin didn’t add will be removed on the next sync, along with any price paid, dates and notes you saved on it there. Brick Bin has never seen those, and they can’t be restored from here.'}
          </Note>
          <p className={classes.p}>
            You can change this back at any time. The next sync asks you once more before it deletes
            anything.
          </p>
          {error && <Note variant="error">{error}</Note>}
          <DialogFoot>
            <Button variant="default" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={pending} onClick={save}>
              Use “Delete them”
            </Button>
          </DialogFoot>
        </div>
      </Modal>
    </section>
  );
}
