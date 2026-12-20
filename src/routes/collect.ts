import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { db } from '../db/index.js';
import { projects, surveys } from '../db/schema.js';
import { and, eq, or } from 'drizzle-orm';
import { sanitizeSurveyEvent } from '../lib/surveys.js';
import { replayChunkSchema, hasFullSnapshot, storeReplayChunk, MAX_CHUNK_BYTES, MAX_SESSION_BYTES } from '../lib/replay.js';
import { redis, touchLive, rateLimit } from '../lib/redis.js';
import { enqueue, enqueueBatch, type QueuedEvent } from '../lib/queue.js';
import { resolveVisitor, resolveSession, peekSession, clientIp } from '../lib/identity.js';
import { parseAgent, countryFrom, regionFrom, cityFrom } from '../lib/ua.js';
import { countryFromIp } from '../lib/geo.js';
import { classify, extractUtm, parseHost, isSelfReferral } from '../lib/referrer.js';
import { pathExcluded } from '../lib/match.js';
import { env } from '../config.js';
import { derivedEventId, normaliseEventId } from '../lib/event-id.js';

const collect = new Hono();

/** Event types the collector will accept. Anything else is dropped. */
const EVENT_TYPES = [
  'pageview', 'custom', 'click', 'rage_click', 'dead_click', 'js_error',
  'performance', 'form_start', 'form_submit', 'form_abandon', 'quick_back',
  'scroll', 'session_end', 'identify',
  'outbound', 'download', 'site_search', 'not_found', 'exposure', 'survey',
] as const;

const singleEvent = z.object({
  t: z.enum(EVENT_TYPES).default('pageview'),
  n: z.string().max(120).nullish(),
  u: z.string().max(2048).nullish(),
  r: z.string().max(2048).nullish(),
  ts: z.string().max(40).nullish(),
  props: z.record(z.unknown()).nullish(),
  /** Client event id, reused across retries. */
  eid: z.string().max(64).nullish(),
});

/**
 * Custom event properties come from site code we do not control. Cap them so
 * one runaway call cannot bloat the events table or the property reports:
 * 30 keys of up to 40 characters, scalar values, strings up to 500 characters.
 * Nested values are kept as their JSON text.
 */
export function capProps(props: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!props) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props).slice(0, 30)) {
    const key = k.trim().slice(0, 40);
    if (!key || v === undefined) continue;
    if (v === null || typeof v === 'boolean') out[key] = v;
    else if (typeof v === 'number') out[key] = Number.isFinite(v) ? v : null;
    else if (typeof v === 'string') out[key] = v.slice(0, 500);
    else out[key] = (JSON.stringify(v) ?? '').slice(0, 500);
  }
  return Object.keys(out).length ? out : null;
}

const payloadSchema = z.object({
  p: z.string().min(1).max(24),
  /** Durable visitor id from localStorage — only honoured in persistent mode. */
  d: z.string().max(64).nullish(),
  /** Application user id from `pulse('identify', …)`. */
  uid: z.string().max(120).nullish(),
  /** True when `navigator.webdriver` is set. Dropped as automation. */
  w: z.boolean().nullish(),
  /** Batched events share the envelope fields above. */
  b: z.array(singleEvent).max(50).optional(),
}).and(singleEvent.partial());

type ProjectConfig = {
  id: string;
  domain: string;
  isActive: boolean;
  identityMode: 'cookieless' | 'persistent';
  timezone: string;
  excludedPaths: string[];
  excludedIps: string[];
};

const PROJECT_CACHE_TTL = 300;

async function loadProject(projectId: string): Promise<ProjectConfig | null> {
  const key = `proj:${projectId}`;
  const hit = await redis.get(key);
  if (hit) {
    try {
      return JSON.parse(hit) as ProjectConfig;
    } catch {
      /* fall through to a fresh read */
    }
  }

  const row = await db.query.projects.findFirst({
    where: or(eq(projects.id, projectId), eq(projects.snippetId, projectId)),
  });
  if (!row) {
    // Negative-cache unknown ids briefly so a spam loop can't hammer Postgres.
    await redis.set(key, 'null', 'EX', 30);
    return null;
  }

  const config: ProjectConfig = {
    id: row.id,
    domain: row.domain,
    isActive: row.isActive,
    identityMode: row.identityMode === 'persistent' ? 'persistent' : 'cookieless',
    timezone: row.timezone || 'UTC',
    excludedPaths: row.excludedPaths ?? [],
    excludedIps: row.excludedIps ?? [],
  };
  await redis.set(key, JSON.stringify(config), 'EX', PROJECT_CACHE_TTL);
  if (row.snippetId && row.snippetId !== row.id) {
    await redis.set(`proj:${row.snippetId}`, JSON.stringify(config), 'EX', PROJECT_CACHE_TTL);
  }
  return config;
}

