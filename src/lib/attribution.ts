/**
 * Multi-touch attribution: which channels, sources or campaigns get credit for
 * a goal's conversions, under five models, plus the most common paths.
 *
 * A path is every session the same visitor had inside the lookback window, up
 * to and including the converting one. In cookieless mode ids rotate daily, so
 * paths only ever span one day; the report says so instead of hiding it.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { sessionConditions, type Filters } from './filters.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];

export const ATTRIBUTION_DIMENSIONS = { channel: 'channel', source: 'source', campaign: 'utm_campaign' } as const;
export type AttributionDimension = keyof typeof ATTRIBUTION_DIMENSIONS;

/** Cap on converting sessions read per request; the response says when it is hit. */
const MAX_CONVERSIONS = 20_000;

export interface Touch { at: number; value: string }
export interface Conversion { id: string; touches: Touch[] }

export interface CreditRow {
  value: string;
  firstTouch: number;
  lastTouch: number;
  lastNonDirect: number;
  linear: number;
  positionBased: number;
}

const DIRECT = new Set(['Direct', '(direct)', '(none)', '(not set)']);

/** Credit per value under each model. Pure, so the models are unit-tested. */
export function attribute(conversions: Conversion[]): { credits: CreditRow[]; paths: Array<{ path: string[]; conversions: number }>; avgTouches: number; avgDays: number } {
  const table = new Map<string, CreditRow>();
  const row = (value: string) => {
    let r = table.get(value);
    if (!r) {
      r = { value, firstTouch: 0, lastTouch: 0, lastNonDirect: 0, linear: 0, positionBased: 0 };
      table.set(value, r);
    }
    return r;
  };
  const paths = new Map<string, number>();
  let touchSum = 0;
  let daySum = 0;

  for (const c of conversions) {
    const t = c.touches;
    if (!t.length) continue;
    const n = t.length;
    touchSum += n;
    daySum += (t[n - 1].at - t[0].at) / 86_400_000;

    row(t[0].value).firstTouch += 1;
    row(t[n - 1].value).lastTouch += 1;
    const nonDirect = [...t].reverse().find((x) => !DIRECT.has(x.value));
    row((nonDirect ?? t[n - 1]).value).lastNonDirect += 1;
    for (const x of t) row(x.value).linear += 1 / n;

    // U-shaped: 40% first, 40% last, 20% spread over the middle.
    if (n === 1) row(t[0].value).positionBased += 1;
    else if (n === 2) { row(t[0].value).positionBased += 0.5; row(t[1].value).positionBased += 0.5; }
    else {
      row(t[0].value).positionBased += 0.4;
      row(t[n - 1].value).positionBased += 0.4;
      for (const x of t.slice(1, -1)) row(x.value).positionBased += 0.2 / (n - 2);
    }

    // Collapse repeats ("Direct → Direct → Search" reads as "Direct → Search").
    const collapsed = t.map((x) => x.value).filter((v, i, a) => i === 0 || a[i - 1] !== v);
    const key = JSON.stringify(collapsed);
    paths.set(key, (paths.get(key) ?? 0) + 1);
  }

  const round = (v: number) => Math.round(v * 100) / 100;
  const total = conversions.filter((c) => c.touches.length).length;
  return {
    credits: [...table.values()]
      .map((r) => ({ ...r, linear: round(r.linear), positionBased: round(r.positionBased) }))
      .sort((a, b) => b.lastNonDirect - a.lastNonDirect || b.linear - a.linear),
    paths: [...paths.entries()]
      .map(([k, v]) => ({ path: JSON.parse(k) as string[], conversions: v }))
      .sort((a, b) => b.conversions - a.conversions)
      .slice(0, 20),
    avgTouches: total ? round(touchSum / total) : 0,
    avgDays: total ? round(daySum / total) : 0,
  };
}

export async function attribution(
  projectId: string, range: DayRange, filters: Filters, identityMode: string,
  opts: { goalId?: string; dimension: AttributionDimension; lookbackDays: number },
) {
  const column = sql.raw(`t.${ATTRIBUTION_DIMENSIONS[opts.dimension]}`);
  const converted = opts.goalId ? sql`s.goals_hit ? ${opts.goalId}` : sql`s.converted = TRUE`;
  const touches = await rows(sql`
    WITH conv AS (
      SELECT s.session_id, s.visitor_id, s.started_at
      FROM sessions s
      WHERE s.project_id = ${projectId}
        AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
        AND ${sessionConditions(filters)} AND ${converted}
      ORDER BY s.started_at DESC
      LIMIT ${MAX_CONVERSIONS}
    )
    SELECT c.session_id AS conv_id, t.started_at AS at,
           COALESCE(${column}, ${opts.dimension === 'channel' ? 'Direct' : '(none)'}) AS value
    FROM conv c
    JOIN sessions t
      ON t.project_id = ${projectId} AND t.visitor_id = c.visitor_id
     AND t.started_at <= c.started_at
     AND t.started_at > c.started_at - make_interval(days => ${opts.lookbackDays})
     AND t.is_bot = FALSE AND t.pageview_count > 0
    ORDER BY c.session_id, t.started_at
  `);

  const byConversion = new Map<string, Touch[]>();
  for (const r of touches) {
    const id = String(r.conv_id);
    const list = byConversion.get(id) ?? [];
    list.push({ at: new Date(String(r.at instanceof Date ? r.at.toISOString() : r.at)).getTime(), value: String(r.value) });
    byConversion.set(id, list);
  }
  const conversions = [...byConversion.entries()].map(([id, t]) => ({ id, touches: t }));
  const result = attribute(conversions);

  return {
    dimension: opts.dimension,
    lookbackDays: opts.lookbackDays,
    conversions: conversions.length,
    truncated: conversions.length >= MAX_CONVERSIONS,
    crossDay: identityMode === 'persistent',
    note: identityMode === 'persistent'
      ? undefined
      : 'Cookieless visitor ids rotate daily, so each path only covers visits from the same day as the conversion.',
    ...result,
  };
}
