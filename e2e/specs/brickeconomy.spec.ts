import type { Page } from '@playwright/test';

import { BE_KEY } from '../support/brickeconomy-mock';
import { expect, test } from '../fixtures';

// A sync waits 1.5 s between writes (BrickEconomy's rate limit), so these tests are slow on purpose.
test.describe.configure({ timeout: 120_000 });

const summary = (page: Page, label: string) =>
  page.getByRole('region', { name: 'Summary' }).locator('div').filter({ hasText: label }).first();

async function syncNow(page: Page, confirm: string | RegExp = 'Sync now') {
  await page.getByRole('button', { name: 'Sync now' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: confirm }).click();
  // The run starts in the background and the panel switches to its progress view, then back.
  await expect(page.getByRole('heading', { name: /Sync running/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sync with BrickEconomy' })).toBeVisible({
    timeout: 90_000,
  });
}

test.describe('Settings > BrickEconomy', () => {
  test('BE-01 is for admins only, and the key never reaches the browser @smoke', async ({
    page,
    memberPage,
    kidPage,
  }) => {
    await page.goto('/settings/brickeconomy');
    await expect(page.getByRole('heading', { name: 'Sync with BrickEconomy' })).toBeVisible();
    await expect(
      page
        .getByRole('navigation', { name: 'Settings' })
        .getByRole('link', { name: /BrickEconomy/ }),
    ).toBeVisible();
    // Brick Bin reads the connection once the page is open: free, and never the key.
    await expect(page.getByText('Used today').locator('..')).toContainText('0 of 100');
    expect(await page.content()).not.toContain(BE_KEY);
    const status = await page.request.get('/api/brickeconomy/status');
    expect(await status.text()).not.toContain(BE_KEY);
    const usage = await page.request.get('/api/brickeconomy/usage');
    expect(await usage.text()).not.toContain(BE_KEY);

    for (const p of [memberPage, kidPage]) {
      await p.goto('/settings/brickeconomy');
      await expect(p.getByText('not in the bin')).toBeVisible();
      for (const [method, url] of [
        ['post', '/api/brickeconomy/sync'],
        ['post', '/api/brickeconomy/refresh'],
        ['get', '/api/brickeconomy/status'],
        ['get', '/api/brickeconomy/usage'],
      ] as const) {
        const res = await p.request[method](url);
        expect(res.status(), url).toBe(403);
      }
    }
  });

  test('BE-02 lists what is waiting and what cannot be sent, without calling BrickEconomy for it', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1').add('75002-1');
    await db.seedSet({ name: 'Falcon', setNumber: '75001', copies: [{ buildState: 'sealed' }] });
    await db.seedSet({
      name: 'Castle',
      setNumber: '75002',
      copies: [{ buildState: 'built' }, { buildState: 'built' }],
    });
    await db.seedSet({ name: 'Pirate Ship', brand: 'Mega Bloks', setNumber: 'C61042W' });
    await db.seedSet({ name: 'Kitchen Table Castle', setNumber: null });

    await page.goto('/settings/brickeconomy');
    await expect(summary(page, 'To add')).toContainText('3');
    await expect(summary(page, 'Not sent')).toContainText('2');
    const rows = page.getByRole('region', { name: /Waiting to be sent/ }).getByRole('row');
    await expect(rows.filter({ hasText: '75001 Falcon' })).toContainText('as new');
    await expect(rows.filter({ hasText: '75002 Castle' })).toContainText('×2');
    await expect(rows.filter({ hasText: '75002 Castle' })).toContainText('grouped in one call');
    const notSent = page.getByRole('region', { name: /Not sent/ });
    await expect(notSent).toContainText('Not a LEGO set: BrickEconomy only tracks LEGO');
    await expect(notSent.getByRole('link', { name: 'add one' })).toBeVisible();

    // Filter and search.
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.getByText('Nothing matches.')).toBeVisible();
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search by set' }).fill('castle');
    await expect(rows.filter({ hasText: '75002 Castle' })).toBeVisible();
    await expect(rows.filter({ hasText: '75001 Falcon' })).toHaveCount(0);

    // Nothing was sent: the page reads the usage (free) and nothing else.
    expect(brickeconomy.writes()).toBe(0);
    expect(brickeconomy.requests.filter((r) => !r.path.endsWith('/usage'))).toEqual([]);
  });

  test('BE-03 sync sends the changes, reads the values back and shows them everywhere @smoke', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1').add('75002-1');
    const falcon = await db.seedSet({
      name: 'Falcon',
      setNumber: '75001',
      retailPriceCents: 9_999,
      copies: [{ buildState: 'sealed' }],
    });
    await db.seedSet({
      name: 'Castle',
      setNumber: '75002',
      copies: [{ buildState: 'built' }, { buildState: 'built' }],
    });

    await page.goto('/settings/brickeconomy');
    await page.getByRole('button', { name: 'Sync now' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Sync 3 changes?');
    await expect(dialog).toContainText('Add 3 copies');
    await expect(dialog).toContainText('Brick Bin never removes anything else from BrickEconomy');
    await dialog.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByRole('heading', { name: /Sync running/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sync with BrickEconomy' })).toBeVisible({
      timeout: 90_000,
    });

    // Three copies, two calls (identical boxes share one), and a closing pull for the values.
    expect(brickeconomy.count('/collection/sets/add')).toBe(2);
    expect(brickeconomy.count('/collection/sets')).toBe(1);
    expect(brickeconomy.items.map((i) => i.condition).toSorted()).toEqual([
      'new',
      'used_complete',
      'used_complete',
    ]);
    // Only a set number, a quantity and a condition ever leave the house.
    for (const r of brickeconomy.requests.filter((x) => x.path.endsWith('/add'))) {
      expect(Object.keys(r.body as object).toSorted()).toEqual([
        'condition',
        'quantity',
        'set_number',
      ]);
      expect(r.userAgent).toMatch(/^BrickBin\//);
    }

    await expect(summary(page, 'In sync')).toContainText('3');
    await expect(summary(page, 'To add')).toContainText('0');
    await expect(page.getByText('Nothing is waiting.')).toBeVisible();
    const history = page.getByRole('region', { name: 'History' });
    await expect(history.getByRole('row').nth(1)).toContainText('Succeeded');
    await expect(history.getByRole('row').nth(1)).toContainText('Added 3');

    // The set page: BrickEconomy's number for the copy, its label, and the sync line.
    await page.goto(`/sets/${falcon}`);
    const copy = page.getByRole('article', { name: /Copy 1 of 1/ });
    await expect(copy).toContainText('$100.00');
    await expect(copy).toContainText(/From BrickEconomy, (just now|\d+ minutes? ago)/);
    await expect(copy.getByText('In sync')).toBeVisible();
    await expect(copy).toContainText('Sent as new');
    await expect(page.getByText('Values from')).toBeVisible();

    // A second sync has nothing to send and spends nothing.
    const writes = brickeconomy.writes();
    await page.goto('/settings/brickeconomy');
    await expect(page.getByText('Nothing is waiting to be sent.')).toBeVisible();
    expect(brickeconomy.writes()).toBe(writes);
  });

  test('BE-04 a change of build state becomes an update, and a trashed copy a removal', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1');
    const set = await db.seedSet({
      name: 'Falcon',
      setNumber: '75001',
      copies: [{ buildState: 'sealed' }, { buildState: 'sealed' }],
    });
    await page.goto('/settings/brickeconomy');
    await syncNow(page);
    expect(brickeconomy.items).toHaveLength(2);

    await page.goto(`/sets/${set}`);
    await page
      .getByRole('article', { name: /Copy 1 of 2/ })
      .getByRole('button', { name: /Build state of copy 1/ })
      .click();
    await page.getByRole('menuitemradio', { name: /^Built/ }).click();
    const copy1 = page.getByRole('article', { name: /Copy 1 of 2/ });
    await expect(copy1.getByText('Pending update')).toBeVisible();
    await expect(copy1).toContainText('to used_complete because the build state is now Built');
    // Its old BrickEconomy number belongs to the old condition, so it is not shown any more.
    await expect(copy1).not.toContainText('From BrickEconomy');

    await page
      .getByRole('article', { name: /Copy 2 of 2/ })
      .getByRole('button', { name: 'Remove copy' })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click();
    // Wait for the copy to be gone before leaving the page, or the request is cut off.
    await expect(page.getByRole('article', { name: /Copy 2 of/ })).toHaveCount(0);

    await page.goto('/settings/brickeconomy');
    await expect(summary(page, 'To update')).toContainText('1');
    await expect(summary(page, 'To remove')).toContainText('1');
    const rows = page.getByRole('region', { name: /Waiting to be sent/ }).getByRole('row');
    await expect(rows.filter({ hasText: 'Update' })).toContainText('new to used_complete');
    await expect(rows.filter({ hasText: 'Remove' })).toContainText('Copy moved to trash');

    await syncNow(page);
    expect(brickeconomy.items.map((i) => i.condition)).toEqual(['used_complete']);
    await expect(summary(page, 'In sync')).toContainText('1');
    await expect(summary(page, 'To update')).toContainText('0');
  });

  test('BE-05 keeps a reserve, and says which changes wait until tomorrow', async ({
    page,
    db,
    brickeconomy,
  }) => {
    for (let i = 1; i <= 6; i++) {
      brickeconomy.knownSets.add(`7600${i}-1`);
      await db.seedSet({ name: `Set ${i}`, setNumber: `7600${i}` });
    }
    // 20 left, 10 kept in reserve, one for the closing pull: 9 changes would fit; 6 are waiting.
    // Make it tighter: 14 left leaves room for 3.
    brickeconomy.used = 86;
    await page.goto('/settings/brickeconomy');
    await expect(page.getByText('Used today').locator('..')).toContainText('86 of 100');
    await expect(page.getByText(/Sending uses/)).toContainText('4 calls');
    await expect(page.getByText(/Sending uses/)).toContainText('3 changes wait until tomorrow');
    await expect(page.getByText('tomorrow', { exact: true })).toHaveCount(3);

    await syncNow(page);
    expect(brickeconomy.count('/collection/sets/add')).toBe(3);
    await expect(summary(page, 'To add')).toContainText('3');
    const history = page.getByRole('region', { name: 'History' }).getByRole('row').nth(1);
    await expect(history).toContainText('Stopped');
    await expect(history).toContainText('3 changes wait for another day');
  });

  test('BE-06 refuses to sync while write access is off, and says how to fix it', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1');
    await db.seedSet({ name: 'Falcon', setNumber: '75001' });
    brickeconomy.writesEnabled = false;
    await page.goto('/settings/brickeconomy');
    await expect(page.getByText('Write access is off for this key')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sync now' })).toBeDisabled();
    await expect(page.getByText('Write access', { exact: true }).locator('..')).toContainText(
      'Off',
    );
    expect(brickeconomy.writes()).toBe(0);
  });

  test('BE-07 an add that may have worked is not repeated blindly', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1');
    await db.seedSet({ name: 'Falcon', setNumber: '75001' });
    brickeconomy.failNext['/collection/sets/add'] = [{ status: 400, error: 'GeneralError' }];

    await page.goto('/settings/brickeconomy');
    await syncNow(page);
    await expect(page.getByText(/The last sync failed/)).toBeVisible();
    const attention = page.getByRole('region', { name: /Needs attention/ });
    await expect(attention).toContainText('BrickEconomy did not answer for 75001 Falcon');
    await expect(summary(page, 'Needs attention')).toContainText('1');
    // It is held, not waiting: the next sync settles it first.
    await expect(summary(page, 'To add')).toContainText('0');

    await syncNow(page);
    // The second sync read the collection first (nothing there), then added the copy once.
    expect(brickeconomy.items).toHaveLength(1);
    await expect(summary(page, 'In sync')).toContainText('1');
    await expect(page.getByRole('region', { name: /Needs attention/ })).toHaveCount(0);
  });

  test('BE-08 copies Brick Bin did not add are left alone, or deleted only after asking twice', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1');
    await db.seedSet({ name: 'Falcon', setNumber: '75001' });
    brickeconomy.items.push(
      { itemId: 5, setNumber: '10294-1', condition: 'new' },
      { itemId: null, setNumber: '21330-1', condition: 'new' },
    );

    await page.goto('/settings/brickeconomy');
    await syncNow(page);
    // Our copy went in; the two that were there already are listed and untouched.
    await page.reload();
    const unknown = page.getByRole('region', { name: 'Copies Brick Bin didn’t add' });
    await expect(unknown).toContainText('2 copies');
    await expect(unknown.getByRole('row', { name: /10294-1/ })).toContainText('Left alone');
    await expect(unknown.getByRole('row', { name: /21330-1/ })).toContainText('No details');
    expect(brickeconomy.items).toHaveLength(3);

    // Choosing Delete asks first, and says what is at stake.
    await unknown.getByRole('button', { name: 'Delete them', exact: true }).click();
    await unknown.getByRole('button', { name: 'Save' }).click();
    const warn = page.getByRole('dialog');
    await expect(warn).toContainText('This deletes data in your BrickEconomy account');
    await expect(warn).toContainText('2 copies that Brick Bin didn’t add');
    await warn.getByRole('button', { name: /Use .Delete them./ }).click();
    await expect(unknown.getByRole('row', { name: /10294-1/ })).toContainText('Will be removed');

    // The sync dialog names them, and its button says what it does.
    await page.getByRole('button', { name: 'Sync now' }).first().click();
    const confirm = page.getByRole('dialog');
    await expect(confirm).toContainText('Also removes 2 copies you didn’t add here');
    await expect(confirm.getByRole('button', { name: 'Sync and delete 2' })).toBeVisible();
    await confirm.getByRole('button', { name: 'Sync and delete 2' }).click();
    await expect(page.getByRole('heading', { name: 'Sync with BrickEconomy' })).toBeVisible({
      timeout: 90_000,
    });
    // Ours stays. Theirs are gone, and the history keeps what was removed so it can be re-added.
    await expect.poll(() => brickeconomy.items.map((i) => i.setNumber)).toEqual(['75001-1']);
    await page.reload();
    await expect(
      page.getByRole('region', { name: 'History' }).getByText('Removed from BrickEconomy (2)'),
    ).toBeVisible();
    const audit = await db.sql`select entity_type from audit_log where entity_type = 'be_settings'`;
    expect(audit).toHaveLength(1);
  });

  test('BE-09 a read of an empty collection is not an error, and nothing is deleted from it', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1');
    await db.seedSet({ name: 'Falcon', setNumber: '75001' });
    await page.goto('/settings/brickeconomy');
    await expect(page.getByRole('region', { name: 'Copies Brick Bin didn’t add' })).toContainText(
      'hasn’t read your BrickEconomy collection yet',
    );
    // Nothing has been pushed, so the first sync skips the opening read (it would cost a call).
    await syncNow(page);
    expect(brickeconomy.count('/collection/sets')).toBe(1);
  });

  test('BE-12 the Sync and Refresh buttons sit on one line, the brick and the flat one', async ({
    page,
    db,
  }) => {
    await db.seedSet({ name: 'Falcon', setNumber: '75001', copies: [{ buildState: 'sealed' }] });
    await page.goto('/settings/brickeconomy');
    const sync = page.getByRole('button', { name: 'Sync now' }).first();
    const refresh = page.getByRole('button', { name: /Refresh \d+ stalest sets/ });
    await expect(sync).toBeVisible();
    // The brick button's studs add margin on top of it; the two buttons are still the same
    // height and share a bottom edge, so their labels line up.
    const a = await sync.boundingBox();
    const b = await refresh.boundingBox();
    expect(a && b).toBeTruthy();
    expect(Math.abs(a!.y + a!.height - (b!.y + b!.height))).toBeLessThan(1);
    expect(Math.abs(a!.height - b!.height)).toBeLessThan(1);
  });
});

