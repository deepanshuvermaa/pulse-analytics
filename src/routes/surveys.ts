import { Hono } from 'hono';
import { z } from 'zod';
import { and, count, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { surveys } from '../db/schema.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { surveySchema, targetingSchema, surveyReport } from '../lib/surveys.js';
import { invalidateSurveyCache } from './collect.js';
import { resolveRange } from '../lib/time.js';
import { parseFilters, filterFingerprint } from '../lib/filters.js';
import { cacheKey, cached, rangeCacheOpen } from '../lib/cache.js';
import type { AppEnv } from '../lib/types.js';

/** On-site surveys: definitions, pause/resume, and the response report. */
const router = new Hono<AppEnv>();
router.use('*', authMiddleware);
router.use('/:projectId', requireProject('viewer'));
router.use('/:projectId/*', requireProject('viewer'));

const MAX_SURVEYS = 20;

// Questions are fixed once a survey exists: answers are stored by question id,
// so editing them would mix answers to different questions in one report.
const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  status: z.enum(['active', 'paused']).optional(),
  targeting: targetingSchema.optional(),
});

const uuid = (v: string | undefined) => (v && z.string().uuid().safeParse(v).success ? v : null);

router.get('/:projectId', async (c) => {
  const project = c.get('project');
  const list = await db.select().from(surveys)
    .where(eq(surveys.projectId, project.id))
    .orderBy(desc(surveys.createdAt));
  return c.json({ surveys: list });
});

router.post('/:projectId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const body = surveySchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  const [{ n }] = await db.select({ n: count() }).from(surveys).where(eq(surveys.projectId, project.id));
  if (n >= MAX_SURVEYS) return c.json({ error: `A project can have at most ${MAX_SURVEYS} surveys` }, 400);

  const [survey] = await db.insert(surveys).values({
    projectId: project.id,
    name: body.data.name,
    questions: body.data.questions,
    targeting: body.data.targeting,
    createdBy: c.get('userId'),
  }).returning();
  await invalidateSurveyCache(project.id);
  return c.json({ survey }, 201);
});

router.patch('/:projectId/:surveyId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('surveyId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const body = updateSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  if (!Object.keys(body.data).length) return c.json({ error: 'Nothing to update' }, 400);

  const [survey] = await db.update(surveys).set(body.data)
    .where(and(eq(surveys.id, id), eq(surveys.projectId, project.id)))
    .returning();
  if (!survey) return c.json({ error: 'Not found' }, 404);
  await invalidateSurveyCache(project.id);
  return c.json({ survey });
});

router.delete('/:projectId/:surveyId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('surveyId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const deleted = await db.delete(surveys)
    .where(and(eq(surveys.id, id), eq(surveys.projectId, project.id)))
    .returning();
  if (!deleted.length) return c.json({ error: 'Not found' }, 404);
  await invalidateSurveyCache(project.id);
  return c.json({ ok: true });
});

/** Responses within the dashboard's range and filters, so NPS can be cut by segment. */
router.get('/:projectId/:surveyId/report', async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('surveyId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const survey = await db.query.surveys.findFirst({ where: and(eq(surveys.id, id), eq(surveys.projectId, project.id)) });
  if (!survey) return c.json({ error: 'Not found' }, 404);

  const q = c.req.query.bind(c.req);
  const range = resolveRange({ preset: q('preset'), from: q('from'), to: q('to') }, project.timezone);
  const filters = parseFilters(q);
  const key = cacheKey(project.id, `survey:${survey.id}`, { from: range.fromDate, to: range.toDate, tz: range.tz, ...filterFingerprint(filters) });
  const report = await cached(key, await rangeCacheOpen(project.id, range), () =>
    surveyReport(project.id, range, filters, survey.id, survey.questions));
  return c.json({ range: { from: range.fromDate, to: range.toDate }, ...report });
});

export default router;
