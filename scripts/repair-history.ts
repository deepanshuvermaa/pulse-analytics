/**
 * One-time historical cleanup.
 *
 * Default is --dry-run: print counts and the bot sessions that would be removed.
 * Writes only with --apply, and only after a pg_dump of the affected tables.
 * Idempotent: a second apply finds nothing left to delete.
 *
 * Usage:
 *   npx tsx scripts/repair-history.ts
 *   npx tsx scripts/repair-history.ts --apply
 */

import 'dotenv/config';
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import postgres from 'postgres';

const apply = process.argv.includes('--apply');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const sql = postgres(url, { max: 1, connection: { TimeZone: 'UTC' } });

async function count(query: string): Promise<number> {
  const rows = await sql.unsafe(query);
  return Number(rows[0]?.n ?? 0);
}

async function snapshot() {
  return sql`
    SELECT p.id, p.name,
           COUNT(*) FILTER (WHERE e.type = 'pageview')::int AS pageviews,
           COUNT(DISTINCT e.session_id)::int AS sessions,
           COUNT(DISTINCT e.visitor_id)::int AS visitors
    FROM projects p
    LEFT JOIN events e ON e.project_id = p.id
    GROUP BY p.id, p.name
    ORDER BY p.name
  `;
}

async function main() {
  console.log(apply ? 'APPLY mode — writes enabled' : 'DRY RUN — no rows will be changed');
  console.log('before', await snapshot());

  const duplicates = await count(`
    SELECT COUNT(*)::int AS n FROM (
      SELECT id, ROW_NUMBER() OVER (
        PARTITION BY project_id, type, name, path, visitor_id, session_id, timestamp, payload::text
        ORDER BY id
      ) AS rn
      FROM events
    ) x WHERE rn > 1
  `);

  const rapid = await count(`
    SELECT COUNT(*)::int AS n FROM (
      SELECT id, path, timestamp,
             LAG(path) OVER w AS prev_path,
             timestamp - LAG(timestamp) OVER w AS gap
      FROM events
      WHERE type = 'pageview'
      WINDOW w AS (PARTITION BY project_id, session_id ORDER BY timestamp, id)
    ) x
    WHERE prev_path = path AND gap < interval '1 second'
  `);

  const bots = await sql`
    WITH agg AS (
      SELECT project_id, session_id,
             COUNT(*) FILTER (WHERE type = 'pageview') AS pageviews,
             COUNT(*) FILTER (WHERE type IN ('click','rage_click','dead_click','form_start','form_submit','scroll','custom')) AS interactions,
             BOOL_OR(LOWER(COALESCE(user_agent, '')) LIKE '%headless%') AS headless
      FROM events
      GROUP BY project_id, session_id
    ),
    gaps AS (
      SELECT project_id, session_id,
             PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY gap_sec) AS median_gap,
             STDDEV_POP(gap_sec) AS gap_sd,
             AVG(gap_sec) AS gap_avg
      FROM (
        SELECT project_id, session_id,
               EXTRACT(EPOCH FROM (timestamp - LAG(timestamp) OVER (PARTITION BY project_id, session_id ORDER BY timestamp, id))) AS gap_sec
        FROM events WHERE type = 'pageview'
      ) g
      WHERE gap_sec IS NOT NULL
      GROUP BY project_id, session_id
    )
    SELECT a.project_id, a.session_id, a.pageviews, a.interactions
    FROM agg a
    LEFT JOIN gaps g ON g.project_id = a.project_id AND g.session_id = a.session_id
    WHERE a.headless
       OR (a.pageviews >= 100 AND a.interactions = 0)
       OR (a.pageviews >= 50 AND a.interactions = 0 AND g.median_gap BETWEEN 10 AND 180
           AND COALESCE(g.gap_sd, 0) < GREATEST(g.gap_avg, 1) * 0.2)
    ORDER BY a.pageviews DESC
  `;

  const orphans = await count(`
    SELECT COUNT(*)::int AS n FROM (
      SELECT project_id, session_id
      FROM events
      GROUP BY project_id, session_id
      HAVING COUNT(*) FILTER (WHERE type = 'pageview') = 0
    ) s
  `);

  console.log({
    exactDuplicateRows: duplicates,
    rapidSamePathRepeats: rapid,
    botSessions: bots.length,
    zeroPageviewSessions: orphans,
  });
  console.log('bot sessions (session, project, pageviews, interactions)');
  for (const row of bots) {
    console.log(`  ${row.session_id}  ${row.project_id}  pv=${row.pageviews}  ix=${row.interactions}`);
  }
  console.log('Historical 1–60s same-path repeats are left in place: they mix SPA query changes with real reloads.');

  if (!apply) {
    console.log('Re-run with --apply after reviewing this preview. Production writes need the owner’s OK.');
    return;
  }

  mkdirSync('backups', { recursive: true });
  const dump = `backups/repair-${new Date().toISOString().replace(/[:.]/g, '-')}.sql`;
  const dumped = spawnSync('pg_dump', [
    '--dbname', url,
    '-t', 'events', '-t', 'events_*',
    '-t', 'sessions', '-t', 'daily_stats', '-t', 'daily_pages', '-t', 'daily_visitors',
    '-t', 'page_transitions', '-t', 'visitor_profiles', '-t', 'error_groups', '-t', 'rollup_state',
    '-f', dump,
  ], { stdio: 'inherit' });
  if (dumped.status !== 0) {
    console.error('pg_dump failed; refusing to apply');
    process.exit(1);
  }
  console.log('backup written to', dump);

  await sql.begin(async (tx) => {
    await tx.unsafe(`
      DELETE FROM events e
      USING (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY project_id, type, name, path, visitor_id, session_id, timestamp, payload::text
            ORDER BY id
          ) AS rn
          FROM events
        ) x WHERE rn > 1
      ) d
      WHERE e.id = d.id
    `);

    await tx.unsafe(`
      DELETE FROM events e
      USING (
        SELECT id FROM (
          SELECT id, path,
                 LAG(path) OVER w AS prev_path,
                 timestamp - LAG(timestamp) OVER w AS gap
          FROM events
          WHERE type = 'pageview'
          WINDOW w AS (PARTITION BY project_id, session_id ORDER BY timestamp, id)
        ) x
        WHERE prev_path = path AND gap < interval '1 second'
      ) d
      WHERE e.id = d.id
    `);

    for (const bot of bots) {
      await tx`DELETE FROM events WHERE project_id = ${String(bot.project_id)} AND session_id = ${String(bot.session_id)}`;
    }

    await tx.unsafe(`
      DELETE FROM events e
      USING (
        SELECT project_id, session_id
        FROM events
        GROUP BY project_id, session_id
        HAVING COUNT(*) FILTER (WHERE type = 'pageview') = 0
      ) s
      WHERE e.project_id = s.project_id AND e.session_id = s.session_id
    `);

    await tx`DELETE FROM sessions WHERE pageview_count = 0 OR is_bot = TRUE`;
    await tx`UPDATE rollup_state SET sealed = FALSE`;

    await tx.unsafe(`
      UPDATE error_groups g SET
        count = COALESCE(s.n, 0),
        affected_sessions = COALESCE(s.sessions, 0),
        last_seen_at = COALESCE(s.last_seen, g.last_seen_at)
      FROM (
        SELECT project_id,
               payload->>'message' AS message,
               COUNT(*)::int AS n,
               COUNT(DISTINCT session_id)::int AS sessions,
               MAX(timestamp) AS last_seen
        FROM events
        WHERE type = 'js_error'
        GROUP BY project_id, payload->>'message'
      ) s
      WHERE g.project_id = s.project_id AND g.message = s.message
    `);
  });

  console.log('after', await snapshot());
  console.log('Rollup state unsealed. Start the app so the rollup worker can rebuild history.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await sql.end({ timeout: 5 });
  });
