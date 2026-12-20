import { describe, it, expect } from 'vitest';
import { fileName, buildScrollMap } from '../interactions.js';

describe('fileName', () => {
  it('returns the decoded last path segment of a download URL', () => {
    expect(fileName('https://cdn.example/files/Price%20List.pdf')).toBe('Price List.pdf');
  });

  it('falls back to the URL when there is no path segment', () => {
    expect(fileName('https://cdn.example/')).toBe('https://cdn.example/');
  });
});

describe('buildScrollMap', () => {
  it('counts a view as reaching every band up to how far it got', () => {
    // 2 views saw 30-35%, 1 saw the whole page (band 100).
    const map = buildScrollMap([{ band: 30, views: 2 }, { band: 100, views: 1 }], 3, '42.4');
    expect(map.foldPct).toBe(42);
    expect(map.bands.find((b) => b.pct === 0)?.reached).toBe(100);
    expect(map.bands.find((b) => b.pct === 30)?.reached).toBe(100);
    expect(map.bands.find((b) => b.pct === 35)?.reached).toBe(33.3);
    expect(map.bands.find((b) => b.pct === 100)?.reached).toBe(33.3);
  });

  it('returns zero reach and no fold without samples', () => {
    const map = buildScrollMap([], 0, null);
    expect(map.foldPct).toBeNull();
    expect(map.bands.every((b) => b.reached === 0)).toBe(true);
  });
});
