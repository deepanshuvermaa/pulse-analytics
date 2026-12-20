import { describe, it, expect, vi } from 'vitest';

vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {}, acquireLock: vi.fn(), releaseLock: vi.fn() }));

const { analyzeExperiment, chiSquareP } = await import('../experiments.js');

describe('chiSquareP', () => {
  it('matches known critical values', () => {
    expect(chiSquareP(3.841, 1)).toBeCloseTo(0.05, 2);
    expect(chiSquareP(5.991, 2)).toBeCloseTo(0.05, 2);
    expect(chiSquareP(7.815, 3)).toBeCloseTo(0.05, 2);
    expect(chiSquareP(0, 1)).toBe(1);
  });
});

describe('analyzeExperiment', () => {
  it('declares a clear winner with an interval that excludes zero', () => {
    const r = analyzeExperiment([
      { variant: 'control', sessions: 5000, conversions: 250 }, // 5%
      { variant: 'new', sessions: 5000, conversions: 350 }, // 7%
    ]);
    expect(r.sampleRatioMismatch).toBe(false);
    const v = r.variants[1];
    expect(v.verdict).toBe('winning');
    expect(v.uplift).toBe(40);
    expect(v.diffLow!).toBeGreaterThan(0);
    expect(r.variants[0].verdict).toBe('control');
  });

  it('withholds a verdict on small samples, however big the gap', () => {
    const r = analyzeExperiment([
      { variant: 'a', sessions: 40, conversions: 2 },
      { variant: 'b', sessions: 40, conversions: 9 },
    ]);
    expect(r.variants[1].verdict).toBe('needs_data');
  });

  it('flags a sample ratio mismatch when the split is far from even', () => {
    const r = analyzeExperiment([
      { variant: 'a', sessions: 5000, conversions: 250 },
      { variant: 'b', sessions: 4400, conversions: 220 },
    ]);
    expect(r.sampleRatioMismatch).toBe(true);
  });

  it('corrects for multiple variants', () => {
    const two = analyzeExperiment([
      { variant: 'a', sessions: 3000, conversions: 150 },
      { variant: 'b', sessions: 3000, conversions: 190 },
    ]);
    const three = analyzeExperiment([
      { variant: 'a', sessions: 3000, conversions: 150 },
      { variant: 'b', sessions: 3000, conversions: 190 },
      { variant: 'c', sessions: 3000, conversions: 150 },
    ]);
    expect(three.variants[1].pValue!).toBeCloseTo(two.variants[1].pValue! * 2, 3);
  });
});
