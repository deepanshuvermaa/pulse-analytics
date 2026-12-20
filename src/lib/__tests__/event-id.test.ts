import { describe, it, expect } from 'vitest';
import { derivedEventId, newEventId, normaliseEventId } from '../event-id.js';
import { normalisePath, parseEventTimestamp } from '../../routes/collect.js';

describe('event ids', () => {
  it('accepts hex and base64url ids and rejects junk', () => {
    expect(normaliseEventId('aabbccddeeff00112233445566778899')).toBe('aabbccddeeff00112233445566778899');
    expect(normaliseEventId('abc_DEF-12')).toBe('abc_DEF-12');
    expect(normaliseEventId('short')).toBeNull();
    expect(normaliseEventId('bad id!')).toBeNull();
    expect(normaliseEventId(null)).toBeNull();
  });

  it('derives a stable id from the same parts', () => {
    const a = derivedEventId(['p1', 'pay', 'u1', '/x', '2026-12-19T00:00:00.000Z', '10']);
    const b = derivedEventId(['p1', 'pay', 'u1', '/x', '2026-12-19T00:00:00.000Z', '10']);
    expect(a).toBe(b);
    expect(a).toHaveLength(32);
    expect(newEventId()).not.toBe(newEventId());
  });
});

describe('parseEventTimestamp', () => {
  it('drops events older than 24 hours instead of re-dating them', () => {
    const stale = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    expect(parseEventTimestamp(stale)).toBeNull();
  });

  it('keeps a timestamp from the last few minutes', () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    expect(parseEventTimestamp(recent)?.toISOString()).toBe(recent);
  });

  it('stores the path of a full URL and drops the query string', () => {
    expect(normalisePath('https://example.com/pricing?tab=2')).toBe('/pricing');
    expect(normalisePath('/pricing?tab=2')).toBe('/pricing');
  });
});
