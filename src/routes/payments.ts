import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db/index.js';
import { projects, dailyStats } from '../db/schema.js';
import { eq, sql } from 'drizzle-orm';
import { resolveRange } from '../lib/time.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { enqueue } from '../lib/queue.js';
import { derivedEventId, normaliseEventId } from '../lib/event-id.js';
import { resolveVisitor, peekSession } from '../lib/identity.js';
import { ensureFreshRollup } from '../workers/rollup.js';
import type { AppEnv } from '../lib/types.js';

const router = new Hono<AppEnv>();

/** Ingest webhook from a payment provider. Authenticated with the project's write key. */
const ingestSchema = z.object({
  event: z.string().min(1).max(120).default('payment_succeeded'),
  userId: z.string().min(1).max(120).optional(),
  amount: z.number().positive().optional(),
  currency: z.string().max(8).optional(),
  properties: z.record(z.unknown()).optional(),
  timestamp: z.string().max(40).optional(),
  path: z.string().max(2048).optional(),
  eventId: z.string().max(64).optional(),
});

router.post('/ingest', async (c) => {
  const authHeader = c.req.header('authorization') || '';
  const writeKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!writeKey) return c.json({ error: 'Missing write key' }, 401);

  const project = await db.query.projects.findFirst({ where: eq(projects.writeKey, writeKey) });
  if (!project || !project.isActive) return c.json({ error: 'Invalid write key' }, 401);

  const parsed = ingestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const body = parsed.data;

  // Enqueue a durable custom event for downstream workers to attribute.
  try {
    const timestamp = body.timestamp ?? new Date().toISOString();
    const identity = body.userId
      ? await resolveVisitor({
          projectId: project.id, ip: '', userAgent: '', userId: body.userId,
          identityMode: 'persistent', timezone: project.timezone,
        })
      : { visitorId: 'server', durable: false };
    const open = body.userId ? await peekSession(project.id, identity.visitorId) : null;
    const [last] = open ? [{ session_id: open }] : ((await db.execute(sql`
      SELECT session_id FROM sessions
      WHERE project_id = ${project.id} AND visitor_id = ${identity.visitorId}
        AND is_bot = FALSE AND pageview_count > 0
      ORDER BY started_at DESC LIMIT 1
    `)) as unknown as Array<{ session_id: string }>);
    await enqueue({
      projectId: project.id,
      eventId: normaliseEventId(body.eventId) ?? derivedEventId([
        project.id, body.event, body.userId ?? '', body.path ?? '', timestamp, String(body.amount ?? ''),
      ]),
      type: 'custom',
      name: body.event.slice(0, 120),
      path: body.path ?? null,
      referrerHost: null,
      source: 'Payment',
      channel: 'Payment',
      visitorId: identity.visitorId,
      sessionId: last?.session_id ?? `pay-${normaliseEventId(body.eventId) ?? 'unattributed'}`,
      userId: body.userId ?? null,
      country: null,
      region: null,
      city: null,
      device: 'server',
      browser: 'server',
      os: 'server',
      userAgent: null,
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      utmTerm: null,
      utmContent: null,
      payload: { amount: body.amount ?? null, currency: body.currency ?? null, properties: body.properties ?? null },
      timestamp,
    });
  } catch (e) {
    console.error('[payments] enqueue failed:', e instanceof Error ? e.message : e);
    return c.json({ error: 'Enqueue failed' }, 503);
  }

  return c.json({ ok: true }, 202);
});

// Read endpoints — require normal auth and project access.
router.use('*', authMiddleware);
router.use('/:projectId', requireProject('viewer'));
router.use('/:projectId/*', requireProject('viewer'));
router.use('/:projectId/*', async (c, next) => {
  await ensureFreshRollup(c.get('project'));
  await next();
});
router.use('/:projectId', async (c, next) => {
  await ensureFreshRollup(c.get('project'));
  await next();
});

function requiredParam(c: { req: { param(key: string): string | undefined } }, key: string): string {
  return c.req.param(key) ?? '';
}

