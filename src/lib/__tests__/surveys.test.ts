import { describe, it, expect, vi } from 'vitest';

vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {}, acquireLock: vi.fn(), releaseLock: vi.fn() }));

const { sanitizeSurveyEvent, npsScore, surveySchema } = await import('../surveys.js');

const ID = '0b6c9f4e-3a4f-4c1e-9a55-7f3d2e1b0c9a';

describe('sanitizeSurveyEvent', () => {
  it('drops events without a survey id or a known action', () => {
    expect(sanitizeSurveyEvent(null)).toBeNull();
    expect(sanitizeSurveyEvent({ survey: 'x', action: 'shown' })).toBeNull();
    expect(sanitizeSurveyEvent({ survey: ID, action: 'clicked' })).toBeNull();
  });

  it('keeps scores and text, and masks emails and long numbers in text', () => {
    const out = sanitizeSurveyEvent({
      survey: ID.toUpperCase(),
      action: 'answered',
      answers: { q1: 9, q2: 'mail me at jo@example.com or 9876543210', q3: 11, q4: 'extra', evil: 1 },
    });
    expect(out).toEqual({
      survey: ID,
      action: 'answered',
      answers: { q1: 9, q2: 'mail me at [email] or [number]' },
    });
  });

  it('ignores answers on non-answer actions and caps text length', () => {
    expect(sanitizeSurveyEvent({ survey: ID, action: 'shown', answers: { q1: 5 } })).toEqual({ survey: ID, action: 'shown' });
    const long = sanitizeSurveyEvent({ survey: ID, action: 'answered', answers: { q1: 'a'.repeat(5000) } });
    expect((long?.answers as Record<string, string>).q1).toHaveLength(1000);
  });
});

describe('npsScore', () => {
  it('is promoters minus detractors as a percent', () => {
    // 2 detractors (0, 6), 1 passive (8), 3 promoters (9, 10, 10)
    const dist = Array(11).fill(0);
    dist[0] = 1; dist[6] = 1; dist[8] = 1; dist[9] = 1; dist[10] = 2;
    expect(npsScore(dist)).toBe(17); // (3 - 2) / 6
    expect(npsScore(Array(11).fill(0))).toBeNull();
  });
});

describe('surveySchema', () => {
  it('requires choices for a choice question and unique ids', () => {
    const base = { name: 'Exit', targeting: {} };
    expect(surveySchema.safeParse({ ...base, questions: [{ id: 'q1', type: 'choice', text: 'Why?', choices: ['A'] }] }).success).toBe(false);
    expect(surveySchema.safeParse({ ...base, questions: [{ id: 'q1', type: 'nps', text: 'A' }, { id: 'q1', type: 'text', text: 'B' }] }).success).toBe(false);
    const ok = surveySchema.safeParse({ ...base, questions: [{ id: 'q1', type: 'nps', text: 'How likely?' }] });
    expect(ok.success && ok.data.targeting).toMatchObject({ delaySec: 5, sampleRate: 100, device: 'any' });
  });
});
