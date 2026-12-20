import { db } from '../db/index.js';
import { sql } from 'drizzle-orm';
import type { DayRange } from './time.js';
import { errorFingerprint } from './match.js';

export interface ErrorGroupRow {
  fingerprint: string;
  message: string;
  source: string | null;
  line: number | null;
  column: number | null;
  stack: string | null;
  samplePath: string | null;
  count: number;
  affectedSessions: number;
  firstSeenAt: unknown;
  lastSeenAt: unknown;
  resolved: boolean;
}

/**
 * Range-scoped error report. `error_groups` is a lifetime counter, so counts
 * and affected sessions are computed from `js_error` events in the window.
 */
export async function errorsInRange(
  projectId: string,
  range: DayRange,
  opts: { includeResolved?: boolean; limit?: number } = {},
): Promise<{ total: number; groups: number; errors: ErrorGroupRow[] }> {
  const includeResolved = opts.includeResolved ?? false;
  const limit = opts.limit ?? 100;

  const rows = (await db.execute(sql`
    SELECT
      COALESCE(e.payload->>'message', 'Unknown error') AS message,
      e.payload->>'source' AS source,
      (e.payload->>'line')::int AS line,
      (e.payload->>'column')::int AS column,
      MAX(e.payload->>'stack') AS stack,
      (ARRAY_AGG(e.path ORDER BY e.timestamp DESC))[1] AS sample_path,
      COUNT(*) AS count,
      COUNT(DISTINCT e.session_id) AS affected_sessions,
      MIN(e.timestamp) AS first_seen_at,
      MAX(e.timestamp) AS last_seen_at
    FROM events e
    WHERE e.project_id = ${projectId} AND e.type = 'js_error'
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND EXISTS (
        SELECT 1 FROM sessions hs
        WHERE hs.project_id = e.project_id AND hs.session_id = e.session_id
          AND hs.is_bot = FALSE AND hs.pageview_count > 0
      )
    GROUP BY 1, 2, 3, 4
    ORDER BY count DESC
  `)) as unknown as Array<Record<string, unknown>>;

  const meta = (await db.execute(sql`
    SELECT fingerprint, resolved FROM error_groups WHERE project_id = ${projectId}
  `)) as unknown as Array<{ fingerprint: string; resolved: boolean }>;
  const resolvedByFp = new Map(meta.map((m) => [m.fingerprint, m.resolved]));

  const matched: ErrorGroupRow[] = [];
  for (const r of rows) {
    const fingerprint = errorFingerprint(String(r.message ?? 'Unknown error'), r.source ? String(r.source) : undefined, r.line == null ? undefined : Number(r.line));
    const resolved = resolvedByFp.get(fingerprint) ?? false;
    if (!includeResolved && resolved) continue;
    matched.push({
      fingerprint,
      message: String(r.message ?? 'Unknown error'),
      source: r.source == null ? null : String(r.source),
      line: r.line == null ? null : Number(r.line),
      column: r.column == null ? null : Number(r.column),
      stack: r.stack == null ? null : String(r.stack),
      samplePath: r.sample_path == null ? null : String(r.sample_path),
      count: Number(r.count ?? 0),
      affectedSessions: Number(r.affected_sessions ?? 0),
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
      resolved,
    });
  }

  const errors = matched.slice(0, limit);
  return {
    total: matched.reduce((n, e) => n + e.count, 0),
    groups: matched.length,
    errors,
  };
}
