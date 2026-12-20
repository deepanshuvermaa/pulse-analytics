/**
 * Custom event property reports: which properties an event carries, and how
 * its count, visitors and conversion rate split by one property's values.
 * `pulse('signup', { plan: 'pro' })` becomes "signups by plan".
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { eventConditions, type Filters } from './filters.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;

export const PROP_KEY = /^[\w.-]{1,40}$/;

function scope(projectId: string, range: DayRange, filters: Filters, name: string) {
  return sql`e.project_id = ${projectId} AND e.type = 'custom' AND e.name = ${name}
    AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
    AND ${eventConditions(filters, projectId)}`;
}

export async function eventProperties(projectId: string, range: DayRange, filters: Filters, name: string) {
  const list = await rows(sql`
    SELECT k.key AS key, COUNT(*) AS events
    FROM events e
    CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(e.payload) = 'object' THEN e.payload ELSE '{}'::jsonb END) AS k(key)
    WHERE ${scope(projectId, range, filters, name)}
    GROUP BY k.key ORDER BY events DESC LIMIT 50
  `);
  return list.map((r) => ({ key: String(r.key), events: n(r.events) }));
}

export async function eventPropertyBreakdown(
  projectId: string, range: DayRange, filters: Filters, name: string, key: string, limit = 50,
) {
  const list = await rows(sql`
    SELECT COALESCE(e.payload->>${key}, '(not set)') AS value,
           COUNT(*) AS events,
           COUNT(DISTINCT e.visitor_id) AS visitors,
           COUNT(DISTINCT e.session_id) AS sessions,
           COUNT(DISTINCT e.session_id) FILTER (WHERE s.converted) AS converted_sessions
    FROM events e
    JOIN sessions s ON s.project_id = e.project_id AND s.session_id = e.session_id
    WHERE ${scope(projectId, range, filters, name)}
    GROUP BY 1 ORDER BY events DESC LIMIT ${limit}
  `);
  return list.map((r) => {
    const sessions = n(r.sessions);
    return {
      value: String(r.value),
      events: n(r.events),
      visitors: n(r.visitors),
      sessions,
      conversionRate: sessions ? Math.round((n(r.converted_sessions) / sessions) * 1000) / 10 : 0,
    };
  });
}
