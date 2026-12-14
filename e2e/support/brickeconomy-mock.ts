// A stand-in for the BrickEconomy API, served from the test worker on loopback. The app is started
// with BRICKECONOMY_BASE_URL pointing here, so no test ever contacts brickeconomy.com. Every
// response is invented from the field names in docs/BRICKECONOMY_PLAN.md; nothing is real data.
import http from 'node:http';

import { BE_MOCK_PORT, BE_MOCK_URL } from './env';

/** The key the app is started with. The mock refuses any other. */
export const BE_KEY = 'e2e-brickeconomy-key';

export interface BeItem {
  itemId: number | null;
  setNumber: string;
  condition: string;
}

export interface BeRequestLog {
  method: string;
  path: string;
  body: unknown;
  userAgent: string | undefined;
}

export class BrickEconomyMock {
  requests: BeRequestLog[] = [];
  items: BeItem[] = [];
  nextId = 6000;
  used = 0;
  quota = 100;
  writesEnabled = true;
  /** Set numbers `set/{n}` and `add` know, with `-1` already on them. */
  knownSets = new Set<string>();
  newValue = 10_000;
  usedValue = 7_500;
  /** What `set/{n}` reports as the used value; BrickEconomy leaves it out for sets still at retail. */
  setUsedValue: number | null = null;
  /** Milliseconds to hold every answer, so a test can watch a run in progress. */
  delayMs = 0;
  /** The next call to these operations answers with this status and error instead of working. */
  failNext: Record<string, { status: number; error: string }[]> = {};
  private server: http.Server | null = null;

  reset() {
    this.requests = [];
    this.items = [];
    this.nextId = 6000;
    this.used = 0;
    this.quota = 100;
    this.writesEnabled = true;
    this.knownSets = new Set();
    this.newValue = 10_000;
    this.usedValue = 7_500;
    this.setUsedValue = null;
    this.delayMs = 0;
    this.failNext = {};
  }

  /** Calls the mock has seen for a path, e.g. `/api/v1/collection/sets/add`. */
  count(path: string) {
    return this.requests.filter((r) => r.path === `/api/v1${path}`).length;
  }

  /** Every call that changes the collection. */
  writes() {
    return this.requests.filter(
      (r) => r.method === 'POST' && r.path.startsWith('/api/v1/collection/sets/'),
    ).length;
  }

  async start() {
    this.server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', BE_MOCK_URL);
      let body: unknown = null;
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = null;
        }
      }
      if (url.pathname === '/__health') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('ok');
      }
      this.requests.push({
        method: req.method ?? 'GET',
        path: url.pathname,
        body,
        userAgent: req.headers['user-agent'],
      });
      const send = (status: number, json: unknown) => {
        const text = JSON.stringify(json);
        res.writeHead(status, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(text),
        });
        res.end(text);
      };
      const fail = (status: number, error: string) => send(status, { error, message: error });
      try {
        if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
        if (req.headers['x-apikey'] !== BE_KEY) return fail(401, 'WrongCredentialsError');
        const route = url.pathname.replace('/api/v1', '');
        if (route === '/usage') {
          return send(200, {
            data: {
              quota: this.quota,
              used_today: this.used,
              remaining: this.quota - this.used,
              resets_at: new Date(Date.now() + 4 * 3_600_000).toISOString(),
              writes_enabled: this.writesEnabled,
            },
          });
        }
        // Everything else costs a call, even when it fails.
        if (this.used >= this.quota) return fail(429, 'QuotaExceededError');
        this.used++;
        const queued = this.failNext[route]?.shift();
        if (queued) return fail(queued.status, queued.error);

        if (route.startsWith('/set/')) {
          const n = decodeURIComponent(route.slice('/set/'.length));
          if (!this.knownSets.has(n)) return fail(400, 'UnknownObject');
          return send(200, {
            data: {
              set_number: n,
              name: 'Invented',
              retired: this.setUsedValue !== null,
              retail_price_us: 99.99,
              current_value_new: this.newValue / 100,
              ...(this.setUsedValue === null
                ? {}
                : { current_value_used: this.setUsedValue / 100 }),
            },
          });
        }
        if (route === '/collection/sets' && req.method === 'GET') {
          if (this.items.length === 0) return fail(404, 'UserNotActiveError');
          return send(200, {
            data: {
              sets: this.items.map((i) => ({
                set_number: i.setNumber,
                ...(i.itemId === null ? {} : { item_id: i.itemId }),
                condition: i.condition,
                current_value: (i.condition === 'new' ? this.newValue : this.usedValue) / 100,
                retired: false,
              })),
            },
          });
        }
        if (req.method === 'POST' && route.startsWith('/collection/sets/')) {
          if (!this.writesEnabled) return fail(403, 'ForbiddenError');
          const b = (body ?? {}) as Record<string, unknown>;
          const setNumber = String(b.set_number ?? '');
          if (route === '/collection/sets/add') {
            if (!this.knownSets.has(setNumber)) return fail(400, 'UnknownObject');
            const ids: number[] = [];
            for (let i = 0; i < Number(b.quantity ?? 1); i++) {
              const itemId = this.nextId++;
              ids.push(itemId);
              this.items.push({ itemId, setNumber, condition: String(b.condition ?? 'new') });
            }
            return send(200, {
              data: { set_number: setNumber, owned: this.items.length, item_ids: ids },
            });
          }
          if (route === '/collection/sets/update') {
            const item = this.items.find((i) => i.itemId === b.item_id);
            if (!item) return fail(400, 'UnknownObject');
            item.condition = String(b.condition);
            return send(200, {
              data: { set_number: setNumber, owned: this.items.length, item_ids: [item.itemId] },
            });
          }
          if (route === '/collection/sets/remove') {
            if (typeof b.item_id === 'number') {
              const at = this.items.findIndex((i) => i.itemId === b.item_id);
              if (at < 0) return fail(400, 'UnknownObject');
              this.items.splice(at, 1);
            } else {
              let left = Number(b.quantity ?? 1);
              this.items = this.items.filter((i) => {
                if (left > 0 && i.itemId === null && i.setNumber === setNumber) {
                  left--;
                  return false;
                }
                return true;
              });
            }
            return send(200, {
              data: { set_number: setNumber, owned: this.items.length, item_ids: [] },
            });
          }
        }
        return fail(404, 'NotFound');
      } catch (e) {
        return fail(500, String(e));
      }
    });
    await new Promise<void>((resolve) => this.server!.listen(BE_MOCK_PORT, '127.0.0.1', resolve));
  }

  async stop() {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
  }
}
