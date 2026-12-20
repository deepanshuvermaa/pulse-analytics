import { Hono } from 'hono';
import { db } from '../db/index.js';
import { sql } from 'drizzle-orm';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { resolveRange, type ResolvedRange } from '../lib/time.js';
import { parseFilters, filterFingerprint, omitFilters, hasAnyFilter, type Filters } from '../lib/filters.js';
import { cacheKey, cached, rangeCacheOpen } from '../lib/cache.js';
import { liveCount, livePages } from '../lib/redis.js';
import {
  summaryWithComparison, timeseries, pages, breakdown, customEvents,
  performance, BREAKDOWN_DIMENSIONS,
} from '../lib/reports.js';
import {
  exitPages, flow, exitReasons, segmentLift, retention,
  frustrationByPage, formAbandonment,
} from '../lib/insights.js';
import type { AppEnv, Project } from '../lib/types.js';
import { buildExport, exportToMarkdown } from '../lib/ai-export.js';
import { errorsInRange } from '../lib/errors-report.js';
import { invalidateProject } from '../lib/cache.js';
import { ensureFreshRollup } from '../workers/rollup.js';
import { eventConditions } from '../lib/filters.js';
import { interactions, scrollMap } from '../lib/interactions.js';
import { activeUsers } from '../lib/active-users.js';
import { correlation } from '../lib/correlation.js';
import { formsOverview, formFieldReport } from '../lib/form-fields.js';
import { attribution, ATTRIBUTION_DIMENSIONS, type AttributionDimension } from '../lib/attribution.js';
import { eventProperties, eventPropertyBreakdown, PROP_KEY } from '../lib/event-props.js';
import { trendQuerySchema, runTrend } from '../lib/trends.js';
import { loadReplay } from '../lib/replay.js';
import { listSessions, sessionTimeline, SESSION_FLAGS, type SessionFlag } from '../lib/sessions-explorer.js';

const analytics = new Hono<AppEnv>();
analytics.use('*', authMiddleware);
analytics.use('/:projectId/*', requireProject('viewer'));
analytics.use('/:projectId/*', async (c, next) => {
  await ensureFreshRollup(c.get('project'));
  await next();
});

/** Parse range + filters once per request and derive a cache key from both. */
function context(c: { req: { query(k: string): string | undefined } }, project: Project) {
  const q = c.req.query.bind(c.req);
  const range = resolveRange(
    { preset: q('preset'), from: q('from'), to: q('to'), granularity: q('granularity'), compare: q('compare') },
    project.timezone,
  );
  const filters = parseFilters(q);
  const keyFor = (report: string, extra: Record<string, unknown> = {}) =>
    cacheKey(project.id, report, {
      from: range.fromDate,
      to: range.toDate,
      tz: range.tz,
      granularity: range.granularity,
      compare: range.compare?.mode ?? 'none',
      ...filterFingerprint(filters),
      ...extra,
    });
  return { range, filters, keyFor };
}

/** Every response echoes the resolved range so the UI can render exactly what was queried. */
function meta(range: ResolvedRange, filters: Filters) {
  return {
    range: {
      from: range.fromDate,
      to: range.toDate,
      preset: range.preset,
      granularity: range.granularity,
      timezone: range.tz,
      days: range.days,
      compare: range.compare
        ? { from: range.compare.fromDate, to: range.compare.toDate, mode: range.compare.mode }
        : null,
    },
    filters: filterFingerprint(filters),
  };
}

// ─────────────────────────────────────────────────────────────
// Core reports
// ─────────────────────────────────────────────────────────────

analytics.get('/:projectId/overview', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);

  const data = await cached(keyFor('overview'), (await rangeCacheOpen(project.id, range)), async () => {
    const [stats, series] = await Promise.all([
      summaryWithComparison(project.id, range, filters),
      timeseries(project.id, range, filters),
    ]);
    return { stats, series };
  });

  return c.json({ ...meta(range, filters), ...data, liveVisitors: await liveCount(project.id) });
});

// Outbound links, downloads, site search, 404s and engaged time per page.
analytics.get('/:projectId/interactions', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('interactions'), await rangeCacheOpen(project.id, range), () =>
    interactions(project.id, range, filters));
  return c.json({ ...meta(range, filters), ...data });
});

