import { requireAdminApi } from '@/server/catalog/http';
import { BrickEconomyError, getUsage } from '@/server/brickeconomy/client';
import { getBeConfig } from '@/server/brickeconomy/config';

export const dynamic = 'force-dynamic';

/**
 * How many of today's calls are left. BrickEconomy does not count this call, and it answers even
 * when the day's calls are used up. It is made only when an admin has the BrickEconomy page open.
 */
export async function GET() {
  const auth = await requireAdminApi();
  if ('response' in auth) return auth.response;
  const cfg = getBeConfig();
  if (!cfg) return Response.json({ configured: false });
  try {
    const u = await getUsage(cfg);
    return Response.json({
      configured: true,
      usage: {
        quota: u.quota,
        usedToday: u.usedToday,
        remaining: u.remaining,
        resetsAt: u.resetsAt.toISOString(),
        writesEnabled: u.writesEnabled,
      },
    });
  } catch (e) {
    // The message never carries the key (see `request` in the client).
    return Response.json({
      configured: true,
      error: e instanceof BrickEconomyError ? e.message : 'Brick Bin could not reach BrickEconomy.',
      code: e instanceof BrickEconomyError ? e.kind : 'error',
    });
  }
}
