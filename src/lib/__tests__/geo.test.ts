import { describe, it, expect } from 'vitest';
import { countryFromIp } from '../geo.js';

describe('geo', () => {
  it('looks up a public IPv4 address from the offline table when present', () => {
    expect(countryFromIp('8.8.8.8')).toBe('US');
  });

  it('returns null for a non-IPv4 address', () => {
    expect(countryFromIp('::1')).toBeNull();
  });
});
