import { describe, it, expect } from 'vitest';
import { assertPublicHttpUrl } from '../ssrf.js';

describe('webhook SSRF guard', () => {
  it('rejects non-http schemes and loopback hosts', async () => {
    await expect(assertPublicHttpUrl('file:///etc/passwd')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://127.0.0.1/hook')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://localhost/hook')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://192.168.1.9/hook')).rejects.toThrow();
  });
});