analytics.get('/:projectId/timeseries', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const series = await cached(keyFor('timeseries'), (await rangeCacheOpen(project.id, range)), () =>
    timeseries(project.id, range, filters));
  return c.json({ ...meta(range, filters), series });
});

analytics.get('/:projectId/pages', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const limit = Math.min(Number(c.req.query('limit')) || 100, 500);
  const data = await cached(keyFor('pages', { limit }), (await rangeCacheOpen(project.id, range)), () =>
    pages(project.id, range, filters, limit));
  return c.json({ ...meta(range, filters), data });
});

analytics.get('/:projectId/breakdown/:dimension', async (c) => {
  const project = c.get('project');
  const dimension = c.req.param('dimension');
  if (!BREAKDOWN_DIMENSIONS.includes(dimension)) {
    return c.json({ error: `Unknown dimension. Supported: ${BREAKDOWN_DIMENSIONS.join(', ')}` }, 400);
  }
  const { range, filters, keyFor } = context(c, project);
  const limit = Math.min(Number(c.req.query('limit')) || 50, 250);
  const data = await cached(keyFor(`breakdown:${dimension}`, { limit }), (await rangeCacheOpen(project.id, range)), () =>
    breakdown(project.id, range, filters, dimension, limit));
  return c.json({ ...meta(range, filters), dimension, data });
});

/** Sources, devices and geography in one round trip — the tabs that always load together. */
analytics.get('/:projectId/audience', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);

  const data = await cached(keyFor('audience'), (await rangeCacheOpen(project.id, range)), async () => {
    const [channels, sources, referrers, devices, browsers, operatingSystems, countries] = await Promise.all([
      breakdown(project.id, range, filters, 'channel', 12),
      breakdown(project.id, range, filters, 'source', 25),
      breakdown(project.id, range, filters, 'referrer', 25),
      breakdown(project.id, range, filters, 'device', 5),
      breakdown(project.id, range, filters, 'browser', 12),
      breakdown(project.id, range, filters, 'os', 12),
      breakdown(project.id, range, filters, 'country', 30),
    ]);
    return { channels, sources, referrers, devices, browsers, operatingSystems, countries };
  });

  return c.json({ ...meta(range, filters), ...data });
});

analytics.get('/:projectId/campaigns', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('campaigns'), (await rangeCacheOpen(project.id, range)), async () => {
    const [sources, mediums, campaigns] = await Promise.all([
      breakdown(project.id, range, filters, 'utm_source', 25),
      breakdown(project.id, range, filters, 'utm_medium', 25),
      breakdown(project.id, range, filters, 'utm_campaign', 25),
    ]);
    return { sources, mediums, campaigns };
  });
  return c.json({ ...meta(range, filters), ...data });
});

analytics.get('/:projectId/events', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('events'), (await rangeCacheOpen(project.id, range)), () =>
    customEvents(project.id, range, filters));
  return c.json({ ...meta(range, filters), data });
});

/** Trends builder: `?trend=<json>` with series, breakdown and chart; see lib/trends.ts. */
analytics.get('/:projectId/trend', async (c) => {
  const project = c.get('project');
  let raw: unknown = null;
  try { raw = JSON.parse(c.req.query('trend') ?? ''); } catch { /* reported below */ }
  const parsed = trendQuerySchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('trend', { q: JSON.stringify(parsed.data) }), await rangeCacheOpen(project.id, range), () =>
    runTrend(project.id, range, filters, parsed.data));
  return c.json({ ...meta(range, filters), identityMode: project.identityMode, ...data });
});

/** Property keys one custom event carries. */
analytics.get('/:projectId/events/:name/properties', async (c) => {
  const project = c.get('project');
  const name = (c.req.param('name') ?? '').slice(0, 120);
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('event-props', { name }), await rangeCacheOpen(project.id, range), () =>
    eventProperties(project.id, range, filters, name));
  return c.json({ ...meta(range, filters), name, data });
});

