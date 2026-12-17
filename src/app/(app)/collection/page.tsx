import Link from 'next/link';
import { notFound } from 'next/navigation';

import { PageHead } from '@/components/layout/PageHead';
import { BUILD_STATE_INFO, StateTag, Tag } from '@/components/sets/Badges';
import { EmptyState } from '@/components/ui/EmptyState';
import { Money } from '@/components/ui/Money';
import { TableScroll } from '@/components/ui/TableScroll';
import ui from '@/components/ui/ui.module.css';
import { formatMoney } from '@/lib/money';
import { requireContext } from '@/server/auth/current';
import { getCollection, type CollectionSummary } from '@/server/data/collection';
import { BUILD_STATES } from '@/server/data/completeness';
import { USED_FALLBACK_RATIO } from '@/lib/value';

import { BreakdownTable } from './BreakdownTable';
import classes from './Collection.module.css';

export const dynamic = 'force-dynamic';

const when = (iso: string | null) =>
  iso
    ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    : null;

/** Where the estimated total comes from: "18 yours, 15 at 75% of retail". */
function valueSummary(c: CollectionSummary): string {
  const n = c.valueSources;
  const fallback = (n.fallback_new ?? 0) + (n.fallback_retail ?? 0);
  const brickEconomy = (n.be ?? 0) + (n.be_new ?? 0) + (n.be_used ?? 0);
  const parts = [
    n.own ? `${n.own} yours` : null,
    brickEconomy ? `${brickEconomy} from BrickEconomy` : null,
    n.retail ? `${n.retail} at retail price` : null,
    fallback ? `${fallback} at ${Math.round(USED_FALLBACK_RATIO * 100)}% of new or retail` : null,
  ].filter(Boolean);
  return `${c.copiesWithEstimate} of ${c.copies} copies valued${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

export default async function CollectionPage() {
  const { ctx } = await requireContext();
  // Money and totals are for members and admins; kid profiles never get this page.
  if (ctx.viewer.role === 'restricted') notFound();
  const c = await getCollection(ctx);
  const diff = c.differenceCents;
  // Build states always appear in their fixed order.
  c.byState.sort((a, b) => BUILD_STATES.indexOf(a.state) - BUILD_STATES.indexOf(b.state));
  const stateTotal = c.byState.reduce((n, s) => n + s.copies, 0);
  const wallLabel = `Copies by build state: ${c.byState
    .filter((s) => s.copies > 0)
    .map((s) => `${s.copies} ${BUILD_STATE_INFO[s.state].label}`)
    .join(', ')}.`;

  return (
    <>
      <PageHead
        title="Collection"
        sub={`${c.sets} ${c.sets === 1 ? 'set' : 'sets'} · ${c.copies} ${c.copies === 1 ? 'copy' : 'copies'} · ${c.pieces.toLocaleString('en-US')} pieces`}
      />

      <dl className={classes.totals}>
        <div>
          <dt>Paid</dt>
          <dd className={classes.figure}>{formatMoney(c.paidCents)}</dd>
          <dd className={classes.covers}>
            {c.copiesWithPrice} of {c.copies} copies have a price
            {c.unpriced.length > 0 && (
              <>
                {' · '}
                <a href="#no-price">See the {c.unpriced.length} without</a>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Estimated value</dt>
          <dd className={classes.figure}>{formatMoney(c.estimatedCents)}</dd>
          <dd className={classes.covers}>{valueSummary(c)}</dd>
        </div>
        <div>
          <dt>Difference</dt>
          <dd className={classes.figure}>
            {diff > 0 ? '+' : diff < 0 ? '−' : ''}
            {formatMoney(Math.abs(diff))}
          </dd>
          <dd className={classes.covers}>Over copies that have both numbers</dd>
        </div>
      </dl>
      {(c.valueSources.be ?? 0) +
        (c.valueSources.be_new ?? 0) +
        (c.valueSources.be_used ?? 0) +
        (c.valueSources.fallback_new ?? 0) >
        0 && (
        <p className={ui.small}>
          Values from <a href="https://www.brickeconomy.com/">BrickEconomy</a>. Estimates, not
          financial advice.
        </p>
      )}

      {c.copies === 0 ? (
        <EmptyState title="Nothing to total yet.">
          <p>
            Add a set with a copy. Give the copy a price paid and an estimated value, or give the
            set a retail price and the value follows from it.
          </p>
        </EmptyState>
      ) : (
        <div className={classes.blocks}>
          <div className={`${ui.grid2} ${ui.even}`}>
            <section aria-labelledby="h-state" className={`${ui.panel} ${ui.pad}`}>
              <div className={ui.panelHead}>
                <h2 id="h-state">By build state</h2>
              </div>
              <div className={classes.wall} role="img" aria-label={wallLabel}>
                {c.byState
                  .filter((s) => s.copies > 0)
                  .map((s) => (
                    <span
                      key={s.state}
                      className="app-studs"
                      data-st={BUILD_STATE_INFO[s.state].st}
                      style={{ flexGrow: s.copies, flexBasis: `${(s.copies / stateTotal) * 100}%` }}
                    >
                      {s.copies}
                    </span>
                  ))}
              </div>
              <ul className={classes.legend}>
                {c.byState.map((s) => (
                  <li key={s.state}>
                    <StateTag state={s.state} />
                    <b>{s.copies}</b>
                  </li>
                ))}
              </ul>
            </section>

            <div className={ui.stack}>
              <section aria-labelledby="h-missing" className={`${ui.panel} ${ui.pad}`}>
                <div className={ui.panelHead}>
                  <h2 id="h-missing">Missing pieces</h2>
                </div>
                {c.withMissing.copies === 0 ? (
                  <p className={classes.p}>No copy is missing anything.</p>
                ) : (
                  <p className={classes.p}>
                    <Tag variant="dash">
                      {c.withMissing.pieces} {c.withMissing.pieces === 1 ? 'piece' : 'pieces'}
                    </Tag>{' '}
                    missing from {c.withMissing.copies}{' '}
                    {c.withMissing.copies === 1 ? 'copy' : 'copies'}.{' '}
                    <Link href="/missing">Open the shopping list</Link>
                  </p>
                )}
              </section>

              <section aria-labelledby="h-sealed" className={`${ui.panel} ${ui.pad}`}>
                <div className={ui.panelHead}>
                  <h2 id="h-sealed">Sealed sets</h2>
                </div>
                {c.sealed.length === 0 ? (
                  <p className={classes.p}>Nothing is sealed.</p>
                ) : (
                  <ul className={classes.list}>
                    {c.sealed.map((s) => (
                      <li key={s.setId}>
                        <Link href={`/sets/${s.setId}`}>{s.name}</Link>
                        <b>{s.copies > 1 ? `×${s.copies}` : ''}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>

          <div className={`${ui.grid2} ${ui.even}`}>
            <BreakdownTable title="By brand" rows={c.byBrand} />
            <BreakdownTable title="By theme" rows={c.byTheme} />
          </div>

          <section aria-labelledby="h-stale" className={`${ui.panel} ${ui.pad}`}>
            <div>
              <div className={ui.panelHead}>
                <h2 id="h-stale">
                  Value not set in over a year
                  {c.staleValues.length > 0 && (
                    <small className={ui.count}>{c.staleValues.length}</small>
                  )}
                </h2>
              </div>
              {c.staleValues.length > 0 && (
                <p className={ui.small}>
                  Copies with no value, or whose own value is old. Open one and edit the copy to set
                  it.
                </p>
              )}
            </div>
            {c.staleValues.length === 0 ? (
              <p className={classes.p}>Every copy has a recent estimate.</p>
            ) : (
              <TableScroll label="Value not set in over a year">
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th scope="col">Set</th>
                      <th scope="col" className={ui.r}>
                        Estimate
                      </th>
                      <th scope="col" className={ui.r}>
                        Last valued
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.staleValues.map((s) => (
                      <tr key={s.copyId}>
                        <th scope="row">
                          <Link href={`/sets/${s.setId}`}>{s.setName}</Link>
                        </th>
                        <td className={ui.r}>
                          {s.estimatedCents === null ? (
                            <span className={ui.muted}>No estimate</span>
                          ) : (
                            <Money cents={s.estimatedCents} />
                          )}
                        </td>
                        <td className={ui.r}>
                          {when(s.valuedOn) ?? <span className={ui.muted}>Never</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </section>

          {c.unpriced.length > 0 && (
            <section id="no-price" aria-labelledby="h-price" className={`${ui.panel} ${ui.pad}`}>
              <div>
                <div className={ui.panelHead}>
                  <h2 id="h-price">
                    No price paid
                    <small className={ui.count}>{c.unpriced.length}</small>
                  </h2>
                </div>
                <p className={ui.small}>Open a set and edit the copy to add what you paid.</p>
              </div>
              <TableScroll label="No price paid">
                <table className={ui.table}>
                  <thead>
                    <tr>
                      <th scope="col">Set</th>
                      <th scope="col" className={ui.r}>
                        Copy
                      </th>
                      <th scope="col" className={ui.r}>
                        Acquired
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.unpriced.map((u) => (
                      <tr key={u.copyId}>
                        <th scope="row">
                          <Link href={`/sets/${u.setId}`}>{u.setName}</Link>
                        </th>
                        <td className={ui.r}>
                          {u.position} of {u.of}
                        </td>
                        <td className={ui.r}>
                          {when(u.acquiredOn) ?? <span className={ui.muted}>Not set</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </section>
          )}
        </div>
      )}
    </>
  );
}
