/**
 * On-site surveys and NPS. Definitions live in `surveys`; what visitors do with
 * a survey arrives through the normal collector as `survey` events
 * ({ survey, action: shown | dismissed | answered, answers }), so responses get
 * the same visitor, session, bot filtering and segment filters as everything else.
 */

import { z } from 'zod';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { eventConditions, type Filters } from './filters.js';
import type { DayRange } from './time.js';

type Row = Record<string, unknown>;
const rows = async (s: SQL) => (await db.execute(s)) as unknown as Row[];
const n = (v: unknown) => Number(v ?? 0) || 0;

export const questionSchema = z.object({
  id: z.string().regex(/^q[1-3]$/),
  type: z.enum(['nps', 'rating', 'choice', 'text']),
  text: z.string().trim().min(1).max(200),
  choices: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
}).refine((q) => q.type !== 'choice' || (q.choices?.length ?? 0) >= 2, 'A choice question needs at least two choices');

export const targetingSchema = z.object({
  /** Exact path, `/blog/*` prefix, or empty for every page. */
  path: z.string().trim().max(300).default(''),
  device: z.enum(['any', 'mobile', 'desktop']).default('any'),
  delaySec: z.number().int().min(0).max(600).default(5),
  scrollPct: z.number().int().min(0).max(100).default(0),
  exitIntent: z.boolean().default(false),
  /** Percent of eligible visitors who see it. */
  sampleRate: z.number().int().min(1).max(100).default(100),
  thankYou: z.string().trim().max(200).default('Thanks for your feedback!'),
});

export const surveySchema = z.object({
  name: z.string().trim().min(1).max(120),
  questions: z.array(questionSchema).min(1).max(3)
    .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, 'Question ids must be unique'),
  targeting: targetingSchema,
});

export type Question = z.infer<typeof questionSchema>;

/**
 * What the collector keeps from a `survey` event. Text answers are capped and
 * emails and long digit runs masked, since visitors type whatever they like.
 */
export function sanitizeSurveyEvent(props: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!props || typeof props.survey !== 'string' || !/^[0-9a-f-]{36}$/i.test(props.survey)) return null;
  const action = props.action === 'shown' || props.action === 'dismissed' || props.action === 'answered' ? props.action : null;
  if (!action) return null;
  const out: Record<string, unknown> = { survey: props.survey.toLowerCase(), action };
  if (action === 'answered' && props.answers && typeof props.answers === 'object' && !Array.isArray(props.answers)) {
    const answers: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props.answers as Record<string, unknown>).slice(0, 3)) {
      if (!/^q[1-3]$/.test(k)) continue;
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10) answers[k] = v;
      else if (typeof v === 'string' && v.trim()) {
        answers[k] = v.trim().slice(0, 1000)
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
          .replace(/\d{6,}/g, '[number]');
      }
    }
    out.answers = answers;
  }
  return out;
}

/** NPS = % promoters (9-10) minus % detractors (0-6), from a 0-10 distribution. */
export function npsScore(distribution: number[]): number | null {
  const total = distribution.reduce((s, v) => s + v, 0);
  if (!total) return null;
  const promoters = (distribution[9] ?? 0) + (distribution[10] ?? 0);
  const detractors = distribution.slice(0, 7).reduce((s, v) => s + v, 0);
  return Math.round(((promoters - detractors) / total) * 100);
}