/** One custom event split by the values of one property, with conversion rate. */
analytics.get('/:projectId/events/:name/breakdown', async (c) => {
  const project = c.get('project');
  const name = (c.req.param('name') ?? '').slice(0, 120);
  const prop = c.req.query('prop') ?? '';
  if (!PROP_KEY.test(prop)) return c.json({ error: 'prop must be a property key (letters, digits, _ . -)' }, 400);
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('event-prop-breakdown', { name, prop }), await rangeCacheOpen(project.id, range), () =>
    eventPropertyBreakdown(project.id, range, filters, name, prop));
  return c.json({ ...meta(range, filters), name, prop, data });
});

analytics.get('/:projectId/performance', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('performance'), (await rangeCacheOpen(project.id, range)), () =>
    performance(project.id, range, filters));
  return c.json({ ...meta(range, filters), ...data });
});

// ─────────────────────────────────────────────────────────────
// Behaviour / drop-off
// ─────────────────────────────────────────────────────────────

analytics.get('/:projectId/exits', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const limit = Math.min(Number(c.req.query('limit')) || 25, 100);
  const data = await cached(keyFor('exits', { limit }), (await rangeCacheOpen(project.id, range)), () =>
    exitPages(project.id, range, filters, limit));
  return c.json({ ...meta(range, filters), data });
});

analytics.get('/:projectId/flow', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const startPath = c.req.query('startPath') || undefined;
  const depth = Math.min(Math.max(Number(c.req.query('depth')) || 4, 2), 8);
  const direction = c.req.query('direction') === 'reverse' ? 'reverse' : 'forward';
  const minCount = Math.max(Number(c.req.query('minCount')) || 1, 1);

  const data = await cached(keyFor('flow', { startPath, depth, direction, minCount }), (await rangeCacheOpen(project.id, range)), () =>
    flow(project.id, range, filters, { startPath, depth, direction, minCount }));

  return c.json({ ...meta(range, filters), startPath: startPath ?? null, direction, depth, ...data });
});

analytics.get('/:projectId/exit-reasons', async (c) => {
  const project = c.get('project');
  const path = c.req.query('path');
  if (!path) return c.json({ error: 'path query parameter is required' }, 400);

  const { range, filters, keyFor } = context(c, project);
  const scoped = omitFilters(filters, ['path', 'exitPath']);
  const data = await cached(keyFor('exit-reasons', { path }), (await rangeCacheOpen(project.id, range)), async () => {
    const [report, lift] = await Promise.all([
      exitReasons(project.id, range, scoped, path),
      segmentLift(project.id, range, scoped, { exitPath: path }),
    ]);
    return { ...report, segmentLift: lift };
  });

  return c.json({ ...meta(range, filters), ...data });
});

analytics.get('/:projectId/frustration', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('frustration'), (await rangeCacheOpen(project.id, range)), async () => {
    const [byPage, forms] = await Promise.all([
      frustrationByPage(project.id, range, filters),
      formAbandonment(project.id, range, 20, filters),
    ]);
    return { byPage, forms };
  });
  return c.json({ ...meta(range, filters), ...data });
});

analytics.get('/:projectId/retention', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const period = c.req.query('period') === 'day' ? 'day' : 'week';
  const data = await cached(keyFor('retention', { period }), (await rangeCacheOpen(project.id, range)), () =>
    retention(project.id, range, project.identityMode, period));
  return c.json({ ...meta(range, filters), filtersIgnored: true, ...data });
});

/** DAU/WAU/MAU, stickiness and weekly lifecycle. Visitor-level, so filters do not apply. */
analytics.get('/:projectId/active-users', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('active-users'), await rangeCacheOpen(project.id, range), () =>
    activeUsers(project.id, range, project.identityMode));
  return c.json({ ...meta(range, filters), filtersIgnored: true, ...data });
});

/** Credit for conversions by channel, source or campaign under five models, plus top paths. */
analytics.get('/:projectId/attribution', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const dimParam = c.req.query('dimension') ?? 'channel';
  // Own keys only: `in` also accepts constructor, toString and __proto__.
  const dimension: AttributionDimension = Object.prototype.hasOwnProperty.call(ATTRIBUTION_DIMENSIONS, dimParam)
    ? (dimParam as AttributionDimension) : 'channel';
  const lookbackDays = Math.min(Math.max(Math.round(Number(c.req.query('lookback')) || 30), 1), 90);
  const goalParam = c.req.query('goalId');
  const goalId = goalParam && /^[0-9a-f-]{36}$/i.test(goalParam) ? goalParam : undefined;
  const data = await cached(keyFor('attribution', { dimension, lookbackDays, goal: goalId ?? 'any' }), await rangeCacheOpen(project.id, range), () =>
    attribution(project.id, range, filters, project.identityMode, { goalId, dimension, lookbackDays }));
  return c.json({ ...meta(range, filters), goalId: goalId ?? null, ...data });
});

