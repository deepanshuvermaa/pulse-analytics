import { describe, it, expect } from 'vitest';
import { omitFilters, parseFilters, pathMatch } from '../filters.js';
import { sql } from 'drizzle-orm';

describe('filters', () => {
  it('strips endpoint-owned params so lift is not pre-filtered to the exit path', () => {
    const parsed = parseFilters((k) => (k === 'exitPath' ? '/pricing' : k === 'device' ? 'mobile' : undefined));
    expect(parsed.exitPath).toBe('/pricing');
    const scoped = omitFilters(parsed, ['exitPath']);
    expect(scoped.exitPath).toBeUndefined();
    expect(scoped.device).toBe('mobile');
  });

  it('matches a trailing wildcard without treating the star as a literal path', () => {
    const clause = pathMatch(sql`e.path`, '/blog/*');
    expect(clause).toBeTruthy();
  });
});
