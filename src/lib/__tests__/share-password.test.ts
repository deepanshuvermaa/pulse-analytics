import { describe, it, expect } from 'vitest';

/** Mirrors the Settings client: empty password means "leave unchanged". */
export function sharePayload(enabled: boolean, password: string, remove = false) {
  if (remove) return { enabled, password: null };
  return { enabled, ...(password ? { password } : {}) };
}

describe('share password updates', () => {
  it('does not send null when the password box is empty', () => {
    expect(sharePayload(true, '')).toEqual({ enabled: true });
    expect(sharePayload(true, 'secret')).toEqual({ enabled: true, password: 'secret' });
  });

  it('sends null only for the explicit remove action', () => {
    expect(sharePayload(true, '', true)).toEqual({ enabled: true, password: null });
  });
});