/** Every form with starts, submits, abandons and completion time. */
analytics.get('/:projectId/forms', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('forms'), await rangeCacheOpen(project.id, range), () =>
    formsOverview(project.id, range, filters));
  return c.json({ ...meta(range, filters), data });
});

/** Field-level analytics for one form: time, refocus, validation errors, drop-off. */
analytics.get('/:projectId/forms/fields', async (c) => {
  const project = c.get('project');
  const form = (c.req.query('form') ?? '').slice(0, 300);
  if (!form) return c.json({ error: 'form query parameter is required' }, 400);
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('form-fields', { form }), await rangeCacheOpen(project.id, range), () =>
    formFieldReport(project.id, range, filters, form));
  return c.json({ ...meta(range, filters), form, data });
});

/** What goes with converting on a goal: pages, events, properties and traits before the conversion. */
analytics.get('/:projectId/correlation', async (c) => {
  const project = c.get('project');
  const goalId = c.req.query('goalId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(goalId)) return c.json({ error: 'goalId query parameter is required' }, 400);
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('correlation', { goalId }), await rangeCacheOpen(project.id, range), () =>
    correlation(project.id, range, filters, goalId));
  if (!data) return c.json({ error: 'Goal not found' }, 404);
  return c.json({ ...meta(range, filters), ...data });
});

/** Why a cohort fails to convert, without picking a specific exit page first. */
analytics.get('/:projectId/lift', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const exitPath = c.req.query('exitPath') || undefined;
  const scoped = omitFilters(filters, ['exitPath']);
  const data = await cached(keyFor('lift', { exitPath }), (await rangeCacheOpen(project.id, range)), () =>
    segmentLift(project.id, range, scoped, exitPath ? { exitPath } : { notConverted: true }));
  return c.json({ ...meta(range, filters), target: exitPath ?? 'non-converting sessions', data });
});

// ─────────────────────────────────────────────────────────────
// Errors
// ─────────────────────────────────────────────────────────────

analytics.get('/:projectId/errors', async (c) => {
  const project = c.get('project');
  const { range, filters, keyFor } = context(c, project);
  const includeResolved = c.req.query('includeResolved') === 'true';

  const data = await cached(keyFor('errors', { includeResolved }), (await rangeCacheOpen(project.id, range)), () =>
    errorsInRange(project.id, range, { includeResolved, limit: 100 }));

  return c.json({
    ...meta(range, filters),
    filtersIgnored: hasAnyFilter(filters),
    ...data,
  });
});

analytics.post('/:projectId/errors/:fingerprint/resolve', requireProject('member'), async (c) => {
  const project = c.get('project');
  const resolved = c.req.query('resolved') !== 'false';
  await db.execute(sql`
    UPDATE error_groups SET resolved = ${resolved}
    WHERE project_id = ${project.id} AND fingerprint = ${c.req.param('fingerprint')}
  `);
  await invalidateProject(project.id);
  return c.json({ ok: true, resolved });
});

// ─────────────────────────────────────────────────────────────
// Realtime
// ─────────────────────────────────────────────────────────────

/** Individual sessions, newest first, keyset-paginated. Not cached: it is a browse view. */
analytics.get('/:projectId/sessions', async (c) => {
  const project = c.get('project');
  const { range, filters } = context(c, project);
  const flagParam = c.req.query('flag');
  const flag = (SESSION_FLAGS as readonly string[]).includes(flagParam ?? '') ? (flagParam as SessionFlag) : undefined;
  const data = await listSessions(project.id, range, filters, {
    flag,
    cursor: c.req.query('cursor'),
    limit: Number(c.req.query('limit')) || 50,
  });
  return c.json({ ...meta(range, filters), flag: flag ?? null, ...data });
});

