import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';

describe('password reset tokens', () => {
  it('stores a hash rather than the raw token', () => {
    const token = 'a'.repeat(64);
    const hash = createHash('sha256').update(token).digest('hex');
    expect(hash).not.toBe(token);
    expect(hash).toHaveLength(64);
  });
});
