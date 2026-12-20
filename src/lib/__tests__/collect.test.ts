import { describe, it, expect, vi, beforeEach } from 'vitest';

const xaddCalls: unknown[][] = [];
let failOnXadd = 0;
let xaddCount = 0;
let failGet = false;
const redisStore = new Map<string, string>();

vi.mock('../../db/index.js', () => ({
  db: {
    query: {
      projects: {
        findFirst: async () => ({
          id: 'proj1',
          snippetId: 'proj1',
          domain: 'example.com',
          isActive: true,
          identityMode: 'cookieless',
          timezone: 'UTC',
          excludedPaths: [],
          excludedIps: [],
          writeKey: 'wk_test',
        }),
      },
    },
  },
}));

vi.mock('../redis.js', () => ({
  redis: {
    get: async (key: string) => {
      if (failGet) throw new Error('redis down');
      return redisStore.get(key) ?? null;
    },
    set: async (key: string, value: string) => {
      redisStore.set(key, value);
      return 'OK';
    },
    del: async (key: string) => {
      redisStore.delete(key);
      return 1;
    },
    eval: async () => 1,
    expire: async () => 1,
    multi: () => {
      const ops: Array<() => void> = [];
      return {
        xadd: (...args: unknown[]) => {
          ops.push(() => {
            xaddCount += 1;
            if (failOnXadd && xaddCount === failOnXadd) throw new Error('redis down');
            xaddCalls.push(args);
          });
          return undefined;
        },
        exec: async () => {
          const results: Array<[Error | null, unknown]> = [];
          for (const op of ops) {
            try {
              op();
              results.push([null, '1-0']);
            } catch (e) {
              return null;
            }
          }
          return results;
        },
      };
    },
    xadd: async (...args: unknown[]) => {
      xaddCalls.push(args);
      return '1-0';
    },
    xgroup: async () => 'OK',
  },
  touchLive: async () => undefined,
  rateLimit: async () => true,
}));

vi.mock('../geo.js', () => ({
  countryFromIp: () => null,
  loadGeoTable: () => 0,
}));

vi.mock('../identity.js', async () => {
  const actual = await vi.importActual<typeof import('../identity.js')>('../identity.js');
  return {
    ...actual,
    resolveVisitor: async () => ({ visitorId: 'visitor1', durable: false }),
    peekSession: async () => redisStore.get('sess') ?? null,
    resolveSession: async () => {
      redisStore.set('sess', 'session1');
      return { sessionId: 'session1', isNew: true };
    },
    clientIp: () => '1.2.3.4',
  };
});

describe('collector batch atomicity', () => {
  beforeEach(() => {
    xaddCalls.length = 0;
    xaddCount = 0;
    failOnXadd = 0;
    failGet = false;
    redisStore.clear();
  });

  it('returns 503 and does not ack a partial batch when the second XADD fails', async () => {
    failOnXadd = 2;
    const { default: collect } = await import('../../routes/collect.js');
    const res = await collect.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/120' },
      body: JSON.stringify({
        p: 'proj1',
        b: [
          { t: 'pageview', u: '/', eid: 'aaaaaaaaaaaaaaaa' },
          { t: 'click', u: '/', eid: 'bbbbbbbbbbbbbbbb' },
        ],
      }),
    });
    expect(res.status).toBe(503);
  });

  it('drops a late session_end that would otherwise open a zero-pageview session', async () => {
    const { default: collect } = await import('../../routes/collect.js');
    const res = await collect.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/120' },
      body: JSON.stringify({
        p: 'proj1',
        b: [{ t: 'session_end', u: '/', eid: 'cccccccccccccccc' }],
      }),
    });
    expect(res.status).toBe(204);
    expect(xaddCalls).toHaveLength(0);
  });

  it('returns 503 when project lookup cannot reach Redis', async () => {
    failGet = true;
    const { default: collect } = await import('../../routes/collect.js');
    const res = await collect.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/120' },
      body: JSON.stringify({ p: 'proj1', t: 'pageview', u: '/' }),
    });
    expect(res.status).toBe(503);
  });
});