export async function invalidateProjectConfig(projectId: string): Promise<void> {
  await redis.del(`proj:${projectId}`);
}

/** Strip the query string down to the params that carry meaning. */
export function normalisePath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  // A full URL must become its path. Prefixing a slash produced fake pages
  // such as /https://example.com/pricing.
  if (/^https?:\/\//i.test(value)) {
    try { value = new URL(value).pathname || '/'; }
    catch { return null; }
  }
  const path = value.split('#')[0];
  const [base] = path.split('?');
  const clean = (base || '/').slice(0, 1024);
  return clean.startsWith('/') ? clean : `/${clean}`;
}

/** Parse a client timestamp. Returns null when the event is older than 24h. */
export function parseEventTimestamp(input: string | null | undefined): Date | null {
  if (!input) return new Date();
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) return new Date();
  const now = Date.now();
  if (parsed.getTime() > now + 300_000) return new Date();
  if (parsed.getTime() < now - 86_400_000) return null;
  return parsed;
}

async function readBody(c: { req: { json(): Promise<unknown>; text(): Promise<string> } }): Promise<unknown> {
  // sendBeacon and no-cors fetch both arrive as text/plain.
  try {
    return await c.req.json();
  } catch {
    try {
      return JSON.parse(await c.req.text());
    } catch {
      return null;
    }
  }
}

// ─────────────────────────────────────────────────────────────
// POST /api/collect — browser tracker
// ─────────────────────────────────────────────────────────────

collect.post('/', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
  const raw = await readBody(c);
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) return c.body(null, 204); // never surface schema detail to the page

  const body = parsed.data;
  if (body.w) return c.body(null, 204);

  const headers = { get: (n: string) => c.req.header(n) };
  const userAgent = c.req.header('user-agent') || '';
  const agent = parseAgent(userAgent);
  if (agent.isBot) return c.body(null, 204);

  const ip = clientIp(headers);

  // Identity, sessionisation and rate limiting all live in Redis. If it is
  // unreachable we answer 503 rather than inventing an identity — the tracker
  // persists the batch to localStorage on a non-2xx and replays it later, so
  // the data is delayed rather than lost or misattributed.
  let project: ProjectConfig | null;
  let identity: Awaited<ReturnType<typeof resolveVisitor>>;
  let sessionId: string;
  try {
    project = await loadProject(body.p);
    if (!project || !project.isActive) return c.body(null, 204);
    if (project.excludedIps.includes(ip)) return c.body(null, 204);

    identity = await resolveVisitor({
      projectId: project.id,
      ip,
      userAgent,
      durableId: body.d ?? null,
      userId: body.uid ?? null,
      identityMode: project.identityMode,
      timezone: project.timezone,
    });

    const allowed = await rateLimit(
      `rl:${project.id}:${identity.visitorId}`,
      env.RATE_LIMIT_EVENTS,
      env.RATE_LIMIT_WINDOW_SEC,
    );
    if (!allowed) return c.body(null, 429);

    const incoming = body.b?.length ? body.b : [{ t: body.t ?? 'pageview', n: body.n, u: body.u, r: body.r, ts: body.ts, props: body.props, eid: body.eid }];
    const hasPageview = incoming.some((item) => (item.t ?? 'pageview') === 'pageview');
    const openSession = await peekSession(project.id, identity.visitorId);

    // Only a pageview may open a session. Late session_end / performance / clicks
    // after the idle timeout must not create a zero-pageview session.
    if (!openSession && !hasPageview) return c.body(null, 204);

    ({ sessionId } = await resolveSession(project.id, identity.visitorId));
  } catch (e) {
    console.error('[collect] identity unavailable:', e instanceof Error ? e.message : e);
    return c.body(null, 503);
  }

  const country = countryFrom(headers) ?? countryFromIp(ip);
  const region = regionFrom(headers);
  const city = cityFrom(headers);

  const batch = body.b?.length ? body.b : [{ t: body.t ?? 'pageview', n: body.n, u: body.u, r: body.r, ts: body.ts, props: body.props, eid: body.eid }];

  let livePath: string | null = null;
  const queued: QueuedEvent[] = [];
  const seenIds = new Set<string>();

  for (const item of batch) {
    const path = normalisePath(item.u);
    if (pathExcluded(path, project.excludedPaths)) continue;

    const ts = parseEventTimestamp(item.ts);
    if (!ts) continue;

    const utm = extractUtm(item.u);
    const referrerHost = parseHost(item.r);
    // A referrer pointing at the customer's own domain is internal navigation,
    // not an acquisition source.
    const externalReferrer = isSelfReferral(referrerHost, project.domain) ? null : item.r ?? null;
    const info = classify(externalReferrer, utm);

    const payload = item.t === 'custom' ? capProps(item.props)
      : item.t === 'survey' ? sanitizeSurveyEvent(item.props)
      : item.props ?? null;
    if (item.t === 'survey' && !payload) continue;

    const event: QueuedEvent = {
      projectId: project.id,
      eventId: normaliseEventId(item.eid),
      type: item.t ?? 'pageview',
      name: item.n?.slice(0, 120) ?? null,
      path,
      referrerHost: info.host,
      source: info.source,
      channel: info.channel,
      visitorId: identity.visitorId,
      sessionId,
      userId: body.uid?.slice(0, 120) ?? null,
      country,
      region,
      city,
      device: agent.device,
      browser: agent.browser,
      os: agent.os,
      userAgent: userAgent.slice(0, 512) || null,
      utmSource: utm.source ?? null,
      utmMedium: utm.medium ?? null,
      utmCampaign: utm.campaign ?? null,
      utmTerm: utm.term ?? null,
      utmContent: utm.content ?? null,
      payload,
      timestamp: ts.toISOString(),
    };

    // The same event id in one batch is a retry, even when the clock moved.
    if (event.eventId) {
      if (seenIds.has(event.eventId)) continue;
      seenIds.add(event.eventId);
    }

    queued.push(event);
    if (event.type === 'pageview' || livePath === null) livePath = path;
  }

  if (queued.length) {
    const ok = await enqueueBatch(queued);
    if (!ok) return c.body(null, 503);
  }

  // Live counts are cosmetic — never fail an accepted event over them.
  if (livePath !== null) {
    try {
      await touchLive(project.id, identity.visitorId, livePath);
    } catch {
      /* ignore */
    }
  }

  return c.body(null, 204);
});