router.get('/:projectId/overview', async (c) => {
  const project = c.get('project');
  const q = c.req.query.bind(c.req);
  const range = resolveRange({ preset: q('preset'), from: q('from'), to: q('to') }, project.timezone);

  const rows = (await db.execute(sql`
    SELECT COALESCE(SUM(CASE
             WHEN (e.payload->>'amount') ~ '^[0-9]+(\\.[0-9]+)?$'
             THEN (e.payload->>'amount')::double precision ELSE 0 END), 0) AS revenue,
           COUNT(*)::bigint AS conversions
    FROM events e
    WHERE e.project_id = ${project.id}
      AND e.type = 'custom'
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND e.payload ? 'amount'
      AND NOT EXISTS (
        SELECT 1 FROM sessions bs
        WHERE bs.project_id = e.project_id AND bs.session_id = e.session_id
          AND (bs.is_bot = TRUE OR bs.pageview_count = 0)
      )
  `)) as unknown as Array<{ revenue: number; conversions: string }> ;

  const revenue = Number(rows?.[0]?.revenue ?? 0);
  const conversions = Number(rows?.[0]?.conversions ?? 0);
  return c.json({ range: { from: range.fromDate, to: range.toDate }, revenue, conversions });
});

router.get('/:projectId/timeseries', async (c) => {
  const project = c.get('project');
  const q = c.req.query.bind(c.req);
  const range = resolveRange({ preset: q('preset'), from: q('from'), to: q('to') }, project.timezone);

  const rows = (await db.execute(sql`
    SELECT to_char(e.timestamp AT TIME ZONE ${project.timezone}, 'YYYY-MM-DD') AS day,
           COALESCE(SUM(CASE
             WHEN (e.payload->>'amount') ~ '^[0-9]+(\\.[0-9]+)?$'
             THEN (e.payload->>'amount')::double precision ELSE 0 END), 0) AS revenue,
           COUNT(*)::bigint AS conversions
    FROM events e
    WHERE e.project_id = ${project.id} AND e.type = 'custom' AND e.payload ? 'amount'
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM sessions bs
        WHERE bs.project_id = e.project_id AND bs.session_id = e.session_id
          AND (bs.is_bot = TRUE OR bs.pageview_count = 0)
      )
    GROUP BY 1 ORDER BY 1
  `)) as unknown as Array<{ day: string; revenue: number; conversions: string }>;

  return c.json({ range: { from: range.fromDate, to: range.toDate }, series: rows.map(r => ({ day: r.day, revenue: r.revenue, conversions: Number(r.conversions) })) });
});

router.get('/:projectId/channels', async (c) => {
  const project = c.get('project');
  const q = c.req.query.bind(c.req);
  const range = resolveRange({ preset: q('preset'), from: q('from'), to: q('to') }, project.timezone);

  const rows = (await db.execute(sql`
    SELECT COALESCE(s.channel, 'Unknown') AS channel,
           COALESCE(SUM(CASE
             WHEN (e.payload->>'amount') ~ '^[0-9]+(\\.[0-9]+)?$'
             THEN (e.payload->>'amount')::double precision ELSE 0 END), 0) AS revenue,
           COUNT(*)::int AS payments,
           COUNT(DISTINCT e.session_id) FILTER (WHERE s.session_id IS NOT NULL)::int AS sessions
    FROM events e
    LEFT JOIN sessions s ON s.project_id = e.project_id AND s.session_id = e.session_id
    WHERE e.project_id = ${project.id} AND e.type = 'custom' AND e.payload ? 'amount'
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND (s.session_id IS NULL OR (s.is_bot = FALSE AND s.pageview_count > 0))
    GROUP BY 1 ORDER BY revenue DESC LIMIT 100
  `)) as unknown as Array<{ channel: string; revenue: number; payments: number; sessions: number }>;

  return c.json({ range: { from: range.fromDate, to: range.toDate }, channels: rows });
});

export default router;
