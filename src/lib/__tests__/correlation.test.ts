import { describe, it, expect, vi } from 'vitest';

// correlation.ts imports the rollup worker for its goal predicate, which pulls in Redis.
vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {}, acquireLock: vi.fn(), releaseLock: vi.fn() }));

const { benjaminiHochberg, rankSignals } = await import('../correlation.js');

describe('benjaminiHochberg', () => {
  it('matches the textbook adjustment and keeps input order', () => {
    const q = benjaminiHochberg([0.01, 0.04, 0.03, 0.005]);
    // sorted: 0.005*4/1=0.02, 0.01*4/2=0.02, 0.03*4/3=0.04, 0.04*4/4=0.04
    expect(q.map((v) => Math.round(v * 1000) / 1000)).toEqual([0.02, 0.04, 0.04, 0.02]);
  });

  it('never lets an adjusted value fall below a smaller p further down', () => {
    const q = benjaminiHochberg([0.5, 0.001]);
    expect(q[1]).toBeLessThanOrEqual(q[0]);
    expect(q[0]).toBeLessThanOrEqual(1);
  });
});

describe('rankSignals', () => {
  it('surfaces a strong positive and a strong negative signal and drops noise', () => {
    // 1000 sessions, 100 conversions (10%).
    const result = rankSignals([
      { signal: 'page:/pricing', sessions: 200, conversions: 80 }, // 40% vs 2.5%
      { signal: 'device:mobile', sessions: 500, conversions: 10 }, // 2% vs 18%
      { signal: 'country:DE', sessions: 100, conversions: 11 }, // ~10%, noise
      { signal: 'event:rare', sessions: 5, conversions: 5 }, // below minimum support
    ], 1000, 100);
    expect(result.tested).toBe(3);
    expect(result.positive.map((s) => s.label)).toEqual(['/pricing']);
    expect(result.positive[0]).toMatchObject({ kind: 'page', rateWith: 40, rateWithout: 2.5 });
    expect(result.negative.map((s) => `${s.kind}:${s.label}`)).toEqual(['device:mobile']);
  });
});
