/**
 * Scheduled email reports: a weekly or monthly summary of one project, sent to
 * members who subscribe themselves. Each subscription records the last period
 * it was sent for, so a pass is idempotent: running it every ten minutes sends
 * each report exactly once, and a failed send is retried on the next pass.
 */

import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { projects } from '../db/schema.js';
import { env } from '../config.js';
import { buildDigest, type Digest } from './digest.js';
import { sendMail, mailConfigured } from './mail.js';
import { addDays, addMonths, resolveRange, todayIn } from './time.js';

export type Frequency = 'weekly' | 'monthly';

/** The last complete week (Monday to Sunday) or calendar month before `today`. */
export function reportPeriod(frequency: Frequency, today: string): { key: string; from: string; to: string } {
  if (frequency === 'monthly') {
    const thisMonth = `${today.slice(0, 7)}-01`;
    const from = addMonths(thisMonth, -1);
    return { key: `M:${from.slice(0, 7)}`, from, to: addDays(thisMonth, -1) };
  }
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const thisMonday = addDays(today, -((dow + 6) % 7));
  const from = addDays(thisMonday, -7);
  return { key: `W:${from}`, from, to: addDays(thisMonday, -1) };
}

export function newUnsubscribeToken(): string {
  return randomBytes(24).toString('base64url');
}

const fmt = (n: number) => n.toLocaleString('en-US');
const fmtSec = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function renderReport(d: Digest, frequency: Frequency, links: { dashboard: string; unsubscribe: string }) {
  const h = d.headline;
  const change = h.visitorsChangePct === null ? '' : ` (${h.visitorsChangePct > 0 ? '+' : ''}${h.visitorsChangePct}% vs previous)`;
  const subject = `${d.project.name}: ${frequency} report, ${d.period.from} to ${d.period.to}`;
  const stats: Array<[string, string]> = [
    ['Visitors', `${fmt(h.visitors)}${change}`],
    ['Pageviews', fmt(h.pageviews)],
    ['Bounce rate', `${h.bounceRate}%`],
    ['Avg. session', fmtSec(h.avgSessionSec)],
    ['Conversions', `${fmt(h.conversions)} (${h.conversionRate}%)`],
  ];
  const findings = d.findings.slice(0, 6);
  const tag = (k: string) => (k === 'win' ? 'Win' : k === 'problem' ? 'Problem' : 'Watch');

  const text = [
    `${d.project.name} (${d.project.domain})`,
    `${d.period.from} to ${d.period.to}`,
    '',
    ...stats.map(([k, v]) => `${k}: ${v}`),
    '',
    d.narrative,
    ...(findings.length ? ['', 'What stood out:', ...findings.map((f) => `- [${tag(f.kind)}] ${f.headline}: ${f.detail}`)] : []),
    '',
    `Open the dashboard: ${links.dashboard}`,
    '',
    `You get this because you subscribed to ${frequency} reports. Unsubscribe: ${links.unsubscribe}`,
  ].join('\n');

  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#1f2d1c;max-width:560px;margin:0 auto;padding:24px">
<h2 style="margin:0 0 4px">${escapeHtml(d.project.name)}</h2>
<p style="margin:0 0 16px;color:#4b5b47">${escapeHtml(d.period.from)} to ${escapeHtml(d.period.to)} · ${escapeHtml(d.project.domain)}</p>
<table style="border-collapse:collapse;width:100%;margin-bottom:16px">${stats.map(([k, v]) =>
    `<tr><td style="padding:6px 0;color:#4b5b47">${k}</td><td style="padding:6px 0;text-align:right;font-weight:600">${escapeHtml(v)}</td></tr>`).join('')}</table>
<p style="line-height:1.5">${escapeHtml(d.narrative)}</p>
${findings.length ? `<h3 style="margin:20px 0 8px;font-size:15px">What stood out</h3><ul style="padding-left:18px;line-height:1.5">${findings.map((f) =>
    `<li><strong>${tag(f.kind)}:</strong> ${escapeHtml(f.headline)}. <span style="color:#4b5b47">${escapeHtml(f.detail)}</span></li>`).join('')}</ul>` : ''}
<p style="margin:24px 0"><a href="${escapeHtml(links.dashboard)}" style="background:#2d6e32;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none">Open the dashboard</a></p>
<p style="font-size:12px;color:#6b7a67">You get this because you subscribed to ${frequency} reports. <a href="${escapeHtml(links.unsubscribe)}" style="color:#6b7a67">Unsubscribe</a></p>
</body></html>`;

  return { subject, text, html };
}

/** Build and send one report. Returns false when nothing was sent. */
export async function sendReport(sub: { projectId: string; email: string; frequency: Frequency; unsubToken: string }, period: { from: string; to: string }) {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, sub.projectId) });
  if (!project) return false;
  const range = resolveRange({ preset: 'custom', from: period.from, to: period.to, compare: 'previous' }, project.timezone);
  const digest = await buildDigest(project, range);
  const origin = env.APP_ORIGIN.replace(/\/$/, '');
  const { subject, text, html } = renderReport(digest, sub.frequency, {
    dashboard: `${origin}/dashboard/${project.id}?preset=custom&from=${period.from}&to=${period.to}`,
    unsubscribe: `${origin}/api/reports/unsubscribe?token=${encodeURIComponent(sub.unsubToken)}`,
  });
  return sendMail(sub.email, subject, text, html);
}

interface DueRow { id: string; project_id: string; email: string; frequency: Frequency; last_sent_period: string | null; unsub_token: string; timezone: string }

export async function runReportPass(): Promise<void> {
  if (!mailConfigured()) return;
  // Only people who can still open the project receive its report.
  const subs = (await db.execute(sql`
    SELECT r.id::text, r.project_id, u.email, r.frequency, r.last_sent_period, r.unsub_token, p.timezone
    FROM report_subscriptions r
    JOIN users u ON u.id = r.user_id
    JOIN projects p ON p.id = r.project_id AND p.is_active = TRUE
    WHERE p.user_id = r.user_id
       OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = r.project_id AND m.user_id = r.user_id)
  `)) as unknown as DueRow[];

  for (const sub of subs) {
    const period = reportPeriod(sub.frequency, todayIn(sub.timezone));
    if (sub.last_sent_period === period.key) continue;
    try {
      const sent = await sendReport({ projectId: sub.project_id, email: sub.email, frequency: sub.frequency, unsubToken: sub.unsub_token }, period);
      if (!sent) continue;
      await db.execute(sql`UPDATE report_subscriptions SET last_sent_period = ${period.key} WHERE id = ${sub.id}::uuid`);
      console.log(`[reports] sent ${sub.frequency} report ${period.key} for ${sub.project_id}`);
    } catch (e) {
      console.error(`[reports] failed for ${sub.id}:`, e instanceof Error ? e.message : e);
    }
  }
}
