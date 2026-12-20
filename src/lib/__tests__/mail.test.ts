import { describe, it, expect } from 'vitest';
import { mailConfigured } from '../mail.js';

describe('mail', () => {
  it('reports unconfigured when RESEND_API_KEY is empty', () => {
    expect(mailConfigured()).toBe(false);
  });
});
