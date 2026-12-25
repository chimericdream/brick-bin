import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { historyFor } from '../data/audit';
import { createBrand } from '../data/brands';
import { createSet, getSet, setCoverImage, updateSetFields } from '../data/sets';
import { createWorld, type TestWorld } from '../data/test-helpers';
import { createTheme } from '../data/themes';
import { rbSets, sets } from '../db/schema';
import { readStored } from '../storage';
import type { FetchLike } from './net';
import { applyResync, previewResync } from './resync';
import { TINY_PNG } from './test-zip';

vi.mock('server-only', () => ({}));

let w: TestWorld;
let dir: string;
let id: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bb-resync-'));
  vi.stubEnv('DATA_DIR', dir);
  w = await createWorld();
  await w.db.insert(rbSets).values({
    setNum: '10294-1',
    name: 'Titanic',
    year: 2021,
    numParts: 9090,
    imgUrl: 'https://cdn.rebrickable.com/media/sets/10294-1.jpg',
  });
  const duplo = await createBrand(w.admin, { name: 'Duplo' });
  id = (
    await createSet(w.admin, {
      brandId: duplo.id,
      setNumber: '10294',
      name: 'Big ship',
      notes: 'keep me',
      rbSetNum: '10294-1',
    })
  ).id;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const png: FetchLike = async () => new Response(new Uint8Array(TINY_PNG));

describe('re-sync', () => {
  it('works for a linked set of another brand and writes only the chosen fields', async () => {
    expect((await previewResync(w.admin, id))?.setNum).toBe('10294-1');
    await applyResync(w.admin, id, ['name', 'year']);
    expect((await getSet(w.admin, id))!.set).toMatchObject({
      name: 'Titanic',
      year: 2021,
      pieceCount: null,
      notes: 'keep me',
    });
    const [latest] = await historyFor(w.admin, 'set', id);
    expect(latest!.changes).toEqual({ name: ['Big ship', 'Titanic'], year: [null, 2021] });
  });

  it('keeps a cover uploaded while the catalog one was downloading', async () => {
    const result = await applyResync(
      w.admin,
      id,
      ['cover'],
      {},
      {
        fetchImpl: async (u, i) => {
          await setCoverImage(w.admin, id, 'covers/mine.png');
          return png(u, i);
        },
      },
    );
    expect(result).toEqual({ applied: [], coverFailed: false });
    const [row] = await w.db.select().from(sets).where(eq(sets.id, id));
    expect(row!.coverImage).toBe('covers/mine.png');
  });

  it('replaces a cover only when told to', async () => {
    await setCoverImage(w.admin, id, 'covers/mine.png');
    const result = await applyResync(
      w.admin,
      id,
      ['cover'],
      { replaceCover: true },
      { fetchImpl: png },
    );
    expect(result.applied).toEqual(['cover']);
    const [row] = await w.db.select().from(sets).where(eq(sets.id, id));
    expect(await readStored(row!.coverImage!)).not.toBeNull();
  });

  it('refuses another household, a kid profile and a theme that is not ours', async () => {
    await expect(updateSetFields(w.other, id, { name: 'Theirs' })).rejects.toThrow(/not found/);
    await expect(updateSetFields(w.kid, id, { name: 'Mine' })).rejects.toThrow();
    const theme = await createTheme(w.other, { name: 'Space' });
    await expect(updateSetFields(w.admin, id, { themeId: theme.id })).rejects.toThrow(
      /Unknown theme/,
    );
  });
});
