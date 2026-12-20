/**
 * Shared segment filters.
 *
 * Every report accepts the same filter set, so `?path=/pricing&device=mobile`
 * reshapes the entire dashboard consistently. Filters are parsed once per request
 * and rendered into SQL fragments for either the event table or the session table.
 */

import { sql, type SQL } from 'drizzle-orm';

export interface Filters {
  path?: string;
  entryPath?: string;
  exitPath?: string;
  source?: string;
  channel?: string;
  referrerHost?: string;
  country?: string;
  device?: string;
  browser?: string;
  os?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  /** 'new' | 'returning' */
  visitorType?: 'new' | 'returning';
  /** 'converted' | 'not_converted' */
  conversion?: 'converted' | 'not_converted';
  /** Restrict to sessions that hit this goal id. */
  goalId?: string;
  /** `key:value` on custom event properties; sessions with a matching custom event. */
  prop?: string;
}

/** Dimension keys the UI may filter and break down by. */
export const FILTER_KEYS = [
  'path', 'entryPath', 'exitPath', 'source', 'channel', 'referrerHost',
  'country', 'device', 'browser', 'os', 'utmSource', 'utmMedium', 'utmCampaign',
  'visitorType', 'conversion', 'goalId', 'prop',
] as const;

/**
 * Every dimension filter value may carry an operator, Plausible-style, so old
 * URLs keep working and new ones stay readable:
 *   google        is            !google       is not
 *   ~goog         contains      !~goog        does not contain
 *   google|bing   any of        /blog/*       starts with (trailing star)
 */
export interface ParsedMatch { negate: boolean; contains: boolean; values: string[] }

export function parseMatch(raw: string): ParsedMatch {
  let v = raw;
  const negate = v.startsWith('!');
  if (negate) v = v.slice(1);
  const contains = v.startsWith('~');
  if (contains) v = v.slice(1);
  const values = v.split('|').map((x) => x.trim()).filter(Boolean).slice(0, 20);
  return { negate, contains, values };
}

/** Escape LIKE metacharacters; Postgres' default LIKE escape is a backslash. */
export function escapeLike(v: string): string {
  return v.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function positiveMatch(column: SQL, m: ParsedMatch): SQL {
  const one = (v: string) => {
    if (m.contains) return sql`${column} ILIKE ${'%' + escapeLike(v) + '%'}`;
    if (v.endsWith('*')) return sql`${column} LIKE ${escapeLike(v.slice(0, -1)) + '%'}`;
    return sql`${column} = ${v}`;
  };
  return sql`(${sql.join(m.values.map(one), sql` OR `)})`;
}

/** Operator-aware match. Negation keeps NULLs: "source is not google" includes direct visits. */
export function valueMatch(column: SQL, raw: string): SQL {
  const m = parseMatch(raw);
  if (!m.values.length) return sql`TRUE`;
  const positive = positiveMatch(column, m);
  return m.negate ? sql`NOT COALESCE(${positive}, FALSE)` : positive;
}

/** `key:value` with a safe property key, or null when malformed. */
export function parseProp(raw: string | undefined): { key: string; value: string } | null {
  if (!raw) return null;
  const at = raw.indexOf(':');
  if (at < 1) return null;
  const key = raw.slice(0, at).trim();
  const value = raw.slice(at + 1).trim();
  if (!/^[\w.-]{1,40}$/.test(key) || !value) return null;
  return { key, value };
}

/**
 * "Sessions that had X". A negated filter means "sessions that never had X",
 * not "sessions that had something other than X".
 */
function sessionHad(raw: string, inner: (positive: string) => SQL): SQL {
  if (!parseMatch(raw).values.length) return sql`TRUE`;
  const negate = raw.startsWith('!');
  const body = inner(negate ? raw.slice(1) : raw);
  return negate ? sql`NOT EXISTS (${body})` : sql`EXISTS (${body})`;
}

function str(v: string | undefined | null, max = 512): string | undefined {
  if (v === undefined || v === null) return undefined;
  const t = String(v).trim();
  return t ? t.slice(0, max) : undefined;
}

export function parseFilters(get: (key: string) => string | undefined): Filters {
  const visitorType = str(get('visitorType'));
  const conversion = str(get('conversion'));
  // Lengths allow operator prefixes and `a|b|c` lists; every value is bound as a parameter.
  const prop = str(get('prop'), 600);
  return {
    path: str(get('path'), 1024),
    entryPath: str(get('entryPath'), 1024),
    exitPath: str(get('exitPath'), 1024),
    source: str(get('source'), 512),
    channel: str(get('channel'), 512),
    referrerHost: str(get('referrerHost'), 512),
    country: str(get('country'), 512)?.toUpperCase(),
    device: str(get('device'), 512),
    browser: str(get('browser'), 512),
    os: str(get('os'), 512),
    utmSource: str(get('utmSource'), 512),
    utmMedium: str(get('utmMedium'), 512),
    utmCampaign: str(get('utmCampaign'), 512),
    visitorType: visitorType === 'new' || visitorType === 'returning' ? visitorType : undefined,
    conversion: conversion === 'converted' || conversion === 'not_converted' ? conversion : undefined,
    goalId: str(get('goalId'), 64),
    prop: parseProp(prop) ? prop : undefined,
  };
}

/** Stable object for cache keys — drops undefined entries so key order is deterministic. */
export function filterFingerprint(f: Filters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of FILTER_KEYS) {
    const v = f[key as keyof Filters];
    if (v !== undefined) out[key] = String(v);
  }
  return out;
}

