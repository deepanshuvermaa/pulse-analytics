/**
 * Nightly-style data-quality snapshot, cached in Redis and shown on admin health.
 *
 * Flags the same failure modes the Dec 2026 audit measured: duplicate rows,
 * crawler sessions, zero-pageview sessions, and missing country.
 */

import { db } from '../db/index.js';
import { sql } from 'drizzle-orm';
import { redis } from './redis.js';

export interface DataQualityReport {
  checkedAt: string;
  duplicateShare: number;
  crawlerSessions: number;
  zeroPageviewSessions: number;
  nullCountryShare: number;
  flags: string[];
}

const KEY = 'dq:latest';

export async function computeDataQuality(): Promise<DataQualityReport> {
  const [dup] = (await db.execute(sql`
    SELECT COUNT(*)::float / NULLIF((SELECT COUNT(*) FROM events WHERE timestamp > NOW() - interval '7 days'), 0) AS share
    FROM (
      SELECT 1 FROM events
      WHERE timestamp > NOW() - interval '7 days'
      GROUP BY project_id, type, name, path, visitor_id, session_id, timestamp
      HAVING COUNT(*) > 1
    ) d
  `)) as unknown as Array<{ share: number | null }>;

  const [crawlers] = (await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM sessions
    WHERE started_at > NOW() - interval '7 days' AND pageview_count > 200
  `)) as unknown as Array<{ n: number }>;

  const [empty] = (await db.execute(sql`
    SELECT COUNT(*)::int AS n FROM sessions
    WHERE started_at > NOW() - interval '7 days' AND pageview_count = 0
  `)) as unknown as Array<{ n: number }>;

  const [geo] = (await db.execute(sql`
    SELECT AVG((country IS NULL)::int) AS share
    FROM events WHERE timestamp > NOW() - interval '7 days'
  `)) as unknown as Array<{ share: number | null }>;

  const duplicateShare = Number(dup?.share ?? 0);
  const crawlerSessions = Number(crawlers?.n ?? 0);
  const zeroPageviewSessions = Number(empty?.n ?? 0);
  const nullCountryShare = Number(geo?.share ?? 0);
  const flags: string[] = [];
  if (duplicateShare > 0.005) flags.push('duplicate_rows');
  if (crawlerSessions > 0) flags.push('crawler_sessions');
  if (zeroPageviewSessions > 0) flags.push('zero_pageview_sessions');
  if (nullCountryShare > 0.5) flags.push('missing_country');

  return {
    checkedAt: new Date().toISOString(),
    duplicateShare,
    crawlerSessions,
    zeroPageviewSessions,
    nullCountryShare,
    flags,
  };
}

export async function runDataQualityCheck(): Promise<DataQualityReport> {
  const report = await computeDataQuality();
  try {
    await redis.set(KEY, JSON.stringify(report), 'EX', 36 * 3600);
  } catch {
    /* health can recompute */
  }
  if (report.flags.length) console.warn('[dq]', report.flags.join(', '), report);
  return report;
}

export async function latestDataQuality(): Promise<DataQualityReport> {
  try {
    const hit = await redis.get(KEY);
    if (hit) return JSON.parse(hit) as DataQualityReport;
  } catch {
    /* fall through */
  }
  return runDataQualityCheck();
}
