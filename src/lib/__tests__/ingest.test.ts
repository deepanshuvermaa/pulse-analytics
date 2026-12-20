import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueuedEvent } from '../queue.js';

const inserted: unknown[] = [];

vi.mock('../../db/index.js', () => ({
  db: {
    insert: () => ({
      values: (rows: unknown[]) => ({
        onConflictDoNothing: async () => {
          for (const row of rows as Array<{ eventId: string | null; timestamp: Date }>) {
            const dup = inserted.find((r) => {
              const prev = r as { eventId: string | null; timestamp: Date };
              return prev.eventId && prev.eventId === row.eventId
                && prev.timestamp.getTime() === row.timestamp.getTime();
            });
            if (!dup) inserted.push(row);
          }
        },
      }),
    }),
    execute: async () => [],
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  },
}));

vi.mock('../redis.js', () => ({
  redis: { sadd: async () => 1, expire: async () => 1 },
}));

function sample(overrides: Partial<QueuedEvent> = {}): QueuedEvent {
  return {
    projectId: 'proj1',
    eventId: 'aabbccddeeff00112233445566778899',
    type: 'pageview',
    name: null,
    path: '/',
    referrerHost: null,
    source: 'Direct',
    channel: 'Direct',
    visitorId: 'v1',
    sessionId: 's1',
    userId: null,
    country: null,
    region: null,
    city: null,
    device: 'desktop',
    browser: 'Chrome',
    os: 'Windows',
    userAgent: 'Mozilla/5.0',
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmTerm: null,
    utmContent: null,
    payload: null,
    timestamp: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

describe('ingest idempotency', () => {
  beforeEach(() => {
    inserted.length = 0;
  });

  it('stores one row when the same event id is flushed twice', async () => {
    const { flush } = await import('../../workers/ingest.js');
    const event = sample();
    await flush([event]);
    await flush([event]);
    expect(inserted).toHaveLength(1);
  });

  it('does not collapse legacy events that have no event id', async () => {
    const { flush } = await import('../../workers/ingest.js');
    await flush([sample({ eventId: null })]);
    await flush([sample({ eventId: null })]);
    expect(inserted).toHaveLength(2);
  });
});
