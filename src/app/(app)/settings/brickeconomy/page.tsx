import {
  IconAlertTriangle,
  IconBan,
  IconCheck,
  IconPencil,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { LocalTime } from '@/components/LocalTime';
import { Note } from '@/components/Note';
import { Tag } from '@/components/sets/Badges';
import { TableScroll } from '@/components/ui/TableScroll';
import ui from '@/components/ui/ui.module.css';
import { ago } from '@/lib/ago';
import { requireContext } from '@/server/auth/current';
import { isBeConfigured } from '@/server/brickeconomy/config';
import {
  getBeOverview,
  type AttentionItem,
  type NotSentGroup,
  type RunView,
} from '@/server/data/be-overview';

import { BeProvider } from './BeProvider';
import classes from './BrickEconomy.module.css';
import { ConnectionPanel } from './ConnectionPanel';
import { PendingList } from './PendingList';
import { SyncPanel } from './SyncPanel';
import { UnknownCopies } from './UnknownCopies';

export const dynamic = 'force-dynamic';

const Credit = () => (
  <p className={ui.credit}>
    Values from <a href="https://www.brickeconomy.com/">BrickEconomy</a>. They are estimates, not
    financial advice. Brick Bin is not affiliated with BrickEconomy.
  </p>
);

/** Why a copy cannot be sent, in words that say what to do about it. */
function NotSentWhy({ g }: { g: NotSentGroup }) {
  switch (g.reason) {
    case 'off_brand':
      return <>Not a LEGO set: BrickEconomy only tracks LEGO</>;
    case 'no_set_number':
      return (
        <>
          No set number: <Link href={`/sets/${g.setId}/edit`}>add one</Link>
        </>
      );
    case 'bad_number':
      return (
        <>
          This isn’t a number BrickEconomy uses:{' '}
          <Link href={`/sets/${g.setId}/edit`}>check it</Link>
        </>
      );
    case 'not_found':
      return (
        <>
          BrickEconomy does not know this number:{' '}
          <Link href={`/sets/${g.setId}/edit`}>check it</Link>.
          {g.retryAt && (
            <>
              {' '}
              Asked again after <LocalTime iso={g.retryAt} format="date" />.
            </>
          )}
        </>
      );
  }
}

function AttentionNote({ a }: { a: AttentionItem }) {
  const many = a.copies > 1 ? ` (${a.copies} copies)` : '';
  const when = a.at ? (
    <>
      <LocalTime iso={a.at} format="date" />:{' '}
    </>
  ) : null;
  const title =
    a.kind === 'uncertain' ? (
      <>
        {when}BrickEconomy did not answer for {a.setLabel}
        {many}
      </>
    ) : a.kind === 'missing' ? (
      <>
        {a.setLabel} is missing from BrickEconomy{many}
      </>
    ) : a.kind === 'change_failed' ? (
      <>
        {when}Could not change {a.setLabel}
        {many}
      </>
    ) : (
      <>
        {when}Could not send {a.setLabel}
        {many}
      </>
    );
  return (
    <Note variant="error">
      <b>{title}</b>
      {a.text}
      {a.setId && (
        <>
          {' '}
          <Link href={`/sets/${a.setId}`}>Open the set</Link>
        </>
      )}
    </Note>
  );
}

function runDetails(r: RunView): string {
  const parts: string[] = [];
  if (r.kind === 'sync') {
    if (r.adds) parts.push(`Added ${r.adds}`);
    if (r.updates) parts.push(`updated ${r.updates}`);
    if (r.removes) parts.push(`removed ${r.removes}`);
    if (r.unknownRemoved) parts.push(`deleted ${r.unknownRemoved} you didn’t add`);
    if (r.notFound) parts.push(`${r.notFound} not found`);
    if (r.errors) parts.push(`${r.errors} ${r.errors === 1 ? 'error' : 'errors'}`);
    const sent = parts.length > 0 ? `${parts.join(', ')}.` : 'Nothing to send.';
    const read =
      r.pulls > 0 ? ` Read your collection ${r.pulls === 1 ? 'once' : `${r.pulls} times`}.` : '';
    return sent.charAt(0).toUpperCase() + sent.slice(1) + read;
  }
  parts.push(`Looked up ${r.lookups} ${r.lookups === 1 ? 'set' : 'sets'}`);
  if (r.notFound) parts.push(`${r.notFound} not found`);
  if (r.errors) parts.push(`${r.errors} ${r.errors === 1 ? 'error' : 'errors'}`);
  return `${parts.join(', ')}.`;
}

function RunResult({ status }: { status: RunView['status'] }) {
  if (status === 'succeeded')
    return (
      <Tag variant="quiet">
        <IconCheck size={16} stroke={2.5} aria-hidden />
        Succeeded
      </Tag>
    );
  if (status === 'running') return <Tag variant="line">Running</Tag>;
  return <Tag variant="dash">{status === 'failed' ? 'Failed' : 'Stopped'}</Tag>;
}

function Off() {
  return (
    <div className={ui.stack}>
      <section className={`${ui.panel} ${ui.pad}`} aria-labelledby="off-heading">
        <h2 id="off-heading">BrickEconomy is not set up</h2>
        <p className={classes.p}>
          BrickEconomy publishes the market price of LEGO sets. With a Premium account and an API
          key, Brick Bin can send your copies there and show what they’re worth.
        </p>
        <Note>
          <b>Until then, values still work</b>
          A copy you value yourself keeps your number. Otherwise a sealed set is valued at its
          retail price, and an opened one at 75% of it.
        </Note>
        <ol className={classes.steps}>
          <li>Get a key from your BrickEconomy account, under API.</li>
          <li>Turn on write access for it there.</li>
          <li>
            Set <span className="app-mono">BRICKECONOMY_API_KEY</span> on the server and restart
            Brick Bin. The key is never stored in the app.
          </li>
        </ol>
        <p className={ui.small}>
          Brick Bin only talks to BrickEconomy when an admin presses a button, and sends only a set
          number, a quantity and a condition.
        </p>
      </section>
      <Credit />
    </div>
  );
}

export default async function BrickEconomyPage() {
  const { ctx } = await requireContext();
  if (ctx.viewer.role !== 'admin') notFound();
  if (!isBeConfigured()) return <Off />;

  const o = await getBeOverview(ctx);
  const lastRun = o.runs.find((r) => r.status !== 'running') ?? null;
  const s = o.summary;
  const cells = [
    { label: 'To add', n: s.toAdd, icon: IconPlus },
    { label: 'To update', n: s.toUpdate, icon: IconPencil },
    { label: 'To remove', n: s.toRemove, icon: IconTrash },
    { label: 'In sync', n: s.inSync, icon: IconCheck },
    { label: 'Not sent', n: s.notSent, icon: IconBan },
    { label: 'Needs attention', n: s.needsAttention, icon: IconAlertTriangle },
  ];

  return (
    <BeProvider changes={o.changes} openingPull={o.openingPull}>
      <div className={ui.stack}>
        <ConnectionPanel
          lastSyncAt={o.lastSyncAt}
          lastSyncAgo={o.lastSyncAt ? ago(new Date(o.lastSyncAt)) : null}
        />

        <section aria-labelledby="summary-heading">
          <h2 id="summary-heading" className="app-vh">
            Summary
          </h2>
          <dl className={`${ui.facts} ${classes.summary}`}>
            {cells.map(({ label, n, icon: Glyph }) => (
              <div key={label}>
                <dt>
                  <Glyph size={16} stroke={1.75} aria-hidden />
                  {label}
                </dt>
                <dd>{n}</dd>
              </div>
            ))}
          </dl>
        </section>

        <SyncPanel
          initialRun={o.running}
          lastRun={lastRun}
          deleteUnknown={o.unknownMode === 'delete'}
        />

        <PendingList rows={o.pending} />

        {o.notSent.length > 0 && (
          <section className={ui.stack} aria-labelledby="not-sent-heading">
            <h2 id="not-sent-heading" className={classes.h2}>
              Not sent <span className={ui.count}>{s.notSent}</span>
            </h2>
            <p className={classes.p}>
              These copies can’t go to BrickEconomy. They still get a value from the rule on the set
              page.
            </p>
            <div className={`${ui.panel} ${ui.pad}`}>
              <TableScroll label="Not sent">
                <table className={`${ui.table} ${classes.notSent}`}>
                  <thead>
                    <tr>
                      <th scope="col">Set</th>
                      <th scope="col">Copies</th>
                      <th scope="col">Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.notSent.map((g) => (
                      <tr key={`${g.setId}-${g.reason}`}>
                        <th scope="row" style={{ fontWeight: 500 }}>
                          <Link href={`/sets/${g.setId}`}>{g.setLabel}</Link>
                        </th>
                        <td>{g.copies}</td>
                        <td>
                          <NotSentWhy g={g} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </div>
          </section>
        )}

        {o.attention.length > 0 && (
          <section className={ui.stack} aria-labelledby="attention-heading">
            <h2 id="attention-heading" className={classes.h2}>
              Needs attention <span className={ui.count}>{s.needsAttention}</span>
            </h2>
            {o.attention.map((a) => (
              <AttentionNote key={a.id} a={a} />
            ))}
          </section>
        )}

        <UnknownCopies saved={o.unknownMode} rows={o.unknown} lastPullAt={o.lastPullAt} />

        <section className={ui.stack} aria-labelledby="history-heading">
          <h2 id="history-heading" className={classes.h2}>
            History
          </h2>
          {o.runs.length === 0 ? (
            <p className={ui.small}>Nothing yet. The first sync or refresh will be listed here.</p>
          ) : (
            <div className={`${ui.panel} ${ui.pad}`}>
              <TableScroll label="History">
                <table className={`${ui.table} ${classes.history}`}>
                  <thead>
                    <tr>
                      <th scope="col">Started</th>
                      <th scope="col">What</th>
                      <th scope="col">Result</th>
                      <th scope="col" className={ui.r}>
                        Calls
                      </th>
                      <th scope="col">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.runs.map((r) => (
                      <tr key={r.id}>
                        <th scope="row" style={{ fontWeight: 500 }}>
                          <LocalTime iso={r.startedAt} />
                        </th>
                        <td>{r.kind === 'sync' ? 'Sync' : 'Refresh'}</td>
                        <td>
                          <RunResult status={r.status} />
                        </td>
                        <td className={ui.r}>
                          {r.quotaBefore !== null && r.quotaAfter !== null
                            ? Math.max(0, r.quotaBefore - r.quotaAfter)
                            : '—'}
                        </td>
                        <td>
                          {runDetails(r)}
                          {r.error && <> {r.error}</>}
                          {r.removedUnknown.length > 0 && (
                            <details className={ui.more}>
                              <summary>
                                Removed from BrickEconomy ({r.removedUnknown.length})
                              </summary>
                              <ul className={classes.detailList}>
                                {r.removedUnknown.map((u, i) => (
                                  <li key={i}>
                                    <span className="app-mono">{u.setNumber}</span>{' '}
                                    {u.itemId === null ? (
                                      'no details'
                                    ) : (
                                      <>
                                        <span className="app-mono">{u.condition ?? '—'}</span>, item{' '}
                                        {u.itemId}
                                      </>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </div>
          )}
        </section>

        <Credit />
      </div>
    </BeProvider>
  );
}
