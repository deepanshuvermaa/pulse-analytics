import { describe, it, expect } from 'vitest';
import { parseCursor, cleanPayload } from '../sessions-explorer.js';

describe('parseCursor', () => {
  it('splits a valid keyset cursor', () => {
    expect(parseCursor('2026-12-20T10:00:00.000Z|abc')).toEqual({ at: '2026-12-20T10:00:00.000Z', id: 'abc' });
  });

  it('rejects missing parts and bad dates instead of passing them to SQL', () => {
    expect(parseCursor(undefined)).toBeNull();
    expect(parseCursor('nope|abc')).toBeNull();
    expect(parseCursor('2026-12-20T10:00:00.000Z')).toBeNull();
  });
});

describe('cleanPayload', () => {
  it('drops layout coordinates and empty values but keeps what a person reads', () => {
    expect(cleanPayload({ selector: 'button.buy', dx: 10, dy: 20, vw: 1200, text: '', stack: 'x' })).toEqual({ selector: 'button.buy' });
  });

  it('returns null for non-objects and empty results', () => {
    expect(cleanPayload(null)).toBeNull();
    expect(cleanPayload([1])).toBeNull();
    expect(cleanPayload({ x: 1 })).toBeNull();
  });
});
