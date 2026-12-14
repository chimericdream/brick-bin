import { requireAdminApi } from '@/server/catalog/http';
import { runView } from '@/server/data/be-overview';
import { listBeRuns } from '@/server/data/be-sync';
import { isBeConfigured } from '@/server/brickeconomy/config';

export const dynamic = 'force-dynamic';

/** The latest runs, newest first, for the page to poll. Never includes the key. */
export async function GET() {
  const auth = await requireAdminApi();
  if ('response' in auth) return auth.response;
  const runs = (await listBeRuns(auth.ctx, 10)).map(runView);
  return Response.json({
    configured: isBeConfigured(),
    running: runs.some((r) => r.status === 'running'),
    runs,
  });
}
