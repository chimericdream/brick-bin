'use client';

import { useMemo, useState } from 'react';
import { Button, TextInput } from '@mantine/core';
import { IconClock, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import Link from 'next/link';

import { LocalTime } from '@/components/LocalTime';
import { Tag } from '@/components/sets/Badges';
import { EmptyState } from '@/components/ui/EmptyState';
import { Seg } from '@/components/ui/Seg';
import { TableScroll } from '@/components/ui/TableScroll';
import ui from '@/components/ui/ui.module.css';
import type { PendingRow } from '@/server/data/be-overview';

import { useBe } from './BeProvider';
import classes from './BrickEconomy.module.css';

type Filter = 'all' | PendingRow['kind'];

const FIRST = 25;

const KIND: Record<PendingRow['kind'], { word: string; icon: typeof IconPlus }> = {
  add: { word: 'Add', icon: IconPlus },
  update: { word: 'Update', icon: IconPencil },
  remove: { word: 'Remove', icon: IconTrash },
};

function Change({ row }: { row: PendingRow }) {
  const { word, icon: Glyph } = KIND[row.kind];
  return (
    <>
      <Tag variant="quiet">
        <Glyph size={16} stroke={1.75} aria-hidden />
        {word}
      </Tag>
      {row.kind === 'add' && (
        <>
          {row.copies > 1 && <> ×{row.copies}</>} as{' '}
          <span className="app-mono">{row.condition}</span>
        </>
      )}
      {row.kind === 'update' && (
        <>
          {' '}
          <span className="app-mono">{row.from}</span> to{' '}
          <span className="app-mono">{row.condition}</span>
        </>
      )}
    </>
  );
}

/** Every change the next sync would send, one row per call, with a filter and a search. */
export function PendingList({ rows }: { rows: PendingRow[] }) {
  const { estimate, usage } = useBe();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (filter === 'all' || r.kind === filter) &&
        (needle === '' || r.setLabel.toLowerCase().includes(needle)),
    );
  }, [rows, filter, q]);
  const visible = all ? shown : shown.slice(0, FIRST);
  // Only when the usage is known can the page say which changes miss today's calls.
  const knowsToday = usage.status === 'ok' && usage.usage.writesEnabled;

  return (
    <section className={ui.section} aria-labelledby="pending-heading">
      <div className={ui.sectionHead}>
        <h2 id="pending-heading">
          Waiting to be sent <span className={ui.count}>{rows.length}</span>
        </h2>
      </div>

      {rows.length === 0 ? (
        <EmptyState inline title="Nothing is waiting.">
          Everything Brick Bin can send is already in BrickEconomy.
        </EmptyState>
      ) : (
        <>
          <div className={classes.toolbar}>
            <Seg
              label="Show"
              value={filter}
              onChange={(v) => {
                setFilter(v);
                setAll(false);
              }}
              options={[
                { value: 'all', label: 'All' },
                { value: 'add', label: 'Add' },
                { value: 'update', label: 'Update' },
                { value: 'remove', label: 'Remove' },
              ]}
            />
            <TextInput
              className={classes.search}
              type="search"
              placeholder="Search by set"
              aria-label="Search by set"
              value={q}
              onChange={(e) => {
                setQ(e.currentTarget.value);
                setAll(false);
              }}
            />
          </div>
          <div className={`${ui.panel} ${ui.pad}`}>
            <TableScroll label="Waiting to be sent">
              <table className={`${ui.table} ${classes.pending}`}>
                <thead>
                  <tr>
                    <th scope="col">Set</th>
                    <th scope="col">Copy</th>
                    <th scope="col">Change</th>
                    <th scope="col">Why</th>
                    <th scope="col" className={ui.r}>
                      Calls
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.id}>
                      <th scope="row" style={{ fontWeight: 500 }}>
                        {r.setId ? <Link href={`/sets/${r.setId}`}>{r.setLabel}</Link> : r.setLabel}
                      </th>
                      <td>{r.copyLabel}</td>
                      <td>
                        <Change row={r} />
                      </td>
                      <td>
                        {r.why}
                        {r.whyAt && (
                          <>
                            , <LocalTime iso={r.whyAt} format="date" />
                          </>
                        )}
                      </td>
                      <td className={ui.r}>
                        1
                        {knowsToday && r.callIndex >= estimate.today && (
                          <span className={classes.tomorrow}>
                            <IconClock size={16} stroke={1.75} aria-hidden />
                            tomorrow
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={5} className={classes.muted}>
                        Nothing matches.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </TableScroll>
          </div>
          {shown.length > FIRST && (
            <p className={ui.small} style={{ marginTop: 8 }}>
              {all ? (
                <>
                  Showing all {shown.length}.{' '}
                  <Button variant="subtle" size="compact-sm" onClick={() => setAll(false)}>
                    Show fewer
                  </Button>
                </>
              ) : (
                <>
                  Showing {FIRST} of {shown.length}.{' '}
                  <Button variant="subtle" size="compact-sm" onClick={() => setAll(true)}>
                    Show all
                  </Button>
                </>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}
