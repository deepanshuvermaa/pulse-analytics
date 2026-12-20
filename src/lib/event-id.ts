import { createHash, randomBytes } from 'node:crypto';

const EVENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Accept a caller-supplied event id, or return null when it is unusable. */
export function normaliseEventId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return EVENT_ID_RE.test(trimmed) ? trimmed : null;
}

/** Random id for events the tracker did not stamp (server ingest). */
export function newEventId(): string {
  return randomBytes(16).toString('hex');
}

/**
 * Stable id derived from the event contents, used when a server caller retries
 * without supplying eventId. Same payload + timestamp → same id.
 */
export function derivedEventId(parts: Array<string | null | undefined>): string {
  return createHash('sha256').update(parts.map((p) => p ?? '').join('|')).digest('hex').slice(0, 32);
}
