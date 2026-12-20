import { describe, it, expect } from 'vitest';
import { twoProportionP, countChangeP, isSignificant } from '../stats.js';

describe('stats', () => {
  it('does not call a 5/210 vs 3/200 conversion dip significant', () => {
    const p = twoProportionP(5, 210, 3, 200);
    expect(p).toBeGreaterThan(0.05);
    expect(isSignificant(p)).toBe(false);
  });

  it('flags a large conversion gap on a decent sample', () => {
    const p = twoProportionP(80, 200, 20, 200);
    expect(p).toBeLessThan(0.05);
  });

  it('treats tiny traffic counts as noise', () => {
    expect(countChangeP(4, 3)).toBe(1);
  });
});
