/**
 * A/B experiment analysis. The tracker assigns a variant deterministically
 * (`pulse('variant', key, [...])`) and records an `exposure` event; a session
 * counts for the variant it was exposed to, and converts only if the goal is
 * hit after that exposure. Sessions that saw two variants are excluded.
 *
 * Each variant is compared with the first (control) using a two-proportion
 * z-test, Bonferroni-corrected for the number of comparisons, plus a 95%
 * interval on the difference. A sample-ratio-mismatch check flags broken
 * assignment (p < 0.001, the usual threshold), which invalidates the result.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { erf, twoProportionP } from './stats.js';
import { goalPredicate, type GoalRow } from '../workers/rollup.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;

/** Below this many sessions or conversions per arm, no verdict is given. */
export const MIN_SESSIONS = 100;
export const MIN_CONVERSIONS = 10;

/** Chi-square survival function for 1 to 3 degrees of freedom (up to 4 variants). */
export function chiSquareP(x: number, df: number): number {
  if (x <= 0) return 1;
  const erfc = 1 - erf(Math.sqrt(x / 2));
  if (df === 1) return erfc;
  if (df === 2) return Math.exp(-x / 2);
  if (df === 3) return Math.min(1, erfc + Math.sqrt((2 * x) / Math.PI) * Math.exp(-x / 2));
  throw new Error('chiSquareP supports 1 to 3 degrees of freedom');
}

export interface Arm { variant: string; sessions: number; conversions: number }

export function analyzeExperiment(arms: Arm[]) {
  const total = arms.reduce((s, a) => s + a.sessions, 0);
  const expected = arms.length ? total / arms.length : 0;
  const chi = expected ? arms.reduce((s, a) => s + (a.sessions - expected) ** 2 / expected, 0) : 0;
  const srmP = arms.length > 1 && total ? chiSquareP(chi, arms.length - 1) : 1;
  const comparisons = Math.max(arms.length - 1, 1);
  const control = arms[0];
  const rate = (a: Arm) => (a.sessions ? a.conversions / a.sessions : 0);
  const pct = (v: number) => Math.round(v * 10000) / 100;

  const variants = arms.map((a, i) => {
    const r = rate(a);
    const enough = a.sessions >= MIN_SESSIONS && a.conversions >= MIN_CONVERSIONS
      && control.sessions >= MIN_SESSIONS && control.conversions >= MIN_CONVERSIONS;
    if (i === 0) {
      return { ...a, conversionRate: pct(r), isControl: true, uplift: null, diffLow: null, diffHigh: null, pValue: null, verdict: 'control' as const };
    }
    const rc = rate(control);
    const se = Math.sqrt((r * (1 - r)) / Math.max(a.sessions, 1) + (rc * (1 - rc)) / Math.max(control.sessions, 1));
    const p = Math.min(1, twoProportionP(a.conversions, a.sessions, control.conversions, control.sessions) * comparisons);
    const verdict = !enough ? 'needs_data' as const
      : p < 0.05 ? (r > rc ? 'winning' as const : 'losing' as const)
        : 'inconclusive' as const;
    return {
      ...a,
      conversionRate: pct(r),
      isControl: false,
      uplift: rc ? Math.round(((r - rc) / rc) * 1000) / 10 : null,
      /** 95% interval on the difference in conversion rate, in percentage points. */
      diffLow: pct(r - rc - 1.96 * se),
      diffHigh: pct(r - rc + 1.96 * se),
      pValue: Math.round(p * 10000) / 10000,
      verdict,
    };
  });

  return {
    totalSessions: total,
    sampleRatioMismatch: srmP < 0.001,
    srmP: Math.round(srmP * 10000) / 10000,
    variants,
  };
}

export interface ExperimentDef { key: string; variants: string[]; goalId: string | null }

export async function experimentReport(projectId: string, range: DayRange, exp: ExperimentDef) {
  const [goal] = exp.goalId
    ? (await rows(sql`SELECT id::text, kind, match_value, match_type, value, threshold FROM goals WHERE project_id = ${projectId} AND id = ${exp.goalId}::uuid`)) as unknown as GoalRow[]
    : [];

  const exposures = sql`
    SELECT e.session_id, MIN(e.timestamp) AS exposed_at,
           MIN(e.payload->>'variant') AS variant, COUNT(DISTINCT e.payload->>'variant') AS seen
    FROM events e
    WHERE e.project_id = ${projectId} AND e.type = 'exposure' AND e.payload->>'experiment' = ${exp.key}
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND EXISTS (SELECT 1 FROM sessions hs WHERE hs.project_id = e.project_id AND hs.session_id = e.session_id
                  AND hs.is_bot = FALSE AND hs.pageview_count > 0)
    GROUP BY e.session_id`;

  // Converted = the goal was hit after the first exposure in that session.
  const converted = goal
    ? sql`EXISTS (SELECT 1 FROM events e WHERE e.project_id = ${projectId} AND e.session_id = x.session_id
                  AND e.timestamp >= x.exposed_at AND ${goalPredicate(goal)})`
    : sql`EXISTS (SELECT 1 FROM sessions s WHERE s.project_id = ${projectId} AND s.session_id = x.session_id AND s.converted)`;

  const list = await rows(sql`
    WITH x AS (${exposures})
    SELECT x.variant, COUNT(*) FILTER (WHERE x.seen = 1) AS sessions,
           COUNT(*) FILTER (WHERE x.seen = 1 AND ${converted}) AS conversions,
           COUNT(*) FILTER (WHERE x.seen > 1) AS mixed
    FROM x GROUP BY x.variant
  `);

  const byVariant = new Map(list.map((r) => [String(r.variant), r]));
  const arms: Arm[] = exp.variants.map((v) => ({
    variant: v,
    sessions: n(byVariant.get(v)?.sessions),
    conversions: n(byVariant.get(v)?.conversions),
  }));
  const unknown = list.filter((r) => !exp.variants.includes(String(r.variant))).reduce((s, r) => s + n(r.sessions), 0);
  const mixed = list.reduce((s, r) => s + n(r.mixed), 0);

  return {
    goalId: goal?.id ?? null,
    excludedMixedSessions: mixed,
    unknownVariantSessions: unknown,
    ...analyzeExperiment(arms),
  };
}
