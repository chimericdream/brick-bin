import { beforeEach, describe, expect, it } from 'vitest';

import type { DataContext } from './context';
import { createSet, listSetNumbers, trashSet } from './sets';
import { createWorld, type TestWorld } from './test-helpers';

let w: TestWorld;
beforeEach(async () => {
  w = await createWorld();
});

const add = (name: string, extra: { setNumber?: string; hiddenFromRestricted?: boolean } = {}) =>
  createSet(w.admin, { brandId: w.legoId, name, ...extra });

const names = async (ctx: DataContext) => (await listSetNumbers(ctx)).map((s) => s.name).toSorted();

describe('listSetNumbers', () => {
  it('lists numbered sets, leaving out unnumbered and trashed ones', async () => {
    await add('Titanic', { setNumber: '10294' });
    await add('No number');
    const gone = await add('Trashed', { setNumber: '1' });
    await trashSet(w.admin, gone.id);
    expect(await names(w.member)).toEqual(['Titanic']);
  });

  it('never shows a hidden set to a kid, or any set to another household', async () => {
    await add('Shown', { setNumber: '1' });
    await add('Secret Present', { setNumber: '2', hiddenFromRestricted: true });
    expect(await names(w.kid)).toEqual(['Shown']);
    expect(await names(w.other)).toEqual([]);
  });
});
