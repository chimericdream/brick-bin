import { describe, expect, it } from 'vitest';

import {
  addCopies,
  assertBaseUrl,
  BrickEconomyError,
  getSet,
  getUsage,
  isUncertainWrite,
  pullCollection,
  removeCopy,
  removeDetailLess,
  toCents,
  updateCondition,
  type BeConfig,
  type FetchLike,
} from './client';

/**
 * The responses below are invented: made-up sets and numbers that follow the documented field
 * names. Real BrickEconomy responses are never committed (their terms bar copying their data).
 */
const KEY = 'test-key-not-a-real-key';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function mock(...responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue = [...responses];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return next;
  };
  const cfg: BeConfig = {
    apiKey: KEY,
    baseUrl: 'https://www.brickeconomy.com/api/v1',
    userAgent: 'BrickBin/test (+https://brick-bin.app)',
    fetchImpl,
  };
  return { cfg, calls };
}

const bodyOf = (c: { init: RequestInit }) => JSON.parse(String(c.init.body));
const headersOf = (c: { init: RequestInit }) => c.init.headers as Record<string, string>;

describe('requests', () => {
  it('sends the key, accept and user-agent on every request, and a JSON body only on writes', async () => {
    const { cfg, calls } = mock(
      json({
        data: {
          quota: 100,
          used_today: 3,
          remaining: 97,
          resets_at: '2026-12-13T00:00:00Z',
          writes_enabled: true,
        },
      }),
      json({ data: { set_number: '10000-1', owned: 1, item_ids: [11] } }),
    );
    await getUsage(cfg);
    await addCopies(cfg, { setNumber: '10000-1', quantity: 1, condition: 'new' });
    expect(calls[0]!.url).toBe('https://www.brickeconomy.com/api/v1/usage');
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.body).toBeUndefined();
    for (const c of calls) {
      expect(headersOf(c)).toMatchObject({
        'x-apikey': KEY,
        accept: 'application/json',
        'user-agent': 'BrickBin/test (+https://brick-bin.app)',
      });
    }
    expect(headersOf(calls[1]!)['content-type']).toBe('application/json');
  });

  it('refuses a base URL that is not https, except for a local mock', () => {
    expect(() => assertBaseUrl('http://brickeconomy.example/api/v1')).toThrow(/https/);
    expect(() => assertBaseUrl('http://127.0.0.1:4010/api/v1')).not.toThrow();
    expect(() => assertBaseUrl('https://www.brickeconomy.com/api/v1')).not.toThrow();
  });

  it('turns a dropped connection into a network error that does not mention the key', async () => {
    const { cfg } = mock(new Error(`connect failed with ${KEY}`));
    const err = await getUsage(cfg).catch((e) => e);
    expect(err).toBeInstanceOf(BrickEconomyError);
    expect(err.kind).toBe('network');
    expect(String(err.message)).not.toContain(KEY);
  });
});

describe('getUsage', () => {
  it('reads the quota and whether writes are on', async () => {
    const { cfg } = mock(
      json({
        data: {
          quota: 100,
          used_today: 37,
          remaining: 63,
          resets_at: '2026-12-13T00:00:00Z',
          writes_enabled: false,
        },
      }),
    );
    expect(await getUsage(cfg)).toEqual({
      quota: 100,
      usedToday: 37,
      remaining: 63,
      resetsAt: new Date('2026-12-13T00:00:00Z'),
      writesEnabled: false,
    });
  });
});

describe('getSet', () => {
  it('converts dollars to cents and leaves out what BrickEconomy leaves out', async () => {
    const { cfg, calls } = mock(
      json({
        data: {
          set_number: '10000-1',
          name: 'Invented Castle',
          retired: false,
          retail_price_us: 849.99,
          current_value_new: 950.00,
          extra_field_we_ignore: { nested: true },
        },
      }),
    );
    expect(await getSet(cfg, '10000')).toEqual({
      setNumber: '10000-1',
      name: 'Invented Castle',
      retired: false,
      retiredDate: null,
      retailPriceUsCents: 84_999,
      valueNewCents: 95_000,
      valueUsedCents: null,
      valueUsedLowCents: null,
      valueUsedHighCents: null,
    });
    expect(calls[0]!.url).toBe('https://www.brickeconomy.com/api/v1/set/10000');
  });

  it('puts only the set number in the path, encoded', async () => {
    const { cfg, calls } = mock(json({ data: { set_number: 'A/B' } }));
    await getSet(cfg, 'A/B ?');
    expect(calls[0]!.url).toBe('https://www.brickeconomy.com/api/v1/set/A%2FB%20%3F');
  });

  it('reports an unknown number', async () => {
    const { cfg } = mock(json({ error: 'UnknownObject' }, 400));
    await expect(getSet(cfg, '99999-1')).rejects.toMatchObject({
      kind: 'unknown_object',
      status: 400,
      code: 'UnknownObject',
    });
  });
});

