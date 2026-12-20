import { describe, it, expect, vi } from 'vitest';

vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {}, acquireLock: vi.fn(), releaseLock: vi.fn() }));

const { reportPeriod, renderReport } = await import('../email-reports.js');

describe('reportPeriod', () => {
  it('reports the last full Monday-to-Sunday week', () => {
    // 2026-12-21 is a Monday; 2026-12-23 a Wednesday; 2026-12-20 a Sunday.
    expect(reportPeriod('weekly', '2026-12-21')).toEqual({ key: 'W:2026-12-14', from: '2026-12-14', to: '2026-12-20' });
    expect(reportPeriod('weekly', '2026-12-23')).toEqual({ key: 'W:2026-12-14', from: '2026-12-14', to: '2026-12-20' });
    expect(reportPeriod('weekly', '2026-12-20')).toEqual({ key: 'W:2026-12-07', from: '2026-12-07', to: '2026-12-13' });
  });

  it('reports the previous calendar month, across a year boundary', () => {
    expect(reportPeriod('monthly', '2026-12-21')).toEqual({ key: 'M:2026-11', from: '2026-11-01', to: '2026-11-30' });
    expect(reportPeriod('monthly', '2027-01-01')).toEqual({ key: 'M:2026-12', from: '2026-12-01', to: '2026-12-31' });
    expect(reportPeriod('monthly', '2028-03-15')).toEqual({ key: 'M:2028-02', from: '2028-02-01', to: '2028-02-29' });
  });
});

describe('renderReport', () => {
  it('escapes project text in the HTML and includes the unsubscribe link in both parts', () => {
    const { subject, text, html } = renderReport({
      project: { id: 'p1', name: 'Shop <b>', domain: 'shop.test', timezone: 'UTC' },
      period: { from: '2026-12-14', to: '2026-12-20', comparedTo: null },
      headline: { visitors: 1200, visitorsChangePct: 12.5, pageviews: 3400, bounceRate: 41, avgSessionSec: 95, conversions: 30, conversionRate: 2.5 },
      findings: [{ kind: 'problem', code: 'x', headline: 'Checkout errors', detail: '<script>', severity: 1, evidence: {} }],
      narrative: 'Traffic grew.',
      dataQuality: { hasData: true, sessions: 1000, notes: [] },
    }, 'weekly', { dashboard: 'https://app.test/dashboard/p1', unsubscribe: 'https://app.test/api/reports/unsubscribe?token=abc' });
    expect(subject).toBe('Shop <b>: weekly report, 2026-12-14 to 2026-12-20');
    expect(text).toContain('Visitors: 1,200 (+12.5% vs previous)');
    expect(text).toContain('unsubscribe?token=abc');
    expect(html).toContain('Shop &lt;b&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('unsubscribe?token=abc');
  });
});