export function hasAnyFilter(f: Filters): boolean {
  return FILTER_KEYS.some((k) => f[k as keyof Filters] !== undefined);
}

/** Session-scope filters cannot be answered from the events table alone. */
function hasSessionScopedFilter(f: Filters): boolean {
  return !!(
    f.entryPath || f.exitPath || f.visitorType || f.conversion || f.goalId || f.prop
    || f.source || f.channel || f.referrerHost || f.country || f.device
    || f.browser || f.os || f.utmSource || f.utmMedium || f.utmCampaign
  );
}

/** Drop endpoint-owned query params so they are not also applied as segment filters. */
export function omitFilters(f: Filters, keys: Array<keyof Filters>): Filters {
  const next = { ...f };
  for (const key of keys) delete next[key];
  return next;
}

/**
 * Path matcher supporting a single trailing `*` wildcard, so `/blog/*` works
 * without exposing raw LIKE/regex injection surface.
 */
export function pathMatch(column: SQL, value: string): SQL {
  return valueMatch(column, value);
}

function joinAnd(parts: SQL[]): SQL {
  if (!parts.length) return sql`TRUE`;
  return parts.reduce((acc, p, i) => (i === 0 ? p : sql`${acc} AND ${p}`));
}

/** Session `s` viewed a page matching `raw`; negated, it never viewed one. */
export function sessionViewed(raw: string): SQL {
  return sessionHad(raw, (positive) => sql`
    SELECT 1 FROM events pe
    WHERE pe.project_id = s.project_id
      AND pe.session_id = s.session_id
      AND pe.type = 'pageview'
      AND ${pathMatch(sql`pe.path`, positive)}`);
}

