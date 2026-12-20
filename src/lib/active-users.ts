/**
 * Active users, stickiness and lifecycle, all from the daily_visitors rollup
 * (already bot-free and limited to visits with a pageview).
 *
 * Only DAU is honest in cookieless mode: visitor ids rotate every day, so one
 * person seen on 7 days counts as 7 weekly users and every visit is "new".
 * Everything that spans days is withheld there instead of shown wrong.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;

/** Stickiness buckets: "active on 1 day", ... "on 7+ days". */
const STICKY_CAP = 7;

export interface LifecycleWeek { week: string; new: number; returning: number; resurrecting: number; dormant: number }

export async function activeUsers(projectId: string, range: DayRange, identityMode: string) {
  const reliable = identityMode === 'persistent';

  const series = await rows(sql`
    WITH days AS (
      SELECT generate_series(${range.fromDate}::date, ${range.toDate}::date, interval '1 day')::date AS d
    )
    SELECT d::text AS day,
      (SELECT COUNT(*) FROM daily_visitors dv WHERE dv.project_id = ${projectId} AND dv.day = d) AS dau
      ${reliable ? sql`,
      (SELECT COUNT(DISTINCT visitor_id) FROM daily_visitors dv
        WHERE dv.project_id = ${projectId} AND dv.day > d - 7 AND dv.day <= d) AS wau,
      (SELECT COUNT(DISTINCT visitor_id) FROM daily_visitors dv
        WHERE dv.project_id = ${projectId} AND dv.day > d - 30 AND dv.day <= d) AS mau` : sql``}
    FROM days ORDER BY d
  `);

  const points = series.map((r) => ({
    day: String(r.day),
    dau: n(r.dau),
    wau: reliable ? n(r.wau) : null,
    mau: reliable ? n(r.mau) : null,
  }));

  if (!reliable) {
    return {
      reliable,
      reason: 'Cookieless visitor ids rotate every day, so weekly and monthly users, stickiness and lifecycle are not measurable. Switch the project to persistent identity to see them.',
      series: points, stickiness: [], lifecycle: [] as LifecycleWeek[], dauMau: null,
    };
  }

  const [sticky, lifecycleRows] = await Promise.all([
    rows(sql`
      SELECT LEAST(days, ${STICKY_CAP}) AS days, COUNT(*) AS visitors
      FROM (
        SELECT visitor_id, COUNT(*) AS days FROM daily_visitors
        WHERE project_id = ${projectId} AND day BETWEEN ${range.fromDate}::date AND ${range.toDate}::date
        GROUP BY visitor_id
      ) v
      GROUP BY 1 ORDER BY 1
    `),
    // One row per visitor-week, then each active week is classified against the
    // week before it. Dormant = active last week, gone this week.
    rows(sql`
      WITH act AS (
        SELECT DISTINCT visitor_id, date_trunc('week', day::timestamp)::date AS wk
        FROM daily_visitors
        WHERE project_id = ${projectId}
          AND day >= date_trunc('week', ${range.fromDate}::date::timestamp)::date - 7
          AND day <= ${range.toDate}::date
      ),
      firsts AS (
        SELECT visitor_id, date_trunc('week', MIN(day)::timestamp)::date AS first_wk
        FROM daily_visitors
        WHERE project_id = ${projectId} AND visitor_id IN (SELECT visitor_id FROM act)
        GROUP BY visitor_id
      ),
      classified AS (
        SELECT a.wk,
               CASE WHEN f.first_wk = a.wk THEN 'new'
                    WHEN p.visitor_id IS NOT NULL THEN 'returning'
                    ELSE 'resurrecting' END AS kind
        FROM act a
        JOIN firsts f ON f.visitor_id = a.visitor_id
        LEFT JOIN act p ON p.visitor_id = a.visitor_id AND p.wk = a.wk - 7
      ),
      dormant AS (
        SELECT p.wk + 7 AS wk, COUNT(*) AS dormant
        FROM act p
        LEFT JOIN act nx ON nx.visitor_id = p.visitor_id AND nx.wk = p.wk + 7
        WHERE nx.visitor_id IS NULL
        GROUP BY 1
      )
      SELECT w.wk::text AS week,
             COUNT(*) FILTER (WHERE c.kind = 'new') AS new,
             COUNT(*) FILTER (WHERE c.kind = 'returning') AS returning,
             COUNT(*) FILTER (WHERE c.kind = 'resurrecting') AS resurrecting,
             COALESCE(MAX(d.dormant), 0) AS dormant
      FROM (SELECT DISTINCT wk FROM act
            WHERE wk >= date_trunc('week', ${range.fromDate}::date::timestamp)::date) w
      LEFT JOIN classified c ON c.wk = w.wk
      LEFT JOIN dormant d ON d.wk = w.wk
      GROUP BY w.wk ORDER BY w.wk
    `),
  ]);

  const last = points[points.length - 1];
  const avgDau = points.length ? points.reduce((s, p) => s + p.dau, 0) / points.length : 0;

  return {
    reliable,
    reason: undefined,
    series: points,
    stickiness: sticky.map((r) => ({ days: n(r.days), visitors: n(r.visitors), capped: n(r.days) >= STICKY_CAP })),
    lifecycle: lifecycleRows.map((r): LifecycleWeek => ({
      week: String(r.week), new: n(r.new), returning: n(r.returning), resurrecting: n(r.resurrecting), dormant: n(r.dormant),
    })),
    /** Average DAU over the range divided by MAU on its last day, in %. */
    dauMau: last?.mau ? Math.round((avgDau / last.mau) * 1000) / 10 : null,
  };
}
