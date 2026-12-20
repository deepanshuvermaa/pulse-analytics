/**
 * Form analytics: per form, how many start, submit and abandon it; per field,
 * how long people spend, how often they come back to it, how often the
 * browser rejects it, and how often it is the last field before giving up.
 * Built from the `fields` summary the tracker attaches to form_submit and
 * form_abandon (field names and timings only, never values).
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { eventConditions, type Filters } from './filters.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

function scope(projectId: string, range: DayRange, filters: Filters) {
  return sql`e.project_id = ${projectId}
    AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
    AND ${eventConditions(filters, projectId)}`;
}

/** Tracker field entries, defensively typed: a hand-crafted payload must not break the report. */
const FIELDS = sql`jsonb_array_elements(CASE WHEN jsonb_typeof(e.payload->'fields') = 'array' THEN e.payload->'fields' ELSE '[]'::jsonb END)`;
const INT = (key: string) => sql`CASE WHEN (x.value->>${key}) ~ '^[0-9]{1,9}$' THEN (x.value->>${key})::int END`;

export async function formsOverview(projectId: string, range: DayRange, filters: Filters, limit = 30) {
  const list = await rows(sql`
    SELECT COALESCE(e.payload->>'form', '(unnamed form)') AS form,
           COUNT(*) FILTER (WHERE e.type = 'form_start') AS starts,
           COUNT(*) FILTER (WHERE e.type = 'form_submit') AS submits,
           COUNT(*) FILTER (WHERE e.type = 'form_abandon') AS abandons,
           AVG((SELECT SUM(${INT('ms')}) FROM ${FIELDS} AS x)) FILTER (WHERE e.type = 'form_submit') AS avg_complete_ms
    FROM events e
    WHERE ${scope(projectId, range, filters)} AND e.type IN ('form_start', 'form_submit', 'form_abandon')
    GROUP BY 1 ORDER BY starts DESC, submits DESC LIMIT ${limit}
  `);
  return list.map((r) => {
    const starts = n(r.starts);
    const submits = n(r.submits);
    return {
      form: String(r.form),
      starts,
      submits,
      abandons: n(r.abandons),
      completionRate: pct(Math.min(submits, starts), starts),
      avgCompleteSec: r.avg_complete_ms === null || r.avg_complete_ms === undefined ? null : Math.round(n(r.avg_complete_ms) / 1000),
    };
  });
}

export async function formFieldReport(projectId: string, range: DayRange, filters: Filters, form: string) {
  const list = await rows(sql`
    SELECT x.value->>'f' AS field,
           AVG(x.ordinality) AS position,
           COUNT(*) AS interactions,
           AVG(${INT('ms')}) AS avg_ms,
           COUNT(*) FILTER (WHERE ${INT('n')} > 1) AS refocused,
           COUNT(*) FILTER (WHERE ${INT('inv')} > 0) AS invalid,
           COUNT(*) FILTER (WHERE x.value->>'ch' = 'true') AS edited,
           COUNT(*) FILTER (WHERE e.type = 'form_abandon' AND e.payload->>'last_field' = x.value->>'f') AS dropoffs
    FROM events e
    CROSS JOIN LATERAL ${FIELDS} WITH ORDINALITY AS x(value, ordinality)
    WHERE ${scope(projectId, range, filters)}
      AND e.type IN ('form_submit', 'form_abandon')
      AND COALESCE(e.payload->>'form', '(unnamed form)') = ${form}
      AND x.value->>'f' IS NOT NULL
    GROUP BY 1 ORDER BY position, interactions DESC LIMIT 30
  `);
  return list.map((r) => {
    const interactions = n(r.interactions);
    return {
      field: String(r.field),
      interactions,
      avgTimeSec: Math.round(n(r.avg_ms) / 100) / 10,
      refocusRate: pct(n(r.refocused), interactions),
      invalidRate: pct(n(r.invalid), interactions),
      leftBlankRate: pct(interactions - n(r.edited), interactions),
      dropoffs: n(r.dropoffs),
    };
  });
}
