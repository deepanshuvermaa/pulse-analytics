/**
 * Session replay storage. r.js records the page with rrweb (inputs masked,
 * `data-pulse-block` elements never captured) and posts batches of rrweb events
 * to /api/collect/replay. Each batch is gzipped into one `replay_chunks` row under
 * the server-side session id, so a replay sits next to that session's events.
 */

import { gzipSync, gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';

/** Raw request body limit; r.js flushes well below it. */
export const MAX_CHUNK_BYTES = 2 * 1024 * 1024;
/** Compressed bytes kept per session before the recorder is told to stop. */
export const MAX_SESSION_BYTES = 8 * 1024 * 1024;
/** Replays are heavy; they are kept at most this long whatever the project retention. */
export const REPLAY_RETENTION_DAYS = 30;

/** rrweb event types: 2 is a full DOM snapshot, 4 the page meta (URL, viewport). */
const FULL_SNAPSHOT = 2;

export const replayChunkSchema = z.object({
  p: z.string().min(1).max(24),
  d: z.string().max(64).nullish(),
  uid: z.string().max(120).nullish(),
  seq: z.number().int().min(0).max(1_000_000),
  e: z.array(z.object({ type: z.number().int().min(0).max(10), timestamp: z.number().finite() }).passthrough()).min(1).max(10_000),
});

export type ReplayEvent = z.infer<typeof replayChunkSchema>['e'][number];

/** A replay can only start from a full snapshot; events before one cannot be drawn. */
export function hasFullSnapshot(events: ReplayEvent[]): boolean {
  return events.some((e) => e.type === FULL_SNAPSHOT);
}

export async function storeReplayChunk(projectId: string, sessionId: string, seq: number, events: ReplayEvent[]): Promise<number> {
  const data = gzipSync(Buffer.from(JSON.stringify(events)));
  const times = events.map((e) => e.timestamp);
  await db.execute(sql`
    INSERT INTO replay_chunks (project_id, session_id, seq, started_at, ended_at, event_count, bytes, data)
    VALUES (${projectId}, ${sessionId}, ${seq},
            to_timestamp(${Math.min(...times) / 1000}), to_timestamp(${Math.max(...times) / 1000}),
            ${events.length}, ${data.length}, ${data})
  `);
  return data.length;
}

/** Every stored event of one session's replay, in time order. */
export async function loadReplay(projectId: string, sessionId: string): Promise<ReplayEvent[]> {
  const chunks = (await db.execute(sql`
    SELECT data FROM replay_chunks
    WHERE project_id = ${projectId} AND session_id = ${sessionId}
    ORDER BY started_at, seq, id
  `)) as unknown as Array<{ data: Buffer | Uint8Array }>;
  const events: ReplayEvent[] = [];
  for (const chunk of chunks) {
    try {
      events.push(...(JSON.parse(gunzipSync(Buffer.from(chunk.data)).toString('utf8')) as ReplayEvent[]));
    } catch {
      // One corrupt chunk should not take the rest of the replay with it.
    }
  }
  return events.sort((a, b) => a.timestamp - b.timestamp);
}
