import { describe, it, expect, vi } from 'vitest';

vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {}, acquireLock: vi.fn(), releaseLock: vi.fn() }));

const { trendQuerySchema } = await import('../trends.js');

const ok = (q: unknown) => trendQuerySchema.safeParse(q).success;

describe('trendQuerySchema', () => {
  it('accepts known breakdowns and property keys only', () => {
    expect(ok({ series: [{ event: '$pageview' }], breakdown: 'channel' })).toBe(true);
    expect(ok({ series: [{ event: 'signup' }], breakdown: 'prop:plan' })).toBe(true);
    expect(ok({ series: [{ event: 'signup' }], breakdown: 'prop:plan); DROP TABLE events;--' })).toBe(false);
    expect(ok({ series: [{ event: 'signup' }], breakdown: 'password_hash' })).toBe(false);
    expect(ok({ series: [{ event: 'signup' }], breakdown: 'constructor' })).toBe(false);
  });

  it('limits series and allows a breakdown on one series only', () => {
    expect(ok({ series: [] })).toBe(false);
    expect(ok({ series: Array(5).fill({ event: '$pageview' }) })).toBe(false);
    expect(ok({ series: [{ event: '$pageview' }, { event: 'signup' }], breakdown: 'device' })).toBe(false);
    expect(trendQuerySchema.parse({ series: [{ event: '$pageview' }] })).toEqual({ series: [{ event: '$pageview', math: 'total' }], chart: 'line' });
  });
});
