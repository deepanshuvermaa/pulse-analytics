import { Hono } from 'hono';
import { z } from 'zod';
import { and, asc, count, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { dashboards } from '../db/schema.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { trendQuerySchema } from '../lib/trends.js';
import type { AppEnv } from '../lib/types.js';

/** Custom dashboards: named, ordered grids of saved trend charts. */
const router = new Hono<AppEnv>();
router.use('*', authMiddleware);
router.use('/:projectId', requireProject('viewer'));
router.use('/:projectId/*', requireProject('viewer'));

const MAX_DASHBOARDS = 20;

const tileSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{4,24}$/i),
  name: z.string().trim().min(1).max(80),
  width: z.union([z.literal(1), z.literal(2)]).default(1),
  query: trendQuerySchema,
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  tiles: z.array(tileSchema).max(24).default([]),
});

const updateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  tiles: z.array(tileSchema).max(24).optional(),
});

const uuid = (v: string | undefined) => (v && z.string().uuid().safeParse(v).success ? v : null);

router.get('/:projectId', async (c) => {
  const project = c.get('project');
  const list = await db.select().from(dashboards)
    .where(eq(dashboards.projectId, project.id))
    .orderBy(asc(dashboards.createdAt));
  return c.json({ dashboards: list });
});

router.post('/:projectId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const body = createSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  const [{ n }] = await db.select({ n: count() }).from(dashboards).where(eq(dashboards.projectId, project.id));
  if (n >= MAX_DASHBOARDS) return c.json({ error: `A project can have at most ${MAX_DASHBOARDS} dashboards` }, 400);

  const [dashboard] = await db.insert(dashboards).values({
    projectId: project.id,
    name: body.data.name,
    tiles: body.data.tiles,
    createdBy: c.get('userId'),
  }).returning();
  return c.json({ dashboard }, 201);
});

router.patch('/:projectId/:dashboardId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('dashboardId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const body = updateSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  if (!Object.keys(body.data).length) return c.json({ error: 'Nothing to update' }, 400);

  const [dashboard] = await db.update(dashboards).set({ ...body.data, updatedAt: new Date() })
    .where(and(eq(dashboards.id, id), eq(dashboards.projectId, project.id)))
    .returning();
  if (!dashboard) return c.json({ error: 'Not found' }, 404);
  return c.json({ dashboard });
});

router.delete('/:projectId/:dashboardId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = uuid(c.req.param('dashboardId'));
  if (!id) return c.json({ error: 'Not found' }, 404);
  const deleted = await db.delete(dashboards)
    .where(and(eq(dashboards.id, id), eq(dashboards.projectId, project.id)))
    .returning();
  if (!deleted.length) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
});

export default router;
