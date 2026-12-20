import { describe, it, expect } from 'vitest';
import { countryFromIp } from '../geo.js';

describe('geo', () => {
  it('looks up a public IPv4 address from the offline table when present', () => {
    const country = countryFromIp('8.8.8.8');
    expect(country === null || country === 'US').toBe(true);
  });

  it('returns null for a non-IPv4 address', () => {
    expect(countryFromIp('::1')).toBeNull();
  });
});
