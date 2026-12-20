import { Hono } from 'hono';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { reportSubscriptions, users } from '../db/schema.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireProject } from '../middleware/project.js';
import { rateLimit } from '../lib/redis.js';
import { mailConfigured } from '../lib/mail.js';
import { newUnsubscribeToken, reportPeriod, sendReport, type Frequency } from '../lib/email-reports.js';
import { todayIn } from '../lib/time.js';
import type { AppEnv } from '../lib/types.js';

/**
 * Scheduled email reports. Members subscribe themselves, so a report only ever
 * goes to an address that has an account with access to the project.
 */
const router = new Hono<AppEnv>();

/** One-click unsubscribe from the email footer. No login: the token is the credential. */
router.get('/unsubscribe', async (c) => {
  const token = c.req.query('token') ?? '';
  if (token.length < 20 || token.length > 64) return c.text('This unsubscribe link is not valid.', 400);
  const deleted = await db.delete(reportSubscriptions).where(eq(reportSubscriptions.unsubToken, token)).returning();
  return c.text(deleted.length
    ? 'You are unsubscribed from this Pulse report. You can subscribe again from the project dashboard.'
    : 'You are already unsubscribed.');
});

router.use('/:projectId', authMiddleware, requireProject('viewer'));
router.use('/:projectId/*', authMiddleware, requireProject('viewer'));

router.get('/:projectId', async (c) => {
  const project = c.get('project');
  const sub = await db.query.reportSubscriptions.findFirst({
    where: and(eq(reportSubscriptions.projectId, project.id), eq(reportSubscriptions.userId, c.get('userId'))),
  });
  return c.json({ frequency: sub?.frequency ?? 'off', lastSentPeriod: sub?.lastSentPeriod ?? null, mailConfigured: mailConfigured() });
});

const subscriptionSchema = z.object({ frequency: z.enum(['off', 'weekly', 'monthly']) });

router.put('/:projectId', async (c) => {
  const project = c.get('project');
  const userId = c.get('userId');
  const body = subscriptionSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);

  const mine = and(eq(reportSubscriptions.projectId, project.id), eq(reportSubscriptions.userId, userId));
  if (body.data.frequency === 'off') {
    await db.delete(reportSubscriptions).where(mine);
    return c.json({ frequency: 'off' });
  }
  // Mark the period that just ended as sent, so subscribing does not trigger an
  // immediate email about a week the user never asked to hear about.
  const lastSentPeriod = reportPeriod(body.data.frequency, todayIn(project.timezone)).key;
  await db.insert(reportSubscriptions)
    .values({ projectId: project.id, userId, frequency: body.data.frequency, lastSentPeriod, unsubToken: newUnsubscribeToken() })
    .onConflictDoUpdate({
      target: [reportSubscriptions.projectId, reportSubscriptions.userId],
      set: { frequency: body.data.frequency, lastSentPeriod },
    });
  return c.json({ frequency: body.data.frequency });
});

/** Send the latest report to yourself now, to check delivery. */
router.post('/:projectId/test', async (c) => {
  const project = c.get('project');
  const userId = c.get('userId');
  if (!mailConfigured()) return c.json({ error: 'Email is not configured on this server. Set SMTP_URL or RESEND_API_KEY.' }, 400);
  if (!(await rateLimit(`rl:report-test:${userId}`, 3, 3600))) return c.json({ error: 'Test reports are limited to 3 an hour' }, 429);

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return c.json({ error: 'Not found' }, 404);
  const sub = await db.query.reportSubscriptions.findFirst({
    where: and(eq(reportSubscriptions.projectId, project.id), eq(reportSubscriptions.userId, userId)),
  });
  const frequency: Frequency = sub?.frequency === 'monthly' ? 'monthly' : 'weekly';
  const sent = await sendReport(
    { projectId: project.id, email: user.email, frequency, unsubToken: sub?.unsubToken ?? 'not-subscribed-test-only' },
    reportPeriod(frequency, todayIn(project.timezone)),
  );
  return sent ? c.json({ ok: true, to: user.email }) : c.json({ error: 'The mail server did not accept the message. Check the server logs.' }, 502);
});

export default router;