// ─────────────────────────────────────────────────────────────
// GET /api/collect/surveys?p= — active surveys for the on-site widget (s.js)
//
// Public like the collector: it only exposes what the site is about to show
// its own visitors. Cached so a busy site costs one query a minute.
// ─────────────────────────────────────────────────────────────

const SURVEY_CACHE_TTL = 60;

export async function invalidateSurveyCache(projectId: string): Promise<void> {
  await redis.del(`surveys:${projectId}`);
}

collect.get('/surveys', async (c) => {
  const p = c.req.query('p');
  c.header('Cache-Control', `public, max-age=${SURVEY_CACHE_TTL}`);
  if (!p || p.length > 24) return c.json({ surveys: [] });
  try {
    const project = await loadProject(p);
    if (!project || !project.isActive) return c.json({ surveys: [] });
    const key = `surveys:${project.id}`;
    const hit = await redis.get(key);
    if (hit) return c.body(hit, 200, { 'Content-Type': 'application/json' });
    const list = await db.select({ id: surveys.id, questions: surveys.questions, targeting: surveys.targeting })
      .from(surveys)
      .where(and(eq(surveys.projectId, project.id), eq(surveys.status, 'active')));
    const body = JSON.stringify({ surveys: list });
    await redis.set(key, body, 'EX', SURVEY_CACHE_TTL);
    return c.body(body, 200, { 'Content-Type': 'application/json' });
  } catch (e) {
    console.error('[collect] surveys unavailable:', e instanceof Error ? e.message : e);
    return c.json({ surveys: [] });
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/collect/replay — session replay batches from r.js
//
// The browser never knows its session id, so a batch is matched to the open
// session exactly as events are: same visitor resolution, then the session
// Redis holds for that visitor. No open session means nothing to attach to.
// Answers { snapshot: true } when the recorder must send a full snapshot
// first, and { stop: true } once the session has used its byte budget.
// ─────────────────────────────────────────────────────────────

const REPLAY_STATE_TTL = 6 * 3600;

collect.post('/replay', bodyLimit({ maxSize: MAX_CHUNK_BYTES, onError: (c) => c.json({ stop: true }, 413) }), async (c) => {
  const length = Number(c.req.header('content-length') || 0);
  if (length > MAX_CHUNK_BYTES) return c.json({ stop: true }, 413);
  let raw: unknown;
  try {
    const text = await c.req.text();
    if (text.length > MAX_CHUNK_BYTES) return c.json({ stop: true }, 413);
    raw = JSON.parse(text);
  } catch {
    return c.body(null, 204);
  }
  const parsed = replayChunkSchema.safeParse(raw);
  if (!parsed.success) return c.body(null, 204);
  const body = parsed.data;

  const userAgent = c.req.header('user-agent') || '';
  if (parseAgent(userAgent).isBot) return c.body(null, 204);
  const ip = clientIp({ get: (n: string) => c.req.header(n) });

  try {
    const project = await loadProject(body.p);
    if (!project || !project.isActive || project.excludedIps.includes(ip)) return c.body(null, 204);
    const identity = await resolveVisitor({
      projectId: project.id, ip, userAgent,
      durableId: body.d ?? null, userId: body.uid ?? null,
      identityMode: project.identityMode, timezone: project.timezone,
    });
    if (!(await rateLimit(`rlr:${project.id}:${identity.visitorId}`, 120, 60))) return c.body(null, 429);
    const sessionId = await peekSession(project.id, identity.visitorId);
    if (!sessionId) return c.json({ stop: true });

    const stateKey = `rp:${project.id}:${sessionId}`;
    const used = Number(await redis.get(stateKey) ?? -1);
    if (used < 0 && !hasFullSnapshot(body.e)) return c.json({ snapshot: true });
    if (used >= MAX_SESSION_BYTES) return c.json({ stop: true });

    const stored = await storeReplayChunk(project.id, sessionId, body.seq, body.e);
    await redis.set(stateKey, String(Math.max(used, 0) + stored), 'EX', REPLAY_STATE_TTL);
    return c.json({ ok: true });
  } catch (e) {
    console.error('[collect] replay chunk failed:', e instanceof Error ? e.message : e);
    return c.body(null, 503);
  }
});

// ─────────────────────────────────────────────────────────────
// POST /api/collect/server — trusted server-side ingestion
//
// Authenticated with the project's secret write key, so a backend can record
// events (payment_succeeded, subscription_cancelled) the browser must not be
// trusted to report. Identity comes from the caller, not from a fingerprint.
// ─────────────────────────────────────────────────────────────

const serverEventSchema = z.object({
  event: z.string().min(1).max(120),
  userId: z.string().min(1).max(120),
  path: z.string().max(2048).nullish(),
  properties: z.record(z.unknown()).nullish(),
  timestamp: z.string().max(40).nullish(),
  eventId: z.string().max(64).nullish(),
});

collect.post('/server', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Body too large' }, 413) }), async (c) => {
  const authHeader = c.req.header('authorization') || '';
  const writeKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!writeKey) return c.json({ error: 'Missing write key' }, 401);

  const project = await db.query.projects.findFirst({ where: eq(projects.writeKey, writeKey) });
  if (!project || !project.isActive) return c.json({ error: 'Invalid write key' }, 401);

  const parsed = serverEventSchema.safeParse(await readBody(c));
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const body = parsed.data;

  const ts = parseEventTimestamp(body.timestamp) ?? new Date();

  const identity = await resolveVisitor({
    projectId: project.id,
    ip: '',
    userAgent: '',
    userId: body.userId,
    identityMode: 'persistent',
    timezone: project.timezone,
  });
  // Server events must not open a session. A payment or webhook with no pageview
  // would otherwise create a visit that reports then have to hide.
  const sessionId = (await peekSession(project.id, identity.visitorId))
    ?? `srv-${normaliseEventId(body.eventId) ?? 'unattributed'}`;

  const eventId = normaliseEventId(body.eventId) ?? derivedEventId([
    project.id, body.event, body.userId, body.path ?? '', ts.toISOString(), JSON.stringify(body.properties ?? null),
  ]);

  const ok = await enqueue({
    projectId: project.id,
    eventId,
    type: 'custom',
    name: body.event.slice(0, 120),
    path: normalisePath(body.path),
    referrerHost: null,
    source: 'Server',
    channel: 'Other',
    visitorId: identity.visitorId,
    sessionId,
    userId: body.userId,
    country: null,
    region: null,
    city: null,
    device: 'desktop',
    browser: 'Server',
    os: 'Server',
    userAgent: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmTerm: null,
    utmContent: null,
    payload: capProps(body.properties),
    timestamp: ts.toISOString(),
  });
  if (!ok) return c.json({ error: 'Enqueue failed' }, 503);

  return c.json({ ok: true }, 202);
});

export default collect;
