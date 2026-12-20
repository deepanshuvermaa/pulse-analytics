/**
 * Enhanced measurement: outbound links, file downloads, site search, 404s and
 * engaged time. The tracker records these automatically (see public/t.js); this
 * module turns them into reports. Every query goes through eventConditions, so
 * bot and zero-pageview sessions are excluded like everywhere else.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { eventConditions, type Filters } from './filters.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;

async function rows(statement: SQL): Promise<Row[]> {
  return (await db.execute(statement)) as unknown as Row[];
}

const n = (v: unknown) => Number(v ?? 0) || 0;

function scope(projectId: string, range: DayRange, filters: Filters, type: string) {
  return sql`e.project_id = ${projectId} AND e.type = ${type}
    AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
    AND ${eventConditions(filters, projectId)}`;
}

/** Top values of one payload key for one event type, with unique visitors. */
async function topByPayload(projectId: string, range: DayRange, filters: Filters, type: string, key: string, limit: number) {
  const list = await rows(sql`
    SELECT e.payload->>${key} AS value, COUNT(*) AS hits, COUNT(DISTINCT e.visitor_id) AS visitors
    FROM events e
    WHERE ${scope(projectId, range, filters, type)} AND e.payload->>${key} IS NOT NULL
    GROUP BY 1 ORDER BY hits DESC LIMIT ${limit}
  `);
  return list.map((r) => ({ value: String(r.value), hits: n(r.hits), visitors: n(r.visitors) }));
}

export async function interactions(projectId: string, range: DayRange, filters: Filters, limit = 50) {
  const [outbound, downloads, searches, notFound, engagement] = await Promise.all([
    topByPayload(projectId, range, filters, 'outbound', 'url', limit),
    topByPayload(projectId, range, filters, 'download', 'url', limit),
    topByPayload(projectId, range, filters, 'site_search', 'term', limit),
    rows(sql`
      SELECT e.path AS path, COUNT(*) AS hits, COUNT(DISTINCT e.visitor_id) AS visitors,
             (ARRAY_AGG(e.referrer_host ORDER BY e.timestamp DESC) FILTER (WHERE e.referrer_host IS NOT NULL))[1] AS last_referrer
      FROM events e
      WHERE ${scope(projectId, range, filters, 'not_found')}
      GROUP BY e.path ORDER BY hits DESC LIMIT ${limit}
    `),
    // session_end carries the page it closed in payload.path; the event's own path
    // can already be the next route on an SPA navigation.
    rows(sql`
      SELECT COALESCE(e.payload->>'path', e.path) AS path,
             AVG((e.payload->>'engaged_sec')::numeric) AS avg_engaged,
             PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY (e.payload->>'engaged_sec')::numeric) AS median_engaged,
             COUNT(*) AS samples
      FROM events e
      WHERE ${scope(projectId, range, filters, 'session_end')}
        AND (e.payload->>'engaged_sec') ~ '^[0-9]+(\\.[0-9]+)?$'
      GROUP BY 1 ORDER BY samples DESC LIMIT ${limit}
    `),
  ]);

  return {
    outbound: outbound.map((r) => ({ url: r.value, clicks: r.hits, visitors: r.visitors })),
    downloads: downloads.map((r) => ({ url: r.value, file: fileName(r.value), downloads: r.hits, visitors: r.visitors })),
    searches: searches.map((r) => ({ term: r.value, searches: r.hits, visitors: r.visitors })),
    notFound: notFound.map((r) => ({
      path: String(r.path ?? '/'), hits: n(r.hits), visitors: n(r.visitors),
      lastReferrer: r.last_referrer ? String(r.last_referrer) : null,
    })),
    engagement: engagement.map((r) => ({
      path: String(r.path ?? '/'),
      avgEngagedSec: Math.round(n(r.avg_engaged)),
      medianEngagedSec: Math.round(n(r.median_engaged)),
      samples: n(r.samples),
    })),
  };
}

export function fileName(url: string): string {
  try {
    const last = new URL(url, 'https://x.invalid').pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : url;
  } catch {
    return url;
  }
}

/**
 * Scroll map for one page: the share of page views that brought each 5% band
 * of the page on screen, plus the average fold (how much of the page the first
 * screen shows). Uses seen_pct from session_end, so a view that never scrolled
 * still counts its first screen as seen.
 */
export async function scrollMap(projectId: string, range: DayRange, filters: Filters, path: string) {
  const where = sql`${scope(projectId, range, { ...filters, path: undefined }, 'session_end')}
    AND COALESCE(e.payload->>'path', e.path) = ${path}
    AND (e.payload->>'seen_pct') ~ '^[0-9]+(\\.[0-9]+)?$'`;
  const [bands, [totals]] = await Promise.all([
    rows(sql`
      SELECT LEAST(100, FLOOR((e.payload->>'seen_pct')::numeric / 5) * 5)::int AS band, COUNT(*) AS views
      FROM events e WHERE ${where}
      GROUP BY 1
    `),
    rows(sql`
      SELECT COUNT(*) AS views,
             AVG(LEAST(100, 100.0 * (e.payload->>'vh')::numeric / NULLIF((e.payload->>'dh')::numeric, 0)))
               FILTER (WHERE (e.payload->>'vh') ~ '^[0-9]+$' AND (e.payload->>'dh') ~ '^[0-9]+$') AS fold
      FROM events e WHERE ${where}
    `),
  ]);
  return buildScrollMap(bands.map((b) => ({ band: n(b.band), views: n(b.views) })), n(totals?.views), totals?.fold);
}

/** Cumulative reach per 5% band: a view that saw 60% of the page reached every band up to 60. */
export function buildScrollMap(bands: Array<{ band: number; views: number }>, samples: number, fold: unknown) {
  const reach: Array<{ pct: number; reached: number }> = [];
  for (let pct = 0; pct <= 100; pct += 5) {
    const atLeast = bands.filter((b) => b.band >= pct).reduce((s, b) => s + b.views, 0);
    reach.push({ pct, reached: samples ? Math.round((atLeast / samples) * 1000) / 10 : 0 });
  }
  return {
    samples,
    foldPct: fold === null || fold === undefined ? null : Math.round(n(fold)),
    bands: reach,
  };
}