/** Every event of one session in order, plus the visitor's other sessions in persistent mode. */
analytics.get('/:projectId/sessions/:sessionId', async (c) => {
  const project = c.get('project');
  const sessionId = c.req.param('sessionId') ?? '';
  if (!sessionId || sessionId.length > 40) return c.json({ error: 'Not found' }, 404);
  const data = await sessionTimeline(project.id, sessionId, project.identityMode);
  if (!data) return c.json({ error: 'Not found' }, 404);
  return c.json(data);
});

/** The rrweb recording of one session, for the replay player. */
analytics.get('/:projectId/sessions/:sessionId/replay', async (c) => {
  const project = c.get('project');
  const sessionId = c.req.param('sessionId') ?? '';
  if (!sessionId || sessionId.length > 40) return c.json({ error: 'Not found' }, 404);
  const events = await loadReplay(project.id, sessionId);
  if (!events.length) return c.json({ error: 'No recording for this session' }, 404);
  c.header('Cache-Control', 'private, max-age=60');
  return c.json({ events });
});

/** How far down one page visitors get, in 5% bands, with the average fold. */
analytics.get('/:projectId/scrollmap', async (c) => {
  const project = c.get('project');
  const path = c.req.query('path');
  if (!path) return c.json({ error: 'path query parameter is required' }, 400);
  const { range, filters, keyFor } = context(c, project);
  const data = await cached(keyFor('scrollmap', { path }), await rangeCacheOpen(project.id, range), () =>
    scrollMap(project.id, range, filters, path));
  return c.json({ ...meta(range, filters), path, ...data });
});

/**
 * Click heatmap for one page.
 *
 * Returns click coordinates in normalised document space (0–1) so the client
 * can render the heatmap regardless of the user's actual viewport size at
 * capture time. The query plan is bounded: a single range scan over events
 * filtered by (project, type, path) with a server-side sample cap so a
 * runaway site can never make this endpoint slow.
 */
analytics.get('/:projectId/heatmap', async (c) => {
  const project = c.get('project');
  const path = c.req.query('path');
  if (!path) return c.json({ error: 'path query parameter is required' }, 400);

  const q = c.req.query.bind(c.req);
  const range = resolveRange(
    { preset: q('preset'), from: q('from'), to: q('to') },
    project.timezone,
  );
  const sampleSize = Math.min(Number(q('sample')) || 5000, 20_000);
  const filters = parseFilters(q);

  const rows = (await db.execute(sql`
    SELECT (e.payload->>'dx')::float AS dx,
           (e.payload->>'dy')::float AS dy,
           (e.payload->>'vw')::float AS vw,
           (e.payload->>'vh')::float AS vh,
           (e.payload->>'dh')::float AS dh,
           (e.payload->>'dw')::float AS dw
    FROM events e
    WHERE e.project_id = ${project.id}
      AND e.type = 'click'
      AND e.path = ${path}
      AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
      AND ${eventConditions({ ...filters, path: undefined }, project.id)}
    ORDER BY RANDOM()
    LIMIT ${sampleSize}
  `)) as unknown as Array<Record<string, unknown>>;

  const points = rows
    .map((r) => {
      const dx = Number(r.dx ?? 0);
      const dy = Number(r.dy ?? 0);
      const width = Number(r.dw ?? 0);
      const height = Number(r.dh ?? 0);
      // Document size is required. Falling back to the viewport pins every
      // click below the first screen to the bottom edge.
      if (!(width > 0) || !(height > 0)) return null;
      return {
        x: Math.max(0, Math.min(1, dx / width)),
        y: Math.max(0, Math.min(1, dy / height)),
      };
    })
    .filter((p): p is { x: number; y: number } => !!p && Number.isFinite(p.x) && Number.isFinite(p.y));

  return c.json({
    range: { from: range.fromDate, to: range.toDate },
    path,
    sample: points.length,
    points,
  });
});