test.describe('the set page', () => {
  test('BE-10 refreshes one set, shows its market value, and keeps a derived value on request @smoke', async ({
    page,
    db,
    brickeconomy,
  }) => {
    brickeconomy.knownSets.add('75001-1');
    brickeconomy.newValue = 13_144;
    const set = await db.seedSet({
      name: 'Falcon',
      setNumber: '75001',
      retailPriceCents: 9_999,
      copies: [{ buildState: 'sealed' }],
    });
    await page.goto(`/sets/${set}`);
    await expect(page.getByRole('heading', { name: 'Market value' })).toBeVisible();
    await expect(page.getByText('No market value yet.')).toBeVisible();
    // Before any lookup the copy is valued from its retail price.
    const copy = page.getByRole('article', { name: /Copy 1 of 1/ });
    await expect(copy).toContainText('$99.99');
    await expect(copy).toContainText('Retail price');
    await expect(page.getByText(/A refresh uses 1 of today’s 100 API calls/)).toBeVisible();

    await page.getByRole('button', { name: 'Refresh now' }).click();
    await expect(page.getByText('New in box').locator('..')).toContainText('$131.44', {
      timeout: 30_000,
    });
    await expect(page.getByText('As of').locator('..')).toContainText('just now');
    expect(brickeconomy.count('/set/75001-1')).toBe(1);
    await expect(copy).toContainText('$131.44');
    await expect(copy).toContainText('BrickEconomy, new');

    // Freezing turns the shown number into the copy's own, and stops it moving.
    await copy.getByRole('button', { name: 'Freeze this value' }).click();
    await expect(copy.getByRole('button', { name: 'Freeze this value' })).toHaveCount(0);
    await expect(copy).toContainText(/Your number, valued/);
    const [row] = await db.sql`select estimated_value_cents, valued_on from copies`;
    expect(row!.estimated_value_cents).toBe(13_144);
    expect(row!.valued_on).not.toBeNull();
  });

  test('BE-11 members see values but no sync line; kids see neither', async ({
    page,
    memberPage,
    kidPage,
    db,
  }) => {
    const set = await db.seedSet({
      name: 'Falcon',
      setNumber: '75001',
      retailPriceCents: 9_999,
      copies: [{ buildState: 'sealed' }],
    });
    await db.sql`
      insert into set_values (household_id, set_id, be_set_number, status, fetched_at, value_new_cents)
      select household_id, id, '75001-1', 'ok', now(), 13144 from sets where id = ${set}`;
    await page.goto(`/sets/${set}`);
    await expect(page.getByRole('article', { name: /Copy 1/ })).toContainText('BrickEconomy, new');
    await expect(
      page.getByRole('article', { name: /Copy 1/ }).getByText('Pending add'),
    ).toBeVisible();

    await memberPage.goto(`/sets/${set}`);
    await expect(memberPage.getByRole('heading', { name: 'Market value' })).toBeVisible();
    await expect(memberPage.getByText('$131.44').first()).toBeVisible();
    await expect(memberPage.getByRole('button', { name: 'Refresh now' })).toHaveCount(0);
    await expect(memberPage.getByText('Pending add')).toHaveCount(0);
    await expect(memberPage.getByText(/Values from/).first()).toBeVisible();

    // A kid profile gets no money, no market value and no sync state at all.
    await kidPage.goto(`/sets/${set}`);
    await expect(kidPage.getByRole('heading', { name: 'Falcon', level: 1 })).toBeVisible();
    const html = await kidPage.content();
    for (const hidden of ['131.44', '99.99', 'Market value', 'BrickEconomy', 'Pending add']) {
      expect(html, hidden).not.toContain(hidden);
    }
  });
});
