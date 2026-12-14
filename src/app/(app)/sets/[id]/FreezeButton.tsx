'use client';

import { useState, useTransition } from 'react';
import { Button } from '@mantine/core';

import { freezeValueAction } from '../actions';
import classes from './Detail.module.css';

/** Keeps the number shown for a copy as the copy's own, so it stops following BrickEconomy. */
export function FreezeButton({ setId, copyId }: { setId: string; copyId: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className={classes.freeze}>
      <Button
        variant="default"
        size="compact-md"
        loading={pending}
        onClick={() =>
          start(async () => {
            const r = await freezeValueAction(setId, copyId);
            setError(r.error ?? null);
          })
        }
      >
        Freeze this value
      </Button>
      {error && (
        <span role="alert" className={classes.small}>
          {' '}
          {error}
        </span>
      )}
    </span>
  );
}
