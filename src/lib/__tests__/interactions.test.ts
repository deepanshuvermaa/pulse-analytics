import { describe, it, expect } from 'vitest';
import { fileName } from '../interactions.js';

describe('fileName', () => {
  it('returns the decoded last path segment of a download URL', () => {
    expect(fileName('https://cdn.example/files/Price%20List.pdf')).toBe('Price List.pdf');
  });

  it('falls back to the URL when there is no path segment', () => {
    expect(fileName('https://cdn.example/')).toBe('https://cdn.example/');
  });
});
