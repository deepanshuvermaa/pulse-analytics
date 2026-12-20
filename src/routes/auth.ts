import { Hono } from 'hono';
import { z } from 'zod';
import { createHash, randomBytes } from 'node:crypto';
import { db } from '../db/index.js';
import { users, refreshTokens, passwordResetTokens } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { hashPassword, verifyPassword, createAccessToken, createRefreshToken, verifyRefreshToken } from '../lib/auth.js';
import { rateLimit } from '../lib/redis.js';
import { clientIp } from '../lib/identity.js';
import { env } from '../config.js';
import { sendMail, mailConfigured } from '../lib/mail.js';

function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function authLimited(c: { req: { header(n: string): string | undefined } }, email: string): Promise<boolean> {
  const ip = clientIp({ get: (n) => c.req.header(n) });
  const ipOk = await rateLimit(`rl:auth:ip:${ip}`, 20, 60);
  const emailOk = await rateLimit(`rl:auth:email:${email.toLowerCase()}`, 10, 60);
  return ipOk && emailOk;
}

const auth = new Hono();

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

// Register
auth.post('/register', async (c) => {
  const body = registerSchema.safeParse(await c.req.json());
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);

  const { email, password, name } = body.data;
  if (!(await authLimited(c, email))) return c.json({ error: 'Too many attempts' }, 429);

  const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (existing) return c.json({ error: 'Email already registered' }, 409);

  const [user] = await db.insert(users).values({
    email,
    passwordHash: await hashPassword(password),
    name,
    role: 'user',
  }).returning({ id: users.id, email: users.email, name: users.name, role: users.role });

  const accessToken = await createAccessToken(user.id);
  const refreshToken = await createRefreshToken(user.id);

  await db.insert(refreshTokens).values({
    userId: user.id,
    token: refreshToken,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });

  return c.json({ user, accessToken, refreshToken }, 201);
});

// Login
auth.post('/login', async (c) => {
  const body = loginSchema.safeParse(await c.req.json());
  if (!body.success) return c.json({ error: body.error.flatten() }, 400);

  const { email, password } = body.data;
  if (!(await authLimited(c, email))) return c.json({ error: 'Too many attempts' }, 429);

  const user = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return c.json({ error: 'Invalid credentials' }, 401);
  }

  const accessToken = await createAccessToken(user.id);
  const refreshToken = await createRefreshToken(user.id);

  await db.insert(refreshTokens).values({
    userId: user.id,
    token: refreshToken,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });

  return c.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    accessToken,
    refreshToken,
  });
});

// Refresh token
auth.post('/refresh', async (c) => {
  const { refreshToken: token } = await c.req.json();
  if (!token) return c.json({ error: 'Refresh token required' }, 400);

  try {
    const userId = await verifyRefreshToken(token);
    const stored = await db.query.refreshTokens.findFirst({ where: eq(refreshTokens.token, token) });
    if (!stored) return c.json({ error: 'Token revoked' }, 401);

    // Rotate: delete old, issue new
    await db.delete(refreshTokens).where(eq(refreshTokens.token, token));

    const accessToken = await createAccessToken(userId);
    const newRefreshToken = await createRefreshToken(userId);

    await db.insert(refreshTokens).values({
      userId,
      token: newRefreshToken,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    return c.json({ accessToken, refreshToken: newRefreshToken });
  } catch {
    return c.json({ error: 'Invalid refresh token' }, 401);
  }
});

// Get current user (fresh from DB)
auth.get('/me', async (c) => {
  const header = c.req.header('Authorization');
  if (!header?.startsWith('Bearer ')) return c.json({ error: 'Unauthorized' }, 401);
  try {
    const { verifyAccessToken } = await import('../lib/auth.js');
    const userId = await verifyAccessToken(header.slice(7));
    const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) return c.json({ error: 'Not found' }, 404);
    return c.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  } catch { return c.json({ error: 'Invalid token' }, 401); }
});

// Logout
auth.post('/logout', async (c) => {
  const { refreshToken: token } = await c.req.json();
  if (token) await db.delete(refreshTokens).where(eq(refreshTokens.token, token));
  return c.json({ success: true });
});

auth.post('/forgot', async (c) => {
  const body = z.object({ email: z.string().email() }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Email required' }, 400);
  const email = body.data.email.toLowerCase();
  if (!(await authLimited(c, email))) return c.json({ error: 'Too many attempts' }, 429);

  const user = await db.query.users.findFirst({ where: eq(users.email, body.data.email) });
  if (user) {
    const token = randomBytes(32).toString('hex');
    await db.insert(passwordResetTokens).values({
      userId: user.id,
      tokenHash: hashResetToken(token),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const link = `${env.APP_ORIGIN.replace(/\/$/, '')}/reset?token=${token}`;
    await sendMail(user.email, 'Reset your Pulse password', `Reset your password: ${link}\nThis link expires in one hour.`);
  }
  return c.json({ ok: true, mailConfigured: mailConfigured() });
});

auth.post('/reset', async (c) => {
  const body = z.object({
    token: z.string().min(16).max(128),
    password: z.string().min(8),
  }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid reset request' }, 400);
  if (!(await authLimited(c, 'reset'))) return c.json({ error: 'Too many attempts' }, 429);

  const row = await db.query.passwordResetTokens.findFirst({
    where: eq(passwordResetTokens.tokenHash, hashResetToken(body.data.token)),
  });
  if (!row || row.expiresAt.getTime() < Date.now()) return c.json({ error: 'Reset link is invalid or expired' }, 400);

  await db.update(users).set({ passwordHash: await hashPassword(body.data.password) }).where(eq(users.id, row.userId));
  await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, row.userId));
  await db.delete(refreshTokens).where(eq(refreshTokens.userId, row.userId));
  return c.json({ ok: true });
});

export default auth;