describe('pullCollection', () => {
  it('lists every copy, with and without details', async () => {
    const { cfg } = mock(
      json({
        data: {
          sets_count: 2,
          sets: [
            {
              set_number: '10000-1',
              item_id: 11,
              condition: 'used_complete',
              current_value: 700,
              retired: false,
            },
            { set_number: '10001-1', condition: 'new', current_value: 99.5 },
          ],
          periods: [],
        },
      }),
    );
    expect(await pullCollection(cfg)).toEqual([
      {
        itemId: 11,
        setNumber: '10000-1',
        condition: 'used_complete',
        valueCents: 70_000,
        retired: false,
      },
      { itemId: null, setNumber: '10001-1', condition: 'new', valueCents: 9_950, retired: null },
    ]);
  });

  it('treats the empty-collection 404 as an empty list', async () => {
    const { cfg } = mock(json({ error: 'UserNotActiveError' }, 404));
    expect(await pullCollection(cfg)).toEqual([]);
  });

  it('still fails on a real authentication problem', async () => {
    const { cfg } = mock(json({ error: 'WrongCredentialsError' }, 401));
    await expect(pullCollection(cfg)).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('writes', () => {
  it('adds copies with the condition and nothing else', async () => {
    const { cfg, calls } = mock(
      json({ data: { set_number: '10000-1', owned: 2, wanted: false, item_ids: [11, 12] } }),
    );
    const r = await addCopies(cfg, {
      setNumber: '10000-1',
      quantity: 2,
      condition: 'used_complete',
    });
    expect(r).toEqual({ setNumber: '10000-1', owned: 2, itemIds: [11, 12] });
    expect(bodyOf(calls[0]!)).toEqual({
      set_number: '10000-1',
      quantity: 2,
      condition: 'used_complete',
    });
  });

  it('updates a copy by its item id, sending only the condition', async () => {
    const { cfg, calls } = mock(
      json({ data: { set_number: '10000-1', owned: 1, item_ids: [11] } }),
    );
    await updateCondition(cfg, { setNumber: '10000-1', itemId: 11, condition: 'new' });
    expect(calls[0]!.url).toMatch(/\/collection\/sets\/update$/);
    expect(bodyOf(calls[0]!)).toEqual({ set_number: '10000-1', item_id: 11, condition: 'new' });
  });

  it('removes by item id, or by quantity for copies without details, never both', async () => {
    const { cfg, calls } = mock(
      json({ data: { set_number: '10000-1', owned: 0, item_ids: [] } }),
      json({ data: { set_number: '10000-1', owned: 0, item_ids: [] } }),
    );
    await removeCopy(cfg, { setNumber: '10000-1', itemId: 11 });
    await removeDetailLess(cfg, { setNumber: '10000-1', quantity: 2 });
    expect(bodyOf(calls[0]!)).toEqual({ set_number: '10000-1', item_id: 11 });
    expect(bodyOf(calls[1]!)).toEqual({ set_number: '10000-1', quantity: 2 });
  });

  it('refuses a bad quantity or condition before sending anything', async () => {
    const { cfg, calls } = mock();
    await expect(
      addCopies(cfg, { setNumber: 'x', quantity: 0, condition: 'new' }),
    ).rejects.toThrow();
    await expect(
      addCopies(cfg, { setNumber: 'x', quantity: 101, condition: 'new' }),
    ).rejects.toThrow();
    await expect(
      addCopies(cfg, { setNumber: 'x', quantity: 1, condition: 'mint' as never }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('treats a success that is not the expected shape as an unclear write', async () => {
    const { cfg } = mock(json({ data: { surprise: true } }));
    const err = await addCopies(cfg, { setNumber: '10000-1', quantity: 1, condition: 'new' }).catch(
      (e) => e,
    );
    expect(err.kind).toBe('unexpected');
    expect(isUncertainWrite(err)).toBe(true);
  });
});

const kindOf = async (status: number, body: unknown, headers: Record<string, string> = {}) => {
  const { cfg } = mock(json(body, status, headers));
  return getUsage(cfg).catch((e: BrickEconomyError) => e);
};

describe('errors', () => {
  it('tells the two 429s apart: the daily quota and the per-minute limit', async () => {
    expect(await kindOf(429, { error: 'QuotaExceededError' })).toMatchObject({
      kind: 'quota',
      retryAfterSeconds: null,
    });
    expect(
      await kindOf(429, { error: 'TooManyRequestsError' }, { 'retry-after': '60' }),
    ).toMatchObject({
      kind: 'rate',
      retryAfterSeconds: 60,
    });
    expect(await kindOf(429, { error: 'TooManyRequestsError' })).toMatchObject({
      retryAfterSeconds: 60,
    });
  });

  it('classifies the rest', async () => {
    expect(await kindOf(401, { error: 'WrongCredentialsError' })).toMatchObject({ kind: 'auth' });
    expect(await kindOf(403, { error: 'ForbiddenError' })).toMatchObject({ kind: 'forbidden' });
    expect(await kindOf(409, { error: 'ConflictError', message: 'nope' })).toMatchObject({
      kind: 'conflict',
    });
    expect(await kindOf(400, { error: 'InvalidArgumentError' })).toMatchObject({ kind: 'invalid' });
    expect(await kindOf(400, { error: 'GeneralError' })).toMatchObject({ kind: 'general' });
    expect(await kindOf(503, {})).toMatchObject({ kind: 'server' });
    expect(await kindOf(418, { error: 'Teapot' })).toMatchObject({ kind: 'other' });
  });

  it('flags only the unclear failures as uncertain writes', async () => {
    expect(isUncertainWrite(await kindOf(500, {}))).toBe(true);
    expect(isUncertainWrite(await kindOf(400, { error: 'GeneralError' }))).toBe(true);
    expect(isUncertainWrite(await kindOf(400, { error: 'UnknownObject' }))).toBe(false);
    expect(isUncertainWrite(await kindOf(403, { error: 'ForbiddenError' }))).toBe(false);
    expect(isUncertainWrite(new Error('plain'))).toBe(false);
  });
});

describe('toCents', () => {
  it('rounds decimal dollars to whole cents', () => {
    expect(toCents(604.61)).toBe(60_461);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(849.99)).toBe(84_999);
  });
});
