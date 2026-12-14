import { z } from 'zod';

import { requireAdminApi } from '@/server/catalog/http';
import { RunAlreadyRunningError } from '@/server/data/be-sync';
import { getBeConfig } from '@/server/brickeconomy/config';
import { startRefresh } from '@/server/brickeconomy/refresh';
import { makeApi } from '@/server/brickeconomy/run';

export const dynamic = 'force-dynamic';

const body = z.object({
  /** One set ("Refresh now"), or leave out for the stalest sets. */
  setId: z.uuid().optional(),
  /** At most this many lookups. */
  requested: z.number().int().min(1).max(100).optional(),
});

/** Starts a refresh of single-set values and answers 202 at once. */
export async function POST(req: Request) {
  const auth = await requireAdminApi();
  if ('response' in auth) return auth.response;
  const cfg = getBeConfig();
  if (!cfg)
    return Response.json(
      { error: 'BrickEconomy is not set up: no API key is configured.', code: 'not_configured' },
      { status: 400 },
    );
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success)
    return Response.json(
      { error: 'That request was not understood.', code: 'invalid' },
      { status: 400 },
    );
  try {
    const { setId, requested } = parsed.data;
    const runId = await startRefresh(
      auth.ctx,
      { api: makeApi(cfg) },
      { requested, setIds: setId ? [setId] : undefined },
    );
    return Response.json({ runId }, { status: 202 });
  } catch (e) {
    if (e instanceof RunAlreadyRunningError)
      return Response.json({ error: e.message, code: 'running' }, { status: 409 });
    console.error('BrickEconomy refresh could not start', e);
    return Response.json({ error: 'Something went wrong.', code: 'error' }, { status: 500 });
  }
}
