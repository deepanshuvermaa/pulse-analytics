/**
 * Conversion correlation: which pages, custom events, event properties and
 * audience traits go with converting on a goal, and which go with not.
 *
 * Only what happened before the conversion counts. Otherwise the thank-you
 * page would top the list every time. Each candidate gets an odds ratio and a
 * two-proportion p-value, and the p-values are corrected for the number of
 * candidates tested (Benjamini-Hochberg). The result is still correlation:
 * the UI says so.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { sessionConditions, type Filters } from './filters.js';
import { twoProportionP } from './stats.js';
import { goalPredicate, type GoalRow } from '../workers/rollup.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;

export interface Candidate { signal: string; sessions: number; conversions: number }
export interface Signal {
  kind: string;
  label: string;
  sessions: number;
  conversions: number;
  rateWith: number;
  rateWithout: number;
  oddsRatio: number;
  q: number;
}

const MIN_SUPPORT = 10;

/** Benjamini-Hochberg adjusted p-values, in input order. */
export function benjaminiHochberg(pValues: number[]): number[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const q = new Array<number>(m);
  let running = 1;
  for (let k = m - 1; k >= 0; k--) {
    running = Math.min(running, (order[k].p * m) / (k + 1));
    q[order[k].i] = running;
  }
  return q;
}

/** Score candidates against the totals; keeps those significant after correction. */
export function rankSignals(candidates: Candidate[], total: number, converted: number, alpha = 0.05) {
  const usable = candidates.filter((c) => c.sessions >= MIN_SUPPORT && total - c.sessions >= MIN_SUPPORT);
  const scored = usable.map((c) => {
    const withoutSessions = total - c.sessions;
    const withoutConv = converted - c.conversions;
    // Haldane correction keeps the ratio finite when a cell is zero.
    const odds = ((c.conversions + 0.5) / (c.sessions - c.conversions + 0.5))
      / ((withoutConv + 0.5) / (withoutSessions - withoutConv + 0.5));
    return {
      c,
      odds,
      p: twoProportionP(c.conversions, c.sessions, withoutConv, withoutSessions),
      rateWith: c.conversions / c.sessions,
      rateWithout: withoutSessions ? withoutConv / withoutSessions : 0,
    };
  });
  const q = benjaminiHochberg(scored.map((s) => s.p));
  const pct = (v: number) => Math.round(v * 1000) / 10;
  const significant: Signal[] = scored
    .map((s, i) => ({ s, q: q[i] }))
    .filter(({ q: qi }) => qi < alpha)
    .map(({ s, q: qi }) => {
      const at = s.c.signal.indexOf(':');
      return {
        kind: s.c.signal.slice(0, at),
        label: s.c.signal.slice(at + 1),
        sessions: s.c.sessions,
        conversions: s.c.conversions,
        rateWith: pct(s.rateWith),
        rateWithout: pct(s.rateWithout),
        oddsRatio: Math.round(s.odds * 100) / 100,
        q: Math.round(qi * 10000) / 10000,
      };
    });
  return {
    tested: scored.length,
    positive: significant.filter((x) => x.oddsRatio > 1).sort((a, b) => b.oddsRatio - a.oddsRatio).slice(0, 15),
    negative: significant.filter((x) => x.oddsRatio < 1).sort((a, b) => a.oddsRatio - b.oddsRatio).slice(0, 15),
  };
}

export async function correlation(projectId: string, range: DayRange, filters: Filters, goalId: string) {
  const [goal] = await rows(sql`
    SELECT id::text, kind, match_value, match_type, value, threshold FROM goals
    WHERE project_id = ${projectId} AND id = ${goalId}::uuid
  `) as unknown as GoalRow[];
  if (!goal) return null;

  const scope = sql`
    WITH base AS (
      SELECT s.session_id, (s.goals_hit ? ${goal.id}) AS conv,
             s.channel, s.device, s.country, s.browser, s.entry_path
      FROM sessions s
      WHERE s.project_id = ${projectId}
        AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
        AND ${sessionConditions(filters)}
    ),
    conv_at AS (
      SELECT e.session_id, MIN(e.timestamp) AS at
      FROM events e
      WHERE e.project_id = ${projectId}
        AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz + interval '1 day'
        AND e.session_id IN (SELECT session_id FROM base WHERE conv)
        AND ${goalPredicate(goal)}
      GROUP BY e.session_id
    ),
    before AS (
      SELECT e.session_id, e.type, e.path, e.name, e.payload
      FROM events e
      JOIN base b ON b.session_id = e.session_id
      LEFT JOIN conv_at c ON c.session_id = e.session_id
      WHERE e.project_id = ${projectId}
        AND e.type IN ('pageview', 'custom')
        AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz + interval '1 day'
        AND (c.at IS NULL OR e.timestamp < c.at)
    ),
    signals AS (
      SELECT DISTINCT session_id, 'page:' || path AS signal FROM before WHERE type = 'pageview' AND path IS NOT NULL
      UNION
      SELECT DISTINCT session_id, 'event:' || name FROM before WHERE type = 'custom' AND name IS NOT NULL
      UNION
      SELECT DISTINCT b.session_id, 'property:' || b.name || ' ' || kv.key || ' = ' || LEFT(kv.value, 60)
      FROM before b
      CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(b.payload) = 'object' THEN b.payload ELSE '{}'::jsonb END) kv
      WHERE b.type = 'custom' AND b.name IS NOT NULL AND kv.value IS NOT NULL
      UNION
      SELECT session_id, 'channel:' || channel FROM base WHERE channel IS NOT NULL
      UNION
      SELECT session_id, 'device:' || device FROM base WHERE device IS NOT NULL
      UNION
      SELECT session_id, 'country:' || country FROM base WHERE country IS NOT NULL
      UNION
      SELECT session_id, 'browser:' || browser FROM base WHERE browser IS NOT NULL
      UNION
      SELECT session_id, 'entry:' || entry_path FROM base WHERE entry_path IS NOT NULL
    )`;

  const [[totals], candidates] = await Promise.all([
    rows(sql`${scope} SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE conv) AS converted FROM base`),
    rows(sql`${scope}
      SELECT sg.signal, COUNT(*) AS sessions, COUNT(*) FILTER (WHERE b.conv) AS conversions
      FROM signals sg JOIN base b ON b.session_id = sg.session_id
      GROUP BY sg.signal
      HAVING COUNT(*) >= ${MIN_SUPPORT}
      ORDER BY sessions DESC
      LIMIT 400`),
  ]);

  const total = n(totals?.total);
  const converted = n(totals?.converted);
  return {
    goal: { id: goal.id },
    sessions: total,
    conversions: converted,
    conversionRate: total ? Math.round((converted / total) * 1000) / 10 : 0,
    ...rankSignals(candidates.map((r) => ({ signal: String(r.signal), sessions: n(r.sessions), conversions: n(r.conversions) })), total, converted),
  };
}
