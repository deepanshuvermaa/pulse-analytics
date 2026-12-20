import { Hono } from 'hono';
import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { segments } from '../db/schema.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { FILTER_KEYS, parseFilters, filterFingerprint } from '../lib/filters.js';
import type { AppEnv } from '../lib/types.js';

/** Saved segments: named filter sets any report can be switched to in one click. */
const router = new Hono<AppEnv>();
router.use('*', authMiddleware);
router.use('/:projectId', requireProject('viewer'));
router.use('/:projectId/*', requireProject('viewer'));

const MAX_SEGMENTS = 100;

const segmentSchema = z.object({
  name: z.string().trim().min(1).max(80),
  filters: z.record(z.enum(FILTER_KEYS), z.string().max(1024)),
});

router.get('/:projectId', async (c) => {
  const project = c.get('project');
  const rows = await db.select().from(segments)
    .where(eq(segments.projectId, project.id))
    .orderBy(asc(segments.name));
  return c.json({ segments: rows });
});

router.post('/:projectId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const body = segmentSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);

  // Store what the server would actually apply, so a saved segment can never
  // hold a value the filter parser would silently drop.
  const filters = filterFingerprint(parseFilters((k) => body.data.filters[k as keyof typeof body.data.filters]));
  if (!Object.keys(filters).length) return c.json({ error: 'A segment needs at least one valid filter' }, 400);

  const existing = await db.select({ id: segments.id }).from(segments).where(eq(segments.projectId, project.id));
  if (existing.length >= MAX_SEGMENTS) return c.json({ error: `A project can have at most ${MAX_SEGMENTS} segments` }, 400);

  const [segment] = await db.insert(segments).values({
    projectId: project.id,
    name: body.data.name,
    filters,
    createdBy: c.get('userId'),
  }).returning();
  return c.json({ segment }, 201);
});

router.delete('/:projectId/:segmentId', requireProject('member'), async (c) => {
  const project = c.get('project');
  const id = c.req.param('segmentId') ?? '';
  if (!z.string().uuid().safeParse(id).success) return c.json({ error: 'Not found' }, 404);
  const deleted = await db.delete(segments)
    .where(and(eq(segments.id, id), eq(segments.projectId, project.id)))
    .returning();
  if (!deleted.length) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
});

export default router;
