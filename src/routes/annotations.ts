import { Hono } from 'hono';
import { z } from 'zod';
import { and, asc, between, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { annotations } from '../db/schema.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { resolveRange } from '../lib/time.js';
import type { AppEnv } from '../lib/types.js';

/**
 * Chart annotations: dated notes ("launched pricing", "ads paused") drawn on
 * the traffic chart so a spike or dip can be explained at a glance.
 */
const router = new Hono<AppEnv>();
router.use('*', authMiddleware);
router.use('/:projectId', requireProject('viewer'));
router.use('/:projectId/*', requireProject('viewer'));

export const COLORS = ['slate', 'green', 'blue', 'amber', 'red', 'purple'] as const;

const annotationSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'Invalid date'),
  text: z.string().trim().min(1).max(200),
  color: z.enum(COLORS).default('slate'),
});

router.get('/:projectId', async (c) => {
  const project = c.get('project');
  const q = c.req.query.bind(c.req);
  const range = resolveRange({ preset: q('preset'), from: q('from'), to: q('to') }, project.timezone);
  const rows = await db.select().from(annotations)
    .where(and(eq(annotations.projectId, project.id), between(annotations.day, range.fromDate, range.toDate)))
    .orderBy(asc(annotations.day), asc(annotations.createdAt));
  return c.json({ annotations: rows });
});

router.post('/:projectId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const body = annotationSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);
  const [annotation] = await db.insert(annotations).values({
    projectId: project.id,
    day: body.data.day,
    text: body.data.text,
    color: body.data.color,
    createdBy: c.get('userId'),
  }).returning();
  return c.json({ annotation }, 201);
});

router.delete('/:projectId/:annotationId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = c.req.param('annotationId') ?? '';
  if (!z.string().uuid().safeParse(id).success) return c.json({ error: 'Not found' }, 404);
  const deleted = await db.delete(annotations)
    .where(and(eq(annotations.id, id), eq(annotations.projectId, project.id)))
    .returning();
  if (!deleted.length) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
});

export default router;
