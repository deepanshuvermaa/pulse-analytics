import { describe, it, expect, vi, afterEach } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('IDENTITY_PEPPER', () => {
  it('falls back to JWT_SECRET in production instead of refusing to boot', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('IDENTITY_PEPPER', '');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.resetModules();

    const { env } = await import('../../config.js');
    expect(env.IDENTITY_PEPPER).toBe(process.env.JWT_SECRET);
    expect(exit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('IDENTITY_PEPPER is not set'));
  });
});