/** Conditions applied to the `sessions` table under alias `s`. */
export function sessionConditions(f: Filters): SQL {
  const parts: SQL[] = [];

  if (f.entryPath) parts.push(pathMatch(sql`s.entry_path`, f.entryPath));
  if (f.exitPath) parts.push(pathMatch(sql`s.exit_path`, f.exitPath));
  if (f.source) parts.push(valueMatch(sql`s.source`, f.source));
  if (f.channel) parts.push(valueMatch(sql`s.channel`, f.channel));
  if (f.referrerHost) parts.push(valueMatch(sql`s.referrer_host`, f.referrerHost));
  if (f.country) parts.push(valueMatch(sql`s.country`, f.country));
  if (f.device) parts.push(valueMatch(sql`s.device`, f.device));
  if (f.browser) parts.push(valueMatch(sql`s.browser`, f.browser));
  if (f.os) parts.push(valueMatch(sql`s.os`, f.os));
  if (f.utmSource) parts.push(valueMatch(sql`s.utm_source`, f.utmSource));
  if (f.utmMedium) parts.push(valueMatch(sql`s.utm_medium`, f.utmMedium));
  if (f.utmCampaign) parts.push(valueMatch(sql`s.utm_campaign`, f.utmCampaign));
  if (f.visitorType === 'new') parts.push(sql`s.is_new_visitor = TRUE`);
  if (f.visitorType === 'returning') parts.push(sql`s.is_new_visitor = FALSE`);
  if (f.conversion === 'converted') parts.push(sql`s.converted = TRUE`);
  if (f.conversion === 'not_converted') parts.push(sql`s.converted = FALSE`);
  if (f.goalId) parts.push(sql`s.goals_hit ? ${f.goalId}`);

  // A page filter on a session query means "sessions that touched this page".
  if (f.path) parts.push(sessionViewed(f.path));

  const prop = parseProp(f.prop);
  if (prop) {
    parts.push(sessionHad(prop.value, (positive) => sql`
      SELECT 1 FROM events ce
      WHERE ce.project_id = s.project_id
        AND ce.session_id = s.session_id
        AND ce.type = 'custom'
        AND ${valueMatch(sql`(ce.payload->>${prop.key})`, positive)}`));
  }

  parts.push(sql`s.pageview_count > 0`);
  parts.push(sql`s.is_bot = FALSE`);

  return joinAnd(parts);
}

/**
 * Conditions applied to the `events` table under alias `e`.
 * Session-scope filters degrade to a semi-join on `sessions`.
 */
export function eventConditions(f: Filters, projectId: string): SQL {
  const parts: SQL[] = [];

  // Path is intrinsic to the event. Acquisition and device filters belong to
  // the session, otherwise `source=google` keeps only the landing pageview.
  if (f.path) parts.push(pathMatch(sql`e.path`, f.path));

  if (hasSessionScopedFilter(f)) {
    const sessionOnly: Filters = {
      entryPath: f.entryPath,
      exitPath: f.exitPath,
      source: f.source,
      channel: f.channel,
      referrerHost: f.referrerHost,
      country: f.country,
      device: f.device,
      browser: f.browser,
      os: f.os,
      utmSource: f.utmSource,
      utmMedium: f.utmMedium,
      utmCampaign: f.utmCampaign,
      visitorType: f.visitorType,
      conversion: f.conversion,
      goalId: f.goalId,
      prop: f.prop,
    };
    parts.push(sql`e.session_id IN (
      SELECT s.session_id FROM sessions s
      WHERE s.project_id = ${projectId} AND ${sessionConditions(sessionOnly)}
    )`);
  }

  // A missing session row is not a human visit. Zero-pageview and server-only
  // sessions are never written to `sessions`, so "exclude bad rows" let them through.
  parts.push(sql`EXISTS (
    SELECT 1 FROM sessions hs
    WHERE hs.project_id = e.project_id AND hs.session_id = e.session_id
      AND hs.is_bot = FALSE AND hs.pageview_count > 0
  )`);

  return joinAnd(parts);
}

/**
 * True when a query can be answered from the pre-aggregated daily rollups.
 * Any filter narrows below the rollup grain, so those queries fall back to raw
 * sessions/events.
 */
export function canUseRollups(f: Filters): boolean {
  return !hasAnyFilter(f);
}

/** Column that a `dimension` breakdown maps to on the sessions table. */
export const DIMENSION_COLUMNS: Record<string, string> = {
  source: 'source',
  channel: 'channel',
  referrer: 'referrer_host',
  country: 'country',
  device: 'device',
  browser: 'browser',
  os: 'os',
  utm_source: 'utm_source',
  utm_medium: 'utm_medium',
  utm_campaign: 'utm_campaign',
  entry_page: 'entry_path',
  exit_page: 'exit_path',
};

export function dimensionColumn(dimension: string): string | null {
  return Object.prototype.hasOwnProperty.call(DIMENSION_COLUMNS, dimension)
    ? DIMENSION_COLUMNS[dimension]
    : null;
}