export async function surveyReport(projectId: string, range: DayRange & { tz: string }, filters: Filters, surveyId: string, questions: Question[]) {
  const scope = sql`e.project_id = ${projectId} AND e.type = 'survey' AND e.payload->>'survey' = ${surveyId}
    AND e.timestamp >= ${range.fromIso}::timestamptz AND e.timestamp < ${range.toIso}::timestamptz
    AND ${eventConditions(filters, projectId)}`;

  const [[funnel], answers, texts, weekly] = await Promise.all([
    rows(sql`
      SELECT COUNT(DISTINCT e.session_id) FILTER (WHERE e.payload->>'action' = 'shown') AS shown,
             COUNT(DISTINCT e.session_id) FILTER (WHERE e.payload->>'action' = 'dismissed') AS dismissed,
             COUNT(DISTINCT e.session_id) FILTER (WHERE e.payload->>'action' = 'answered') AS answered
      FROM events e WHERE ${scope}
    `),
    rows(sql`
      SELECT kv.key AS question, kv.value AS value, COUNT(*) AS responses
      FROM events e
      CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(e.payload->'answers') = 'object' THEN e.payload->'answers' ELSE '{}'::jsonb END) kv
      WHERE ${scope} AND e.payload->>'action' = 'answered'
      GROUP BY 1, 2
    `),
    rows(sql`
      SELECT kv.key AS question, kv.value AS text, e.path, e.session_id,
             to_char(e.timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
      FROM events e
      CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(e.payload->'answers') = 'object' THEN e.payload->'answers' ELSE '{}'::jsonb END) kv
      WHERE ${scope} AND e.payload->>'action' = 'answered' AND jsonb_typeof(e.payload->'answers'->kv.key) = 'string'
      ORDER BY e.timestamp DESC LIMIT 100
    `),
    rows(sql`
      SELECT to_char(date_trunc('week', e.timestamp AT TIME ZONE ${range.tz}), 'YYYY-MM-DD') AS week, kv.key AS question, kv.value AS value, COUNT(*) AS responses
      FROM events e
      CROSS JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(e.payload->'answers') = 'object' THEN e.payload->'answers' ELSE '{}'::jsonb END) kv
      WHERE ${scope} AND e.payload->>'action' = 'answered' AND jsonb_typeof(e.payload->'answers'->kv.key) = 'number'
      GROUP BY 1, 2, 3 ORDER BY 1
    `),
  ]);

  const shown = n(funnel?.shown);
  const answered = n(funnel?.answered);

  const results = questions.map((q) => {
    const mine = answers.filter((a) => a.question === q.id);
    if (q.type === 'text') {
      return {
        id: q.id, type: q.type, text: q.text,
        responses: mine.reduce((s, a) => s + n(a.responses), 0),
        answers: texts.filter((t) => t.question === q.id).slice(0, 50).map((t) => ({
          text: String(t.text), path: t.path ? String(t.path) : null,
          at: String(t.at), sessionId: String(t.session_id),
        })),
      };
    }
    if (q.type === 'choice') {
      const choices = (q.choices ?? []).map((label, i) => ({
        label, responses: n(mine.find((a) => String(a.value) === String(i))?.responses),
      }));
      return { id: q.id, type: q.type, text: q.text, responses: choices.reduce((s, c) => s + c.responses, 0), choices };
    }
    const max = q.type === 'nps' ? 10 : 5;
    const min = q.type === 'nps' ? 0 : 1;
    const distribution = Array.from({ length: max + 1 }, (_, v) => (v < min ? 0 : n(mine.find((a) => String(a.value) === String(v))?.responses)));
    const total = distribution.reduce((s, v) => s + v, 0);
    const average = total ? Math.round((distribution.reduce((s, c, v) => s + c * v, 0) / total) * 10) / 10 : null;
    const trend = [...new Set(weekly.filter((w) => w.question === q.id).map((w) => String(w.week)))].map((week) => {
      const dist = Array.from({ length: max + 1 }, (_, v) => n(weekly.find((w) => w.question === q.id && w.week === week && String(w.value) === String(v))?.responses));
      const t = dist.reduce((s, v) => s + v, 0);
      return { week, responses: t, score: q.type === 'nps' ? npsScore(dist) : t ? Math.round((dist.reduce((s, c, v) => s + c * v, 0) / t) * 10) / 10 : null };
    });
    return {
      id: q.id, type: q.type, text: q.text, responses: total,
      distribution: distribution.slice(min), min,
      average,
      nps: q.type === 'nps' ? npsScore(distribution) : null,
      trend,
    };
  });

  return {
    shown,
    dismissed: n(funnel?.dismissed),
    answered,
    responseRate: shown ? Math.round((answered / shown) * 1000) / 10 : 0,
    questions: results,
  };
}
