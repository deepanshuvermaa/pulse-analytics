/**
 * Trends builder: a small, whitelisted query language compiled to SQL over the
 * events table. A query is up to four series (an event and how to count it),
 * an optional breakdown, and a chart type. Range and segment filters come from
 * the dashboard controls, so a saved insight follows whatever period is viewed.
 */

import { z } from 'zod';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { eventConditions, dimensionColumn, type Filters } from './filters.js';
import { PROP_KEY } from './event-props.js';
import { bucketKeys, bucketKeyOf, type ResolvedRange } from './time.js';

/** Collector event types a series may count, written `$type`. Anything else is a custom event name. */
export const BUILTIN_EVENTS = [
  'pageview', 'click', 'rage_click', 'dead_click', 'js_error', 'form_start', 'form_submit',
  'form_abandon', 'quick_back', 'outbound', 'download', 'site_search', 'not_found',
  'identify', 'exposure', 'survey',
] as const;

const TOP_BREAKDOWNS = 5;
const OTHER = '(other)';
const NONE = '(none)';

export const trendQuerySchema = z.object({
  series: z.array(z.object({
    event: z.string().trim().min(1).max(121),
    math: z.enum(['total', 'visitors', 'sessions']).default('total'),
  })).min(1).max(4),
  /** A session dimension (channel, country, …), `path`, or `prop:<key>` for a custom-event property. */
  breakdown: z.string().max(60).nullish()
    .refine((b) => !b || b === 'path' || dimensionColumn(b) !== null || (b.startsWith('prop:') && PROP_KEY.test(b.slice(5))), 'Unknown breakdown'),
  chart: z.enum(['line', 'bar', 'table', 'number']).default('line'),
  // Top five plus "other" per series; several broken-down series would be unreadable.
}).refine((q) => !q.breakdown || q.series.length === 1, 'A breakdown applies to a single series');

export type TrendQuery = z.infer<typeof trendQuerySchema>;

function eventMatch(event: string): SQL {
  if (event.startsWith('$')) {
    const type = event.slice(1);
    if ((BUILTIN_EVENTS as readonly string[]).includes(type)) return sql`e.type = ${type}`;
  }
  return sql`e.type = 'custom' AND e.name = ${event.slice(0, 120)}`;
}

function breakdownExpr(breakdown: string | null | undefined): SQL {
  if (!breakdown) return sql`''`;
  if (breakdown === 'path') return sql`e.path`;
  if (breakdown.startsWith('prop:')) return sql`e.payload->>${breakdown.slice(5)}`;
  // Session attributes, so `channel` means how the visit arrived, not a per-event guess.
  return sql`s.${sql.raw(dimensionColumn(breakdown) ?? 'session_id')}`;
}

const MATH: Record<TrendQuery['series'][number]['math'], SQL> = {
  total: sql`COUNT(*)`,
  visitors: sql`COUNT(DISTINCT visitor_id)`,
  sessions: sql`COUNT(DISTINCT session_id)`,
};

export interface TrendSeries {
  event: string;
  math: string;
  breakdown: string | null;
  values: number[];
  total: number;
}

export async function runTrend(projectId: string, range: ResolvedRange, filters: Filters, q: TrendQuery) {
  const granularity = range.granularity;
  const unit = sql.raw(`'${granularity}'`);
  const fmt = granularity === 'hour' ? 'YYYY-MM-DD"T"HH24:00:00' : 'YYYY-MM-DD';
  const keys = bucketKeys(range, granularity, range.tz);
  const index = new Map(keys.map((k, i) => [k, i]));
  const needsSession = !!q.breakdown && dimensionColumn(q.breakdown) !== null;

  // User-composed queries get a hard ceiling so one heavy chart cannot stall the database.
  const results = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '20s'`);
    const out: Array<Array<Record<string, unknown>>> = [];
    for (const s of q.series) {
      out.push((await tx.execute(sql`
        WITH base AS (
          SELECT to_char(date_trunc(${unit}, e.timestamp AT TIME ZONE ${range.tz}), ${fmt}) AS bucket,
                 COALESCE(${breakdownExpr(q.breakdown)}, ${NONE}) AS dim,
                 e.visitor_id, e.session_id
          FROM events e
          ${needsSession ? sql`JOIN sessions s ON s.project_id = e.project_id AND s.session_id = e.session_id` : sql``}
          WHERE e.project_id = ${projectId}
            AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
            AND ${eventMatch(s.event)}
            AND ${eventConditions(filters, projectId)}
        ),
        top AS (SELECT dim FROM base GROUP BY dim ORDER BY COUNT(*) DESC, dim LIMIT ${TOP_BREAKDOWNS}),
        labeled AS (
          SELECT bucket, CASE WHEN dim IN (SELECT dim FROM top) THEN dim ELSE ${OTHER} END AS dim, visitor_id, session_id
          FROM base
        )
        SELECT bucket, dim, ${MATH[s.math]} AS value
        FROM labeled
        GROUP BY GROUPING SETS ((bucket, dim), (dim))
      `)) as unknown as Array<Record<string, unknown>>);
    }
    return out;
  });

  const series: TrendSeries[] = [];
  q.series.forEach((s, i) => {
    const byDim = new Map<string, TrendSeries>();
    for (const row of results[i]) {
      const dim = String(row.dim ?? '');
      let entry = byDim.get(dim);
      if (!entry) {
        entry = { event: s.event, math: s.math, breakdown: q.breakdown ? dim : null, values: keys.map(() => 0), total: 0 };
        byDim.set(dim, entry);
      }
      const value = Number(row.value) || 0;
      // The (dim) grouping set has no bucket: it is the whole-range figure, which
      // for distinct counts is not the sum of the buckets.
      if (row.bucket === null || row.bucket === undefined) entry.total = value;
      else {
        const at = index.get(bucketKeyOf(row.bucket, granularity));
        if (at !== undefined) entry.values[at] = value;
      }
    }
    if (!byDim.size) byDim.set('', { event: s.event, math: s.math, breakdown: null, values: keys.map(() => 0), total: 0 });
    series.push(...[...byDim.values()].sort((a, b) => (a.breakdown === OTHER ? 1 : b.breakdown === OTHER ? -1 : b.total - a.total)));
  });

  return { granularity, buckets: keys, series };
}
