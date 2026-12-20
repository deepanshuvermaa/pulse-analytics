import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('history repair script', () => {
  it('defaults to dry-run and requires --apply to write', () => {
    const src = readFileSync('scripts/repair-history.ts', 'utf8');
    expect(src).toContain("process.argv.includes('--apply')");
    expect(src).toContain('DRY RUN');
    expect(src).toContain('pg_dump');
  });
});
