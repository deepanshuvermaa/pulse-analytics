import { Hono } from 'hono';
import { z } from 'zod';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { experiments, goals } from '../db/schema.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { experimentReport } from '../lib/experiments.js';
import { toDayRange, todayIn } from '../lib/time.js';
import type { AppEnv } from '../lib/types.js';

/** A/B experiments: definitions, start/stop, and the significance report over the whole run. */
const router = new Hono<AppEnv>();
router.use('*', authMiddleware);
router.use('/:projectId', requireProject('viewer'));
router.use('/:projectId/*', requireProject('viewer'));

const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  key: z.string().trim().regex(KEY, 'Use letters, digits, - and _ (max 64)'),
  variants: z.array(z.string().trim().min(1).max(40)).min(2).max(4)
    .refine((v) => new Set(v).size === v.length, 'Variant names must be unique'),
  goalId: z.string().uuid().nullish(),
});

const updateSchema = z.object({
  status: z.enum(['running', 'stopped']).optional(),
  goalId: z.string().uuid().nullish(),
});

const uuid = (v: string | undefined) => (v && z.string().uuid().safeParse(v).success ? v : null);

async function goalBelongs(projectId: string, goalId: string | null | undefined) {
  if (!goalId) return true;
  const goal = await db.query.goals.findFirst({ where: and(eq(goals.id, goalId), eq(goals.projectId, projectId)) });
  return !!goal;
}

router.get('/:projectId', async (c) => {
  const project = c.get('project');
  const list = await db.select().from(experiments)
    .where(eq(experiments.projectId, project.id))
    .orderBy(desc(experiments.createdAt));
  return c.json({ experiments: list });
});

router.post('/:projectId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const body = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  if (!(await goalBelongs(project.id, body.data.goalId))) return c.json({ error: 'Goal not found' }, 400);
  const exists = await db.query.experiments.findFirst({
    where: and(eq(experiments.projectId, project.id), eq(experiments.key, body.data.key)),
  });
  if (exists) return c.json({ error: 'An experiment with this key already exists' }, 409);

  const [experiment] = await db.insert(experiments).values({
    projectId: project.id,
    name: body.data.name,
    key: body.data.key,
    variants: body.data.variants,
    goalId: body.data.goalId ?? null,
  }).returning();
  return c.json({ experiment }, 201);
});

router.patch('/:projectId/:experimentId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('experimentId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const body = updateSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  if (!(await goalBelongs(project.id, body.data.goalId))) return c.json({ error: 'Goal not found' }, 400);

  const patch: Partial<typeof experiments.$inferInsert> = {};
  if (body.data.goalId !== undefined) patch.goalId = body.data.goalId;
  if (body.data.status === 'stopped') { patch.status = 'stopped'; patch.stoppedAt = new Date(); }
  if (body.data.status === 'running') { patch.status = 'running'; patch.stoppedAt = null; }
  if (!Object.keys(patch).length) return c.json({ error: 'Nothing to update' }, 400);

  const [experiment] = await db.update(experiments).set(patch)
    .where(and(eq(experiments.id, id), eq(experiments.projectId, project.id)))
    .returning();
  if (!experiment) return c.json({ error: 'Not found' }, 404);
  return c.json({ experiment });
});

router.delete('/:projectId/:experimentId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('experimentId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const deleted = await db.delete(experiments)
    .where(and(eq(experiments.id, id), eq(experiments.projectId, project.id)))
    .returning();
  if (!deleted.length) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
});

/** Results over the experiment's whole run, from its start to its stop (or today). */
router.get('/:projectId/:experimentId/report', async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('experimentId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const exp = await db.query.experiments.findFirst({ where: and(eq(experiments.id, id), eq(experiments.projectId, project.id)) });
  if (!exp) return c.json({ error: 'Not found' }, 404);

  const tz = project.timezone;
  const from = todayIn(tz, exp.startedAt);
  const to = todayIn(tz, exp.stoppedAt ?? new Date());
  const report = await experimentReport(project.id, toDayRange(from, to, tz), { key: exp.key, variants: exp.variants, goalId: exp.goalId });
  return c.json({ experiment: exp, period: { from, to }, ...report });
});

export default router;
