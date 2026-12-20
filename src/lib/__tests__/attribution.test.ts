import { describe, it, expect } from 'vitest';
import { attribute } from '../attribution.js';

const DAY = 86_400_000;
const path = (id: string, ...values: string[]) => ({
  id,
  touches: values.map((value, i) => ({ at: i * DAY, value })),
});

describe('attribute', () => {
  it('gives each model its own credit for a four-touch path', () => {
    const { credits, avgTouches, avgDays } = attribute([path('c1', 'Organic Search', 'Email', 'Referral', 'Direct')]);
    const by = Object.fromEntries(credits.map((c) => [c.value, c]));
    expect(by['Organic Search'].firstTouch).toBe(1);
    expect(by.Direct.lastTouch).toBe(1);
    // Last non-direct skips the final direct visit.
    expect(by.Referral.lastNonDirect).toBe(1);
    expect(by.Direct.lastNonDirect).toBe(0);
    expect(by.Email.linear).toBe(0.25);
    // 40 / 10 / 10 / 40 with two middle touches.
    expect(by['Organic Search'].positionBased).toBe(0.4);
    expect(by.Email.positionBased).toBe(0.1);
    expect(by.Direct.positionBased).toBe(0.4);
    expect(avgTouches).toBe(4);
    expect(avgDays).toBe(3);
  });

  it('sums every model to the number of conversions', () => {
    const { credits } = attribute([
      path('a', 'Direct'),
      path('b', 'Paid Search', 'Direct'),
      path('c', 'Email', 'Organic Social', 'Email'),
    ]);
    for (const model of ['firstTouch', 'lastTouch', 'lastNonDirect', 'linear', 'positionBased'] as const) {
      const total = credits.reduce((s, c) => s + c[model], 0);
      expect(Math.round(total * 100) / 100).toBe(3);
    }
  });

  it('keeps direct credit when a path is direct only, and collapses repeated steps in paths', () => {
    const { credits, paths } = attribute([path('a', 'Direct', 'Direct'), path('b', 'Direct')]);
    expect(credits[0]).toMatchObject({ value: 'Direct', lastNonDirect: 2 });
    expect(paths).toEqual([{ path: ['Direct'], conversions: 2 }]);
  });
});
