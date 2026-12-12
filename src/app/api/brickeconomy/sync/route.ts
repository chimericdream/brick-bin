import { requireAdminApi } from '@/server/catalog/http';
import { RunAlreadyRunningError } from '@/server/data/be-sync';
import { getBeConfig } from '@/server/brickeconomy/config';
import { makeApi, startSync } from '@/server/brickeconomy/run';

export const dynamic = 'force-dynamic';

/** Starts a sync and answers 202 at once; progress is read from `/api/brickeconomy/status`. */
export async function POST() {
  const auth = await requireAdminApi();
  if ('response' in auth) return auth.response;
  const cfg = getBeConfig();
  if (!cfg)
    return Response.json(
      { error: 'BrickEconomy is not set up: no API key is configured.', code: 'not_configured' },
      { status: 400 },
    );
  try {
    const runId = await startSync(auth.ctx, { api: makeApi(cfg) });
    return Response.json({ runId }, { status: 202 });
  } catch (e) {
    if (e instanceof RunAlreadyRunningError)
      return Response.json({ error: e.message, code: 'running' }, { status: 409 });
    console.error('BrickEconomy sync could not start', e);
    return Response.json({ error: 'Something went wrong.', code: 'error' }, { status: 500 });
  }
}
