import { IconAlertTriangle, IconBan, IconCheck, IconPencil, IconPlus } from '@tabler/icons-react';
import Link from 'next/link';

import { LocalTime } from '@/components/LocalTime';
import { BUILD_STATE_INFO, Tag } from '@/components/sets/Badges';
import type { CopySyncState } from '@/server/data/be-overview';
import type { BuildState } from '@/server/data/completeness';

import classes from './Detail.module.css';

const SeeWaiting = () => (
  <>
    {' '}
    <Link href="/settings/brickeconomy">See what’s waiting</Link>
  </>
);

/**
 * Where a copy stands with BrickEconomy, in a badge and a sentence. Admins only: the page that
 * explains it is in Settings. The badges are neutral tags, never a build-state colour, because the
 * six brick colours mean a build state and nothing else.
 */
export function SyncLine({
  state,
  buildState,
  setId,
}: {
  state: CopySyncState;
  buildState: BuildState;
  setId: string;
}) {
  const word = BUILD_STATE_INFO[buildState].label;
  const edit = `/sets/${setId}/edit`;
  return (
    <p className={classes.copySync}>
      <span className={classes.small}>BrickEconomy</span>
      {state.kind === 'in_sync' && (
        <>
          <Tag variant="quiet">
            <IconCheck size={16} stroke={2.5} aria-hidden />
            In sync
          </Tag>
          <span className={classes.small}>
            Sent as <span className="app-mono">{state.condition}</span>
            {state.sentAt && (
              <>
                {' '}
                on <LocalTime iso={state.sentAt} format="date" />
              </>
            )}
          </span>
        </>
      )}
      {state.kind === 'pending_add' && (
        <>
          <Tag variant="line">
            <IconPlus size={16} stroke={1.75} aria-hidden />
            Pending add
          </Tag>
          <span className={classes.small}>
            Not sent yet. Waiting for the next sync.
            <SeeWaiting />
          </span>
        </>
      )}
      {state.kind === 'pending_update' && (
        <>
          <Tag variant="line">
            <IconPencil size={16} stroke={1.75} aria-hidden />
            Pending update
          </Tag>
          <span className={classes.small}>
            {state.renumbered ? (
              <>Will be sent again because the set number changed.</>
            ) : (
              <>
                Will change <span className="app-mono">{state.from}</span> to{' '}
                <span className="app-mono">{state.to}</span> because the build state is now {word}.
              </>
            )}
            <SeeWaiting />
          </span>
        </>
      )}
      {state.kind === 'not_sent' && (
        <>
          <Tag variant="dash">
            <IconBan size={16} stroke={1.75} aria-hidden />
            {state.reason === 'off_brand' && 'Not sent: off-brand'}
            {state.reason === 'no_set_number' && 'Not sent: no set number'}
            {state.reason === 'bad_number' && 'Not sent: number not usable'}
            {state.reason === 'not_found' && 'Not sent: not found'}
          </Tag>
          <span className={classes.small}>
            {state.reason === 'off_brand' && 'BrickEconomy only tracks LEGO.'}
            {state.reason === 'no_set_number' && (
              <>
                <Link href={edit}>Add a set number</Link> to send it.
              </>
            )}
            {state.reason === 'bad_number' && (
              <>
                BrickEconomy can’t use this number. <Link href={edit}>Check it</Link>.
              </>
            )}
            {state.reason === 'not_found' && (
              <>
                BrickEconomy doesn’t know this number. <Link href={edit}>Check it</Link>.
                {state.retryAt && (
                  <>
                    {' '}
                    Asked again after <LocalTime iso={state.retryAt} format="date" />.
                  </>
                )}
              </>
            )}
          </span>
        </>
      )}
      {state.kind === 'attention' && (
        <>
          <Tag variant="dash">
            <IconAlertTriangle size={16} stroke={1.75} aria-hidden />
            Needs attention
          </Tag>
          <span className={classes.small}>
            {state.reason === 'uncertain'
              ? 'The last write may or may not have gone through. The next sync settles it.'
              : state.text}
            <SeeWaiting />
          </span>
        </>
      )}
    </p>
  );
}
