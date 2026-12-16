'use client';

import { useActionState, useState } from 'react';
import { Button, Checkbox, TextInput } from '@mantine/core';

import { Note } from '@/components/Note';
import ui from '@/components/ui/ui.module.css';
import { sortName } from '@/lib/sort-name';

import { updateLibrarySettingsAction } from '../actions';

const EXAMPLE = ['The Amazing Spider-Man', 'The Milky Way Galaxy', 'A Visit to the Zoo'];

/** Words as typed, for the preview only; the server parses and checks them on save. */
const previewWords = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((w) => w.trim().toLowerCase())
    .filter((w) => /^\p{L}+$/u.test(w));

export function LibraryForm({
  ignoreLeadingArticles,
  leadingArticles,
}: {
  ignoreLeadingArticles: boolean;
  leadingArticles: string;
}) {
  const [on, setOn] = useState(ignoreLeadingArticles);
  const [words, setWords] = useState(leadingArticles);
  const [state, formAction, pending] = useActionState(updateLibrarySettingsAction, {});

  const skipped = on ? previewWords(words) : [];
  return (
    <form action={formAction} className={`${ui.panel} ${ui.pad}`}>
      <div className={ui.panelHead}>
        <h2>Sorting names</h2>
      </div>
      {state.error && <Note variant="error">{state.error}</Note>}
      {state.ok && (
        <div role="status">
          <Note>Saved.</Note>
        </div>
      )}
      <Checkbox
        name="ignoreLeadingArticles"
        label="Ignore a leading “A”, “An” or “The” when sorting"
        description="Sets sort by the rest of the name, so “The Milky Way Galaxy” sorts with the M sets. Names still show in full."
        checked={on}
        onChange={(e) => setOn(e.currentTarget.checked)}
      />
      <TextInput
        name="leadingArticles"
        label="Words to ignore"
        description="Separate words with commas. Add other languages if you need them, such as “le, la, les”."
        value={words}
        onChange={(e) => setWords(e.currentTarget.value)}
        disabled={!on}
      />
      {on && (
        <p className={ui.small}>
          Preview: {EXAMPLE.map((n) => `${n} sorts as “${sortName(n, skipped)}”`).join('; ')}.
        </p>
      )}
      <div>
        <Button type="submit" loading={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}
