/**
 * Behavioural insight queries — where users leave, and why.
 *
 * Layered exactly as the analysis is meant to be read:
 *   1. exitPages     — where they leave
 *   2. flow          — the journey that led there (Sankey edges)
 *   3. exitReasons   — which frustration signal preceded the exit
 *   4. segmentLift   — which audience is over-represented among the leavers
 *   5. retention     — who ever comes back
 */

import { db } from '../db/index.js';
import { sql, type SQL } from 'drizzle-orm';
import { sessionConditions, eventConditions, type Filters } from './filters.js';
import type { DayRange, ResolvedRange } from './time.js';
import { twoProportionP, isSignificant } from './stats.js';
import { todayIn, addDays } from './time.js';

type Row = Record<string, unknown>;

async function query(statement: SQL): Promise<Row[]> {
  return (await db.execute(statement)) as unknown as Row[];
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const round = (v: number, p = 1): number => Math.round(v * 10 ** p) / 10 ** p;

/** Signals attributed to an exit must have happened shortly before it. */
const EXIT_SIGNAL_WINDOW_SEC = 30;

// ─────────────────────────────────────────────────────────────
// 1. Exit pages
// ─────────────────────────────────────────────────────────────

export interface ExitPageRow {
  path: string;
  exits: number;
  views: number;
  exitRate: number;
  bounces: number;
  bounceRate: number;
  avgScrollAtExit: number;
  frustrationRate: number;
}

export async function exitPages(
  projectId: string,
  range: DayRange,
  filters: Filters,
  limit = 25,
): Promise<ExitPageRow[]> {
  const rows = await query(sql`
    WITH exits AS (
      SELECT s.exit_path AS path,
             COUNT(*) AS exits,
             COUNT(*) FILTER (WHERE s.is_bounce) AS bounces,
             COALESCE(AVG(s.max_scroll_depth), 0) AS avg_scroll,
             COUNT(*) FILTER (
               WHERE s.rage_clicks > 0 OR s.dead_clicks > 0 OR s.error_count > 0
                  OR s.quick_backs > 0 OR s.form_abandons > 0 OR s.was_slow
             ) AS frustrated
      FROM sessions s
      WHERE s.project_id = ${projectId}
        AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
        AND s.exit_path IS NOT NULL
        AND ${sessionConditions(filters)}
      GROUP BY s.exit_path
    ),
    views AS (
      SELECT e.path, COUNT(*) AS views
      FROM events e
      JOIN sessions s ON s.project_id = ${projectId} AND s.session_id = e.session_id
      WHERE e.project_id = ${projectId} AND e.type = 'pageview' AND e.path IS NOT NULL
        AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
        AND ${sessionConditions(filters)}
      GROUP BY e.path
    )
    SELECT x.path, x.exits, x.bounces, x.avg_scroll, x.frustrated,
           COALESCE(v.views, x.exits) AS views
    FROM exits x
    LEFT JOIN views v ON v.path = x.path
    ORDER BY x.exits DESC
    LIMIT ${limit}
  `);

  return rows.map((r) => {
    const exits = num(r.exits);
    const views = num(r.views);
    return {
      path: String(r.path),
      exits,
      views,
      exitRate: views ? round((exits / views) * 100) : 0,
      bounces: num(r.bounces),
      bounceRate: exits ? round((num(r.bounces) / exits) * 100) : 0,
      avgScrollAtExit: Math.round(num(r.avg_scroll)),
      frustrationRate: exits ? round((num(r.frustrated) / exits) * 100) : 0,
    };
  });
}

// ─────────────────────────────────────────────────────────────
// 2. Flow / path analysis
// ─────────────────────────────────────────────────────────────

export interface FlowNode { id: string; step: number; path: string; visits: number }
export interface FlowLink { source: number; target: number; value: number }

/**
 * Build a step-indexed Sankey graph. `direction: 'forward'` answers "where do
 * people go from here?"; `'reverse'` answers "what leads to here?".
 */
export async function flow(
  projectId: string,
  range: DayRange,
  filters: Filters,
  opts: { startPath?: string; depth?: number; direction?: 'forward' | 'reverse'; minCount?: number } = {},
): Promise<{ nodes: FlowNode[]; links: FlowLink[] }> {
  const depth = Math.min(Math.max(opts.depth ?? 4, 2), 8);
  const minCount = opts.minCount ?? 1;
  const direction = opts.direction ?? 'forward';

  // Ordered pageview sequences, capped at `depth` steps per session.
  const seqRows = await query(sql`
    WITH pv AS (
      SELECT e.session_id, e.path, e.timestamp, e.id,
             ROW_NUMBER() OVER (PARTITION BY e.session_id ORDER BY e.timestamp, e.id) AS step
      FROM events e
      JOIN sessions s ON s.project_id = ${projectId} AND s.session_id = e.session_id
      WHERE e.project_id = ${projectId} AND e.type = 'pageview' AND e.path IS NOT NULL
        AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
        AND ${sessionConditions(filters)}
    )
    SELECT session_id,
           ARRAY_AGG(path ORDER BY step) AS paths
    FROM pv
    GROUP BY session_id
  `);

  // Anchor each sequence so step 0 is the page under study.
  // Truncated paths end in `(continues)` so a session that kept going is not
  // drawn as an exit.
  const sequences: string[][] = [];
  for (const row of seqRows) {
    const raw = (row.paths as string[]) ?? [];
    if (!raw.length) continue;

    if (!opts.startPath) {
      const clipped = raw.slice(0, depth);
      sequences.push(raw.length > depth ? [...clipped, '(continues)'] : [...clipped, '(exit)']);
      continue;
    }

    const idx = direction === 'reverse' ? raw.lastIndexOf(opts.startPath) : raw.indexOf(opts.startPath);
    if (idx < 0) continue;

    if (direction === 'forward') {
      const tail = raw.slice(idx);
      const clipped = tail.slice(0, depth);
      sequences.push(tail.length > depth ? [...clipped, '(continues)'] : tail.length < depth ? [...clipped, '(exit)'] : clipped);
    } else {
      const head = raw.slice(0, idx + 1);
      const clipped = head.slice(-depth);
      const padded = clipped.length < depth ? ['(entry)', ...clipped] : clipped;
      sequences.push(padded.slice(-depth));
    }
  }

  // Count edges between consecutive steps.
  const nodeIndex = new Map<string, number>();
  const nodes: FlowNode[] = [];
  const linkCounts = new Map<string, number>();

  const nodeId = (step: number, path: string): number => {
    const key = `${step} ${path}`;
    let idx = nodeIndex.get(key);
    if (idx === undefined) {
      idx = nodes.length;
      nodeIndex.set(key, idx);
      nodes.push({ id: key, step, path, visits: 0 });
    }
    return idx;
  };

  for (const seq of sequences) {
    for (let i = 0; i < seq.length; i++) {
      nodes[nodeId(i, seq[i])].visits++;
      if (i + 1 < seq.length) {
        const from = nodeId(i, seq[i]);
        const to = nodeId(i + 1, seq[i + 1]);
        const key = `${from}>${to}`;
        linkCounts.set(key, (linkCounts.get(key) ?? 0) + 1);
      }
      // Nothing follows a terminal node.
      if (seq[i] === '(exit)' || seq[i] === '(continues)') break;
    }
  }

  const links: FlowLink[] = [...linkCounts.entries()]
    .map(([key, value]) => {
      const [source, target] = key.split('>').map(Number);
      return { source, target, value };
    })
    .filter((l) => l.value >= minCount)
    .sort((a, b) => b.value - a.value);

  return { nodes, links };
}

// ─────────────────────────────────────────────────────────────
// 3. Exit reason attribution
// ─────────────────────────────────────────────────────────────

export interface ExitReason {
  reason: string;
  label: string;
  sessions: number;
  share: number;
}

export interface ExitReasonReport {
  path: string;
  exits: number;
  reasons: ExitReason[];
  scrollBuckets: Array<{ bucket: string; sessions: number }>;
  topErrors: Array<{ message: string; sessions: number }>;
}

/**
 * For every session that ended on `path`, look back `EXIT_SIGNAL_WINDOW_SEC`
 * from the session end and attribute a cause. Sessions can carry more than one
 * signal, so shares intentionally sum above 100%.
 */
export async function exitReasons(
  projectId: string,
  range: DayRange,
  filters: Filters,
  path: string,
): Promise<ExitReasonReport> {
  const windowExpr = sql.raw(`interval '${EXIT_SIGNAL_WINDOW_SEC} seconds'`);

  const [totals] = await query(sql`
    WITH exiting AS (
      SELECT s.session_id, s.ended_at, s.max_scroll_depth, s.was_slow, s.is_bounce, s.duration_sec
      FROM sessions s
      WHERE s.project_id = ${projectId}
        AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
        AND s.exit_path = ${path}
        AND ${sessionConditions(filters)}
    ),
    signals AS (
      SELECT x.session_id,
             x.max_scroll_depth, x.was_slow, x.is_bounce, x.duration_sec,
             BOOL_OR(e.type = 'js_error')    AS had_error,
             BOOL_OR(e.type = 'rage_click')  AS had_rage,
             BOOL_OR(e.type = 'dead_click')  AS had_dead,
             BOOL_OR(e.type = 'form_abandon') AS had_form_abandon,
             BOOL_OR(e.type = 'quick_back')  AS had_quick_back
      FROM exiting x
      LEFT JOIN events e
        ON e.project_id = ${projectId}
       AND e.session_id = x.session_id
       AND e.timestamp >= x.ended_at - ${windowExpr}
       AND e.timestamp <= x.ended_at
      GROUP BY x.session_id, x.max_scroll_depth, x.was_slow, x.is_bounce, x.duration_sec
    )
    SELECT
      COUNT(*)                                             AS exits,
      COUNT(*) FILTER (WHERE had_error)                    AS errors,
      COUNT(*) FILTER (WHERE had_rage)                     AS rage,
      COUNT(*) FILTER (WHERE had_dead)                     AS dead,
      COUNT(*) FILTER (WHERE had_form_abandon)             AS form_abandon,
      COUNT(*) FILTER (WHERE had_quick_back)               AS quick_back,
      COUNT(*) FILTER (WHERE was_slow)                     AS slow,
      COUNT(*) FILTER (WHERE max_scroll_depth < 25 AND duration_sec < 15) AS immediate,
      COUNT(*) FILTER (WHERE max_scroll_depth >= 90)       AS read_everything,
      COUNT(*) FILTER (
        WHERE NOT COALESCE(had_error, FALSE) AND NOT COALESCE(had_rage, FALSE)
          AND NOT COALESCE(had_dead, FALSE) AND NOT COALESCE(had_form_abandon, FALSE)
          AND NOT COALESCE(had_quick_back, FALSE) AND NOT was_slow
      ) AS no_signal
    FROM signals
  `);

  const exits = num(totals?.exits);
  const mk = (reason: string, label: string, count: number): ExitReason => ({
    reason,
    label,
    sessions: count,
    share: exits ? round((count / exits) * 100) : 0,
  });

  const reasons = [
    mk('js_error', 'Hit a JavaScript error just before leaving', num(totals?.errors)),
    mk('rage_click', 'Rage-clicked — something looked clickable and was not', num(totals?.rage)),
    mk('dead_click', 'Clicked a dead element', num(totals?.dead)),
    mk('form_abandon', 'Abandoned a form', num(totals?.form_abandon)),
    mk('quick_back', 'Bounced straight back to the previous page', num(totals?.quick_back)),
    mk('slow', 'Page was slow (LCP over 2.5s)', num(totals?.slow)),
    mk('immediate', 'Left within 15s without scrolling — wrong page or wrong expectation', num(totals?.immediate)),
    mk('read_everything', 'Read to the bottom then left — no compelling next step', num(totals?.read_everything)),
    mk('no_signal', 'No frustration signal detected', num(totals?.no_signal)),
  ]
    .filter((r) => r.sessions > 0)
    .sort((a, b) => b.sessions - a.sessions);

  const scrollRows = await query(sql`
    SELECT CASE
             WHEN s.max_scroll_depth < 25 THEN '0-25%'
             WHEN s.max_scroll_depth < 50 THEN '25-50%'
             WHEN s.max_scroll_depth < 75 THEN '50-75%'
             WHEN s.max_scroll_depth < 90 THEN '75-90%'
             ELSE '90-100%'
           END AS bucket,
           COUNT(*) AS sessions
    FROM sessions s
    WHERE s.project_id = ${projectId}
      AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
      AND s.exit_path = ${path} AND ${sessionConditions(filters)}
    GROUP BY 1 ORDER BY 1
  `);

  const errorRows = await query(sql`
    SELECT COALESCE(e.payload->>'message', 'Unknown error') AS message,
           COUNT(DISTINCT e.session_id) AS sessions
    FROM events e
    JOIN sessions s ON s.project_id = ${projectId} AND s.session_id = e.session_id
    WHERE e.project_id = ${projectId} AND e.type = 'js_error'
      AND s.exit_path = ${path}
      AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
      AND ${sessionConditions(filters)}
    GROUP BY 1 ORDER BY sessions DESC LIMIT 5
  `);

  return {
    path,
    exits,
    reasons,
    scrollBuckets: scrollRows.map((r) => ({ bucket: String(r.bucket), sessions: num(r.sessions) })),
    topErrors: errorRows.map((r) => ({ message: String(r.message).slice(0, 300), sessions: num(r.sessions) })),
  };
}

// ─────────────────────────────────────────────────────────────
// 4. Segment lift — which audience over-indexes among the leavers
// ─────────────────────────────────────────────────────────────

const LIFT_DIMENSIONS: Array<[string, string]> = [
  ['device', 's.device'],
  ['browser', 's.browser'],
  ['os', 's.os'],
  ['country', 's.country'],
  ['source', 's.source'],
  ['channel', 's.channel'],
];

export interface LiftRow {
  dimension: string;
  value: string;
  targetShare: number;
  baselineShare: number;
  lift: number;
  targetSessions: number;
}

/**
 * Compare the composition of a target cohort (sessions exiting at `path`, or
 * non-converting sessions) against everything else. A lift of 4.1 means that
 * segment is 4.1× over-represented among the leavers — an actionable answer
 * rather than a generic metric.
 */
export async function segmentLift(
  projectId: string,
  range: DayRange,
  filters: Filters,
  target: { exitPath?: string; notConverted?: boolean },
  minSessions = 20,
): Promise<LiftRow[]> {
  const targetCondition = target.exitPath
    ? sql`s.exit_path = ${target.exitPath}`
    : sql`s.converted = FALSE`;

  const out: LiftRow[] = [];

  for (const [name, column] of LIFT_DIMENSIONS) {
    const col = sql.raw(column);
    const rows = await query(sql`
      WITH base AS (
        SELECT ${col} AS value, (${targetCondition}) AS in_target
        FROM sessions s
        WHERE s.project_id = ${projectId}
          AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
          AND ${col} IS NOT NULL AND ${col} <> ''
          AND ${sessionConditions(filters)}
      ),
      totals AS (
        SELECT COUNT(*) FILTER (WHERE in_target) AS target_total,
               COUNT(*) FILTER (WHERE NOT in_target) AS baseline_total
        FROM base
      )
      SELECT b.value,
             COUNT(*) FILTER (WHERE b.in_target) AS target_count,
             COUNT(*) FILTER (WHERE NOT b.in_target) AS baseline_count,
             MAX(t.target_total) AS target_total,
             MAX(t.baseline_total) AS baseline_total
      FROM base b CROSS JOIN totals t
      GROUP BY b.value
      HAVING COUNT(*) FILTER (WHERE b.in_target) >= ${minSessions}
    `);

    for (const r of rows) {
      const targetTotal = num(r.target_total);
      const baselineTotal = num(r.baseline_total);
      if (!targetTotal || !baselineTotal) continue;

      const targetShare = num(r.target_count) / targetTotal;
      const baselineShare = num(r.baseline_count) / baselineTotal;
      const p = twoProportionP(num(r.target_count), targetTotal, num(r.baseline_count), baselineTotal);
      if (!isSignificant(p)) continue;

      out.push({
        dimension: name,
        value: String(r.value),
        targetShare: round(targetShare * 100),
        baselineShare: round(baselineShare * 100),
        lift: baselineShare > 0 ? round(targetShare / baselineShare, 2) : round(targetShare * 100, 2),
        targetSessions: num(r.target_count),
      });
    }
  }

  return out
    .filter((r) => r.lift >= 1.3 || r.lift <= 0.7)
    .sort((a, b) => Math.abs(Math.log(Math.max(b.lift, 0.01))) - Math.abs(Math.log(Math.max(a.lift, 0.01))))
    .slice(0, 12);
}

// ─────────────────────────────────────────────────────────────
// 5. Retention cohorts
// ─────────────────────────────────────────────────────────────

export interface RetentionReport {
  /** Warns the caller that cookieless identity cannot see across days. */
  reliable: boolean;
  measurable: boolean;
  reason?: string;
  period: 'week' | 'day';
  cohorts: Array<{
    cohort: string;
    size: number;
    /** retained[n] = visitors active n periods after their first visit. */
    retained: Array<number | null>;
    rates: Array<number | null>;
  }>;
}

export async function retention(
  projectId: string,
  range: ResolvedRange,
  identityMode: string,
  period: 'week' | 'day' = 'week',
  maxPeriods = 8,
): Promise<RetentionReport> {
  const unit = sql.raw(`'${period}'`);
  const tz = range.tz;
  const periodDays = period === 'week' ? 7 : 1;

  const rows = await query(sql`
    WITH cohort AS (
      SELECT vp.visitor_id,
             date_trunc(${unit}, vp.first_seen_at AT TIME ZONE ${tz})::date AS cohort_start
      FROM visitor_profiles vp
      WHERE vp.project_id = ${projectId}
        AND vp.first_seen_at >= ${range.fromIso}::timestamptz AND vp.first_seen_at < ${range.toIso}::timestamptz
        AND EXISTS (
          SELECT 1 FROM sessions hs
          WHERE hs.project_id = vp.project_id AND hs.visitor_id = vp.visitor_id
            AND hs.is_bot = FALSE AND hs.pageview_count > 0
        )
    ),
    activity AS (
      SELECT dv.visitor_id, date_trunc(${unit}, dv.day::timestamp)::date AS active_start
      FROM daily_visitors dv
      WHERE dv.project_id = ${projectId} AND dv.day >= ${range.fromDate}::date
      GROUP BY dv.visitor_id, 2
    )
    SELECT c.cohort_start::text AS cohort,
           ((a.active_start - c.cohort_start) / ${periodDays})::int AS period_index,
           COUNT(DISTINCT c.visitor_id) AS visitors
    FROM cohort c
    JOIN activity a
      ON a.visitor_id = c.visitor_id
     AND a.active_start >= c.cohort_start
     -- Bound the window here rather than in HAVING: it is a row filter, not an
     -- aggregate filter, so it must not reference ungrouped columns after
     -- GROUP BY, and applying it first means fewer rows reach the aggregate.
     AND (a.active_start - c.cohort_start) <= ${maxPeriods * periodDays}
    GROUP BY 1, 2
    ORDER BY 1, 2
  `);

  const byCohort = new Map<string, number[]>();
  for (const r of rows) {
    const cohort = String(r.cohort);
    const idx = num(r.period_index);
    if (idx < 0 || idx > maxPeriods) continue;
    if (!byCohort.has(cohort)) byCohort.set(cohort, new Array(maxPeriods + 1).fill(0));
    byCohort.get(cohort)![idx] = num(r.visitors);
  }

  const today = todayIn(tz);
  const cohorts = [...byCohort.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cohort, retained]) => {
      const size = retained[0] || 0;
      const rates = retained.map((v, idx) => {
        const periodStart = period === 'week' ? addDays(cohort, idx * 7) : addDays(cohort, idx);
        if (periodStart > today) return null;
        return size ? round((v / size) * 100) : 0;
      });
      return {
        cohort,
        size,
        retained: retained.map((v, idx) => (rates[idx] === null ? null : v)),
        rates,
      };
    });

  const measurable = identityMode === 'persistent';
  return {
    reliable: measurable,
    measurable,
    reason: measurable ? undefined : 'Cookieless visitor ids rotate every day, so retention is not measurable. Switch the project to persistent identity to measure returning visitors.',
    period,
    cohorts: measurable ? cohorts : [],
  };
}

