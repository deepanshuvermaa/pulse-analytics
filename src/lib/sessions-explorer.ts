/**
 * Session explorer: a filterable list of real (non-bot) sessions, and the full
 * event timeline of one session. Answers "what did this person actually do?"
 * behind every aggregate: the rage clicks, the error, the abandoned form.
 */

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { sessionConditions, type Filters } from './filters.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

export const SESSION_FLAGS = ['frustrated', 'rage', 'error', 'converted', 'bounced', 'form_abandon', 'replay'] as const;
export type SessionFlag = typeof SESSION_FLAGS[number];

const HAS_REPLAY = sql`EXISTS (SELECT 1 FROM replay_chunks rc WHERE rc.project_id = s.project_id AND rc.session_id = s.session_id)`;

function flagCondition(flag: SessionFlag | undefined): SQL {
  switch (flag) {
    case 'replay': return HAS_REPLAY;
    case 'frustrated': return sql`(s.rage_clicks > 0 OR s.dead_clicks > 0 OR s.error_count > 0 OR s.quick_backs > 0 OR s.form_abandons > 0)`;
    case 'rage': return sql`s.rage_clicks > 0`;
    case 'error': return sql`s.error_count > 0`;
    case 'converted': return sql`s.converted = TRUE`;
    case 'bounced': return sql`s.is_bounce = TRUE`;
    case 'form_abandon': return sql`s.form_abandons > 0`;
    default: return sql`TRUE`;
  }
}

/** Keyset cursor: `<started_at ISO>|<session_id>` of the last row on the previous page. */
export function parseCursor(cursor: string | undefined): { at: string; id: string } | null {
  if (!cursor) return null;
  const [at, id] = cursor.split('|');
  if (!at || !id || Number.isNaN(Date.parse(at))) return null;
  return { at, id };
}

export async function listSessions(
  projectId: string, range: DayRange, filters: Filters,
  opts: { flag?: SessionFlag; cursor?: string; limit?: number } = {},
) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const after = parseCursor(opts.cursor);
  const list = await rows(sql`
    SELECT s.session_id, s.visitor_id, s.user_id, s.started_at, s.ended_at, s.duration_sec,
           s.pageview_count, s.event_count, s.entry_path, s.exit_path, s.source, s.channel,
           s.country, s.device, s.browser, s.os, s.is_bounce, s.is_new_visitor, s.converted,
           s.conversion_value, s.rage_clicks, s.dead_clicks, s.error_count, s.quick_backs,
           s.form_abandons, s.max_scroll_depth, ${HAS_REPLAY} AS has_replay
    FROM sessions s
    WHERE s.project_id = ${projectId}
      AND s.started_at >= ${range.fromIso}::timestamptz AND s.started_at < ${range.toIso}::timestamptz
      AND ${sessionConditions(filters)}
      AND ${flagCondition(opts.flag)}
      ${after ? sql`AND (s.started_at, s.session_id) < (${after.at}::timestamptz, ${after.id})` : sql``}
    ORDER BY s.started_at DESC, s.session_id DESC
    LIMIT ${limit + 1}
  `);
  const page = list.slice(0, limit).map(sessionRow);
  const last = page[page.length - 1];
  return {
    sessions: page,
    nextCursor: list.length > limit && last ? `${last.startedAt}|${last.sessionId}` : null,
  };
}

function sessionRow(r: Row) {
  return {
    sessionId: String(r.session_id),
    visitorId: String(r.visitor_id),
    userId: str(r.user_id),
    startedAt: iso(r.started_at),
    endedAt: iso(r.ended_at),
    durationSec: n(r.duration_sec),
    pageviews: n(r.pageview_count),
    events: n(r.event_count),
    entryPath: str(r.entry_path),
    exitPath: str(r.exit_path),
    source: str(r.source),
    channel: str(r.channel),
    country: str(r.country),
    device: str(r.device),
    browser: str(r.browser),
    os: str(r.os),
    bounced: r.is_bounce === true,
    newVisitor: r.is_new_visitor === true,
    converted: r.converted === true,
    conversionValue: n(r.conversion_value),
    rageClicks: n(r.rage_clicks),
    deadClicks: n(r.dead_clicks),
    errors: n(r.error_count),
    quickBacks: n(r.quick_backs),
    formAbandons: n(r.form_abandons),
    maxScroll: n(r.max_scroll_depth),
    hasReplay: r.has_replay === true,
  };
}

/** Payload keys that are layout noise in a timeline; the heatmap uses them, people do not. */
const NOISE = new Set(['vx', 'vy', 'dx', 'dy', 'vw', 'vh', 'dw', 'dh', 'x', 'y', 'stack']);

export function cleanPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (!NOISE.has(k) && v !== null && v !== undefined && v !== '') out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

export async function sessionTimeline(projectId: string, sessionId: string, identityMode: string) {
  const [session] = await rows(sql`
    SELECT s.*, ${HAS_REPLAY} AS has_replay FROM sessions s
    WHERE s.project_id = ${projectId} AND s.session_id = ${sessionId} AND s.is_bot = FALSE
  `);
  if (!session) return null;

  const events = await rows(sql`
    SELECT e.type, e.name, e.path, e.timestamp, e.payload
    FROM events e
    WHERE e.project_id = ${projectId} AND e.session_id = ${sessionId}
      AND e.timestamp >= ${iso(session.started_at)}::timestamptz - interval '1 minute'
    -- Same-millisecond ties: the page being left closes before the next one opens.
    ORDER BY e.timestamp, CASE e.type WHEN 'session_end' THEN 0 WHEN 'pageview' THEN 1 ELSE 2 END
    LIMIT 2000
  `);

  // Other visits by the same person only mean something when ids persist.
  const otherSessions = identityMode === 'persistent'
    ? (await rows(sql`
        SELECT s.session_id, s.started_at, s.duration_sec, s.pageview_count, s.entry_path, s.source, s.converted
        FROM sessions s
        WHERE s.project_id = ${projectId} AND s.visitor_id = ${session.visitor_id}
          AND s.session_id <> ${sessionId} AND s.is_bot = FALSE AND s.pageview_count > 0
        ORDER BY s.started_at DESC LIMIT 20
      `)).map((r) => ({
        sessionId: String(r.session_id), startedAt: iso(r.started_at), durationSec: n(r.duration_sec),
        pageviews: n(r.pageview_count), entryPath: str(r.entry_path), source: str(r.source), converted: r.converted === true,
      }))
    : null;

  const start = new Date(String(iso(session.started_at))).getTime();
  return {
    session: { ...sessionRow(session), utmCampaign: str(session.utm_campaign), referrerHost: str(session.referrer_host) },
    events: events.map((e) => {
      const at = iso(e.timestamp);
      return {
        type: String(e.type),
        name: str(e.name),
        path: str(e.path),
        at,
        offsetSec: at ? Math.max(0, Math.round((new Date(at).getTime() - start) / 1000)) : 0,
        props: cleanPayload(e.payload),
      };
    }),
    truncated: events.length >= 2000,
    otherSessions,
  };
}
