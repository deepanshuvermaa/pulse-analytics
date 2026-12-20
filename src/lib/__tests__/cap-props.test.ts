import { describe, it, expect, vi } from 'vitest';

// collect.ts pulls in Redis and the DB at import; the cap itself needs neither.
vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {} }));

const { capProps } = await import('../../routes/collect.js');

describe('capProps', () => {
  it('keeps scalars, trims long strings and stringifies nested values', () => {
    const out = capProps({ plan: 'pro', amount: 49.5, trial: false, note: 'x'.repeat(900), meta: { a: 1 }, gone: undefined });
    expect(out).toEqual({ plan: 'pro', amount: 49.5, trial: false, note: 'x'.repeat(500), meta: '{"a":1}' });
  });

  it('caps the number of keys and their length', () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(capProps(many) ?? {})).toHaveLength(30);
    expect(Object.keys(capProps({ ['p'.repeat(100)]: 1 }) ?? {})[0]).toHaveLength(40);
  });

  it('stores non-finite numbers as null and empty input as no payload', () => {
    expect(capProps({ n: Number.NaN })).toEqual({ n: null });
    expect(capProps(null)).toBeNull();
    expect(capProps({})).toBeNull();
  });
});