// ─────────────────────────────────────────────────────────────
// Frustration by page — feeds the "why" tab directly
// ─────────────────────────────────────────────────────────────

export async function frustrationByPage(projectId: string, range: DayRange, filters: Filters, limit = 20) {
  const rows = await query(sql`
    SELECT e.path,
           COUNT(*) FILTER (WHERE e.type = 'rage_click')   AS rage_clicks,
           COUNT(*) FILTER (WHERE e.type = 'dead_click')   AS dead_clicks,
           COUNT(*) FILTER (WHERE e.type = 'js_error')     AS errors,
           COUNT(*) FILTER (WHERE e.type = 'quick_back')   AS quick_backs,
           COUNT(*) FILTER (WHERE e.type = 'form_abandon') AS form_abandons,
           COUNT(DISTINCT e.session_id)                    AS sessions
    FROM events e
    WHERE e.project_id = ${projectId}
      AND e.type IN ('rage_click','dead_click','js_error','quick_back','form_abandon')
      AND e.path IS NOT NULL
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND ${eventConditions(filters, projectId)}
    GROUP BY e.path
    ORDER BY (COUNT(*) FILTER (WHERE e.type = 'rage_click')
            + COUNT(*) FILTER (WHERE e.type = 'js_error')
            + COUNT(*) FILTER (WHERE e.type = 'dead_click')) DESC
    LIMIT ${limit}
  `);

  return rows.map((r) => ({
    path: String(r.path),
    rageClicks: num(r.rage_clicks),
    deadClicks: num(r.dead_clicks),
    errors: num(r.errors),
    quickBacks: num(r.quick_backs),
    formAbandons: num(r.form_abandons),
    sessions: num(r.sessions),
  }));
}

