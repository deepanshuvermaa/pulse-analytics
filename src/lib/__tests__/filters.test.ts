import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { omitFilters, parseFilters, pathMatch, parseMatch, parseProp, valueMatch, sessionConditions, escapeLike } from '../filters.js';
import { sql, type SQL } from 'drizzle-orm';

const dialect = new PgDialect();
const render = (q: SQL) => dialect.sqlToQuery(q);

describe('filters', () => {
  it('strips endpoint-owned params so lift is not pre-filtered to the exit path', () => {
    const parsed = parseFilters((k) => (k === 'exitPath' ? '/pricing' : k === 'device' ? 'mobile' : undefined));
    expect(parsed.exitPath).toBe('/pricing');
    const scoped = omitFilters(parsed, ['exitPath']);
    expect(scoped.exitPath).toBeUndefined();
    expect(scoped.device).toBe('mobile');
  });

  it('matches a trailing wildcard as a prefix, escaping LIKE metacharacters', () => {
    const q = render(pathMatch(sql`e.path`, '/a_b/*'));
    expect(q.sql).toContain('LIKE');
    expect(q.params).toEqual(['/a\\_b/%']);
  });
});

describe('filter operators', () => {
  it('parses is, is not, contains, does not contain and any-of', () => {
    expect(parseMatch('google')).toEqual({ negate: false, contains: false, values: ['google'] });
    expect(parseMatch('!google')).toEqual({ negate: true, contains: false, values: ['google'] });
    expect(parseMatch('~goog')).toEqual({ negate: false, contains: true, values: ['goog'] });
    expect(parseMatch('!~goog')).toEqual({ negate: true, contains: true, values: ['goog'] });
    expect(parseMatch('google|bing| ')).toEqual({ negate: false, contains: false, values: ['google', 'bing'] });
  });

  it('keeps NULLs when negated, so "not google" includes direct visits', () => {
    const q = render(valueMatch(sql`s.source`, '!google|bing'));
    expect(q.sql).toBe('NOT COALESCE((s.source = $1 OR s.source = $2), FALSE)');
    expect(q.params).toEqual(['google', 'bing']);
  });

  it('binds contains as an escaped ILIKE parameter', () => {
    const q = render(valueMatch(sql`s.source`, '~50%'));
    expect(q.sql).toBe('(s.source ILIKE $1)');
    expect(q.params).toEqual(['%50\\%%']);
  });

  it('reads country lists without truncating them to two characters', () => {
    expect(parseFilters((k) => (k === 'country' ? '!us|de' : undefined)).country).toBe('!US|DE');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
  });

  it('turns a negated page filter into "never viewed", not "viewed something else"', () => {
    const q = render(sessionConditions({ path: '!/pricing' }));
    expect(q.sql).toContain('NOT EXISTS');
    expect(q.params).toContain('/pricing');
  });
});

describe('event property filter', () => {
  it('accepts key:value with a safe key and rejects anything else', () => {
    expect(parseProp('plan:pro')).toEqual({ key: 'plan', value: 'pro' });
    expect(parseProp('plan:!free|trial')).toEqual({ key: 'plan', value: '!free|trial' });
    expect(parseProp("x') OR 1=1 --:a")).toBeNull();
    expect(parseProp(':pro')).toBeNull();
    expect(parseProp('plan:')).toBeNull();
    expect(parseFilters((k) => (k === 'prop' ? 'bad key:1' : undefined)).prop).toBeUndefined();
  });

  it('binds the property key as a parameter, never as SQL text', () => {
    const q = render(sessionConditions({ prop: 'plan:pro' }));
    expect(q.sql).toContain("ce.payload->>$");
    expect(q.params).toEqual(expect.arrayContaining(['plan', 'pro']));
  });
});
