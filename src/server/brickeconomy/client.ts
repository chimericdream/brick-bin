import { z } from 'zod';

import { isBeCondition, type BeCondition } from './condition';
import { REQUEST_TIMEOUT_MS } from './constants';
import type { PulledCopy } from './plan';

/**
 * A small client for the BrickEconomy API v1 (docs/BRICKECONOMY_PLAN.md section 1). It makes one
 * request per call and never retries: the callers decide what a failure means, because a repeated
 * write could create a duplicate. Every field BrickEconomy might leave out is optional here.
 */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface BeConfig {
  apiKey: string;
  /** `https://www.brickeconomy.com/api/v1` unless a test points it at a mock. */
  baseUrl: string;
  userAgent: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export type BeErrorKind =
  /** `429 QuotaExceededError`: the day's 100 calls are used up. */
  | 'quota'
  /** `429 TooManyRequestsError`: too fast; wait `retryAfterSeconds`. Does not cost quota. */
  | 'rate'
  /** A missing or wrong key, or an inactive account. */
  | 'auth'
  /** `403`: write access is off for the key. */
  | 'forbidden'
  /** `400 UnknownObject`: BrickEconomy does not know that number. */
  | 'unknown_object'
  /** `404 UserNotActiveError` on a collection read: the collection is empty. */
  | 'empty_collection'
  | 'conflict'
  | 'invalid'
  /** `400 GeneralError`: "part of the change may have been made". */
  | 'general'
  | 'server'
  /** No answer: a timeout or a dropped connection. */
  | 'network'
  /** A success response that was not the shape we expect. */
  | 'unexpected'
  | 'other';

export class BrickEconomyError extends Error {
  constructor(
    public kind: BeErrorKind,
    public status: number | null,
    /** BrickEconomy's error code, e.g. `UnknownObject`, when it sent one. */
    public code: string | null,
    message: string,
    public retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'BrickEconomyError';
  }
}

/**
 * True when a write may or may not have happened, so it must not be retried blindly: the next run
 * pulls the collection first and settles it (`settleUncertain`).
 */
export const isUncertainWrite = (e: unknown): boolean =>
  e instanceof BrickEconomyError &&
  (e.kind === 'server' || e.kind === 'network' || e.kind === 'general' || e.kind === 'unexpected');

/** Decimal dollars from BrickEconomy to whole cents. */
export const toCents = (dollars: number): number => Math.round(dollars * 100);

const cents = (v: number | undefined): number | null => (v === undefined ? null : toCents(v));

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

const usageSchema = z.object({
  data: z.object({
    quota: z.number(),
    used_today: z.number(),
    remaining: z.number(),
    resets_at: z.string(),
    writes_enabled: z.boolean(),
  }),
});

const setSchema = z.object({
  data: z.object({
    set_number: z.string(),
    name: z.string().optional(),
    retired: z.boolean().optional(),
    retired_date: z.string().optional(),
    retail_price_us: z.number().optional(),
    current_value_new: z.number().optional(),
    current_value_used: z.number().optional(),
    current_value_used_low: z.number().optional(),
    current_value_used_high: z.number().optional(),
  }),
});

const pullSchema = z.object({
  data: z.object({
    sets: z
      .array(
        z.object({
          set_number: z.string(),
          item_id: z.number().optional(),
          condition: z.string().optional(),
          current_value: z.number().optional(),
          retired: z.boolean().optional(),
        }),
      )
      .default([]),
  }),
});

const writeSchema = z.object({
  data: z.object({
    set_number: z.string(),
    owned: z.number(),
    item_ids: z.array(z.number()).default([]),
  }),
});

export interface Usage {
  quota: number;
  usedToday: number;
  remaining: number;
  resetsAt: Date;
  writesEnabled: boolean;
}

export interface SetValues {
  setNumber: string;
  name: string | null;
  retired: boolean | null;
  retiredDate: string | null;
  retailPriceUsCents: number | null;
  valueNewCents: number | null;
  valueUsedCents: number | null;
  valueUsedLowCents: number | null;
  valueUsedHighCents: number | null;
}

export interface WriteResult {
  setNumber: string;
  /** Copies of this set in the account after the change. */
  owned: number;
  itemIds: number[];
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** `https` always; plain `http` only for a loopback mock in tests. */
export function assertBaseUrl(raw: string): URL {
  const u = new URL(raw);
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
    throw new Error('BRICKECONOMY_BASE_URL must be https (http is allowed only for localhost).');
  }
  return u;
}

function classify(status: number, code: string | null): { kind: BeErrorKind; message: string } {
  const m = (kind: BeErrorKind, message: string) => ({ kind, message });
  if (status === 429 && code === 'QuotaExceededError')
    return m('quota', "BrickEconomy's daily limit of calls is used up; it resets at 00:00 UTC.");
  if (status === 429) return m('rate', 'BrickEconomy asked us to slow down.');
  if (status === 401) return m('auth', 'BrickEconomy did not accept the API key.');
  if (status === 403) return m('forbidden', 'Write access is switched off for this API key.');
  if (status === 404 && code === 'UserNotActiveError')
    return m('empty_collection', 'The BrickEconomy collection is empty.');
  if (status === 400 && code === 'UnknownObject')
    return m('unknown_object', 'BrickEconomy does not know that set number.');
  if (status === 400 && code === 'GeneralError')
    return m(
      'general',
      'BrickEconomy could not complete the request; part of it may have been made.',
    );
  if (status === 400) return m('invalid', `BrickEconomy rejected the request (${code ?? status}).`);
  if (status === 409) return m('conflict', 'BrickEconomy could not change that item as it is.');
  if (status >= 500) return m('server', `BrickEconomy had a server error (${status}).`);
  return m('other', `BrickEconomy answered ${status}${code ? ` (${code})` : ''}.`);
}

async function request(
  cfg: BeConfig,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const base = assertBaseUrl(cfg.baseUrl);
  const url = `${base.origin}${base.pathname.replace(/\/$/, '')}${path}`;
  const doFetch: FetchLike = cfg.fetchImpl ?? ((u, i) => fetch(u, i));
  let res: Response;
  try {
    res = await doFetch(url, {
      method,
      headers: {
        'x-apikey': cfg.apiKey,
        accept: 'application/json',
        'user-agent': cfg.userAgent,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(cfg.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
  } catch {
    // The message deliberately leaves out the request: it carries the API key.
    throw new BrickEconomyError('network', null, null, 'BrickEconomy did not answer.');
  }

  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (res.ok) return json;

  const code =
    json && typeof json === 'object' && 'error' in json && typeof json.error === 'string'
      ? json.error
      : null;
  const { kind, message } = classify(res.status, code);
  const retry = Number(res.headers.get('retry-after'));
  throw new BrickEconomyError(
    kind,
    res.status,
    code,
    message,
    kind === 'rate' ? (Number.isFinite(retry) && retry > 0 ? retry : 60) : null,
  );
}

function parse<T>(schema: z.ZodType<T>, json: unknown): T {
  const r = schema.safeParse(json);
  if (!r.success)
    throw new BrickEconomyError(
      'unexpected',
      200,
      null,
      'BrickEconomy sent an unexpected response.',
    );
  return r.data;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/** Free: it never counts toward the quota, even when the quota is used up. */
export async function getUsage(cfg: BeConfig): Promise<Usage> {
  const { data } = parse(usageSchema, await request(cfg, 'GET', '/usage'));
  return {
    quota: data.quota,
    usedToday: data.used_today,
    remaining: data.remaining,
    resetsAt: new Date(data.resets_at),
    writesEnabled: data.writes_enabled,
  };
}

/** One set's values. Costs a call, including when BrickEconomy does not know the number. */
export async function getSet(cfg: BeConfig, setNumber: string): Promise<SetValues> {
  const { data: d } = parse(
    setSchema,
    await request(cfg, 'GET', `/set/${encodeURIComponent(setNumber)}`),
  );
  return {
    setNumber: d.set_number,
    name: d.name ?? null,
    retired: d.retired ?? null,
    retiredDate: d.retired_date ?? null,
    retailPriceUsCents: cents(d.retail_price_us),
    valueNewCents: cents(d.current_value_new),
    valueUsedCents: cents(d.current_value_used),
    valueUsedLowCents: cents(d.current_value_used_low),
    valueUsedHighCents: cents(d.current_value_used_high),
  };
}

/** The whole collection, one entry per copy. An empty collection is an empty list, not an error. */
export async function pullCollection(cfg: BeConfig): Promise<PulledCopy[]> {
  let json: unknown;
  try {
    json = await request(cfg, 'GET', '/collection/sets');
  } catch (e) {
    if (e instanceof BrickEconomyError && e.kind === 'empty_collection') return [];
    throw e;
  }
  return parse(pullSchema, json).data.sets.map((s) => ({
    itemId: s.item_id ?? null,
    setNumber: s.set_number,
    condition: s.condition ?? null,
    valueCents: s.current_value === undefined ? null : toCents(s.current_value),
    retired: s.retired ?? null,
  }));
}

const writeResult = (json: unknown): WriteResult => {
  const { data } = parse(writeSchema, json);
  return { setNumber: data.set_number, owned: data.owned, itemIds: data.item_ids };
};

/**
 * Adds `quantity` copies of a set, each with the condition and nothing else. Returns one item id
 * per copy. Never send price, dates, notes or a named collection (docs/BRICKECONOMY_PLAN.md 2.2).
 */
export async function addCopies(
  cfg: BeConfig,
  input: { setNumber: string; quantity: number; condition: BeCondition },
): Promise<WriteResult> {
  if (!isBeCondition(input.condition))
    throw new Error(`Not a BrickEconomy condition: ${input.condition}`);
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 100)
    throw new Error('Quantity must be a whole number from 1 to 100.');
  return writeResult(
    await request(cfg, 'POST', '/collection/sets/add', {
      set_number: input.setNumber,
      quantity: input.quantity,
      condition: input.condition,
    }),
  );
}

export async function updateCondition(
  cfg: BeConfig,
  input: { setNumber: string; itemId: number; condition: BeCondition },
): Promise<WriteResult> {
  return writeResult(
    await request(cfg, 'POST', '/collection/sets/update', {
      set_number: input.setNumber,
      item_id: input.itemId,
      condition: input.condition,
    }),
  );
}

/** Removes one copy, by the id BrickEconomy gave it. */
export async function removeCopy(
  cfg: BeConfig,
  input: { setNumber: string; itemId: number },
): Promise<WriteResult> {
  return writeResult(
    await request(cfg, 'POST', '/collection/sets/remove', {
      set_number: input.setNumber,
      item_id: input.itemId,
    }),
  );
}

/** Removes `quantity` copies that have no details. Copies with details are never touched. */
export async function removeDetailLess(
  cfg: BeConfig,
  input: { setNumber: string; quantity: number },
): Promise<WriteResult> {
  return writeResult(
    await request(cfg, 'POST', '/collection/sets/remove', {
      set_number: input.setNumber,
      quantity: input.quantity,
    }),
  );
}
