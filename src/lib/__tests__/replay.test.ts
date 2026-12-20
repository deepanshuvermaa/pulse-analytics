import { describe, it, expect, vi } from 'vitest';

vi.mock('../redis.js', () => ({ redis: {}, cacheRedis: {}, acquireLock: vi.fn(), releaseLock: vi.fn() }));

const { replayChunkSchema, hasFullSnapshot } = await import('../replay.js');

describe('replay chunks', () => {
  it('needs a full snapshot before a replay can start', () => {
    expect(hasFullSnapshot([{ type: 3, timestamp: 1 }])).toBe(false);
    expect(hasFullSnapshot([{ type: 4, timestamp: 1 }, { type: 2, timestamp: 2 }])).toBe(true);
  });

  it('rejects malformed batches', () => {
    const base = { p: 'proj1', seq: 0, e: [{ type: 2, timestamp: 1, data: {} }] };
    expect(replayChunkSchema.safeParse(base).success).toBe(true);
    expect(replayChunkSchema.safeParse({ ...base, e: [] }).success).toBe(false);
    expect(replayChunkSchema.safeParse({ ...base, seq: -1 }).success).toBe(false);
    expect(replayChunkSchema.safeParse({ ...base, e: [{ type: 'x', timestamp: 1 }] }).success).toBe(false);
    expect(replayChunkSchema.safeParse({ ...base, e: [{ type: 2, timestamp: Infinity }] }).success).toBe(false);
  });
});