analytics.get('/:projectId/live', async (c) => {
  const project = c.get('project');
  const [visitors, pathRows] = await Promise.all([liveCount(project.id), livePages(project.id)]);

  // Last 30 minutes of pageviews, minute by minute.
  const minutes = (await db.execute(sql`
    SELECT date_trunc('minute', e.timestamp) AS bucket, COUNT(*) AS pageviews
    FROM events e
    WHERE e.project_id = ${project.id} AND e.type = 'pageview'
      AND e.timestamp >= NOW() - interval '30 minutes'
      AND EXISTS (
        SELECT 1 FROM sessions hs
        WHERE hs.project_id = e.project_id AND hs.session_id = e.session_id
          AND hs.is_bot = FALSE AND hs.pageview_count > 0
      )
    GROUP BY 1 ORDER BY 1
  `)) as unknown as Array<Record<string, unknown>>;

  return c.json({
    liveVisitors: visitors,
    pages: pathRows,
    lastThirtyMinutes: minutes.map((m) => ({
      bucket: m.bucket,
      pageviews: Number(m.pageviews ?? 0),
    })),
  });
});

// ─────────────────────────────────────────────────────────────
// Export
// ─────────────────────────────────────────────────────────────

/** Serialise rows to RFC-4180 CSV. */
function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  // Quote when the value contains a comma, a quote, or a line break.
  const needsQuoting = (s: string): boolean => {
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code === 34 || code === 44 || code === 10 || code === 13) return true;
    }
    return false;
  };
  const escape = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return needsQuoting(s) ? `"${s.split('"').join('""')}"` : s;
  };
  const CRLF = String.fromCharCode(13, 10);
  const lines = [headers.join(',')];
  for (const row of rows) lines.push(headers.map((h) => escape(row[h])).join(','));
  return lines.join(CRLF);
}

const EXPORTABLE = ['pages', 'exits', 'events', 'timeseries', 'source', 'channel', 'referrer',
  'country', 'device', 'browser', 'os', 'utm_source', 'utm_medium', 'utm_campaign',
  'entry_page', 'exit_page'] as const;

analytics.get('/:projectId/export', async (c) => {
  const project = c.get('project');
  const report = c.req.query('report') || 'pages';
  const format = c.req.query('format') === 'json' ? 'json' : 'csv';

  if (!EXPORTABLE.includes(report as (typeof EXPORTABLE)[number])) {
    return c.json({ error: `Unknown report. Supported: ${EXPORTABLE.join(', ')}` }, 400);
  }

  const { range, filters } = context(c, project);
  let rows: Array<Record<string, unknown>>;

  if (report === 'pages') rows = await pages(project.id, range, filters, 5000) as unknown as Array<Record<string, unknown>>;
  else if (report === 'exits') rows = await exitPages(project.id, range, filters, 5000) as unknown as Array<Record<string, unknown>>;
  else if (report === 'events') rows = await customEvents(project.id, range, filters, 5000) as unknown as Array<Record<string, unknown>>;
  else if (report === 'timeseries') rows = await timeseries(project.id, range, filters) as unknown as Array<Record<string, unknown>>;
  else rows = await breakdown(project.id, range, filters, report, 5000) as unknown as Array<Record<string, unknown>>;

  const filename = `${project.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${report}-${range.fromDate}-to-${range.toDate}`;

  if (format === 'json') {
    return c.json({ ...meta(range, filters), report, rows });
  }

  return new Response(toCsv(rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}.csv"`,
    },
  });
});

// ─────────────────────────────────────────────────────────────
// "Export for AI" — the whole project in one file
// ─────────────────────────────────────────────────────────────

analytics.get('/:projectId/ai-export', async (c) => {
  const project = c.get('project');
  const q = c.req.query.bind(c.req);
  const range = resolveRange(
    { preset: q('preset') || 'last_30d', from: q('from'), to: q('to'), granularity: q('granularity'), compare: q('compare') || 'previous' },
    project.timezone,
  );
  const base = `${project.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-pulse-${range.fromDate}-to-${range.toDate}`;

  // Signed-in members already see every lead in the inbox, so the download includes them.
  const bundle = await buildExport(project, range, { includeLeadContacts: q('contacts') !== '0' });
  if (q('format') === 'json') {
    return c.body(JSON.stringify(bundle, null, 2), 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${base}.json"`,
    });
  }
  return c.body(exportToMarkdown(bundle), 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    ...(q('download') === '0' ? {} : { 'Content-Disposition': `attachment; filename="${base}.md"` }),
  });
});

export default analytics;