/** Which form field people abandon on — the field that is killing signups. */
export async function formAbandonment(projectId: string, range: DayRange, limit = 20, filters: Filters = {}) {
  const rows = await query(sql`
    SELECT e.path,
           COALESCE(e.payload->>'form', '(unnamed form)') AS form,
           COALESCE(e.payload->>'last_field', '(unknown)') AS last_field,
           COUNT(*) AS abandons,
           COUNT(DISTINCT e.session_id) AS sessions
    FROM events e
    WHERE e.project_id = ${projectId} AND e.type = 'form_abandon'
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND ${eventConditions(filters, projectId)}
    GROUP BY 1, 2, 3
    ORDER BY abandons DESC
    LIMIT ${limit}
  `);

  const [rates] = await query(sql`
    SELECT COUNT(*) FILTER (WHERE start_at IS NOT NULL) AS starts,
           COUNT(*) FILTER (WHERE start_at IS NOT NULL AND submit_at > start_at) AS submits
    FROM (
      SELECT e.session_id,
             MIN(e.timestamp) FILTER (WHERE e.type = 'form_start') AS start_at,
             MIN(e.timestamp) FILTER (WHERE e.type = 'form_submit') AS submit_at
      FROM events e
      WHERE e.project_id = ${projectId}
        AND e.type IN ('form_start', 'form_submit')
        AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
        AND ${eventConditions(filters, projectId)}
      GROUP BY e.session_id
    ) forms
  `);

  const starts = num(rates?.starts);
  const submits = num(rates?.submits);

  return {
    starts,
    submits,
    completionRate: starts ? round((submits / starts) * 100) : 0,
    byField: rows.map((r) => ({
      path: String(r.path),
      form: String(r.form),
      lastField: String(r.last_field),
      abandons: num(r.abandons),
      sessions: num(r.sessions),
    })),
  };
}
