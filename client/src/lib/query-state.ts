import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Query } from '../api';

/**
 * Range and filter state lives in the URL, not component state.
 *
 * That makes every view shareable and bookmarkable, survives a refresh, and
 * means the browser back button steps through filter changes the way users
 * expect it to.
 */

export const PRESETS: Array<{ value: string; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last_7d', label: 'Last 7 days' },
  { value: 'last_30d', label: 'Last 30 days' },
  { value: 'last_90d', label: 'Last 90 days' },
  { value: 'month_to_date', label: 'Month to date' },
  { value: 'last_month', label: 'Last month' },
  { value: 'year_to_date', label: 'Year to date' },
  { value: 'last_12mo', label: 'Last 12 months' },
  { value: 'all_time', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
];

export const GRANULARITIES = [
  { value: '', label: 'Auto' },
  { value: 'hour', label: 'Hourly' },
  { value: 'day', label: 'Daily' },
  { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' },
];

export const COMPARE_MODES = [
  { value: '', label: 'No comparison' },
  { value: 'previous', label: 'Previous period' },
  { value: 'year_over_year', label: 'Same period last year' },
];

/** Segment filters the UI can apply. Keys match the server's parser exactly. */
export const FILTER_KEYS = [
  'path', 'entryPath', 'exitPath', 'source', 'channel', 'referrerHost',
  'country', 'device', 'browser', 'os', 'utmSource', 'utmMedium', 'utmCampaign',
  'visitorType', 'conversion', 'prop',
] as const;

export type FilterKey = (typeof FILTER_KEYS)[number];

export const FILTER_LABELS: Record<FilterKey, string> = {
  path: 'Sessions that viewed',
  entryPath: 'Entry page',
  exitPath: 'Exit page',
  source: 'Source',
  channel: 'Channel',
  referrerHost: 'Referrer',
  country: 'Country',
  device: 'Device',
  browser: 'Browser',
  os: 'OS',
  utmSource: 'UTM source',
  utmMedium: 'UTM medium',
  utmCampaign: 'UTM campaign',
  visitorType: 'Visitor',
  conversion: 'Conversion',
  prop: 'Event property',
};

/**
 * Filter values carry their operator as a prefix, matching the server parser:
 * `!x` is not, `~x` contains, `!~x` does not contain, `a|b` any of.
 */
export const FILTER_OPERATORS = [
  { value: '', label: 'is' },
  { value: '!', label: 'is not' },
  { value: '~', label: 'contains' },
  { value: '!~', label: 'does not contain' },
] as const;

export function describeFilterValue(key: FilterKey, raw: string): string {
  let v = raw;
  let prefix = '';
  if (key === 'prop') {
    const at = v.indexOf(':');
    if (at > 0) { prefix = `${v.slice(0, at)} `; v = v.slice(at + 1); }
  }
  const op = v.startsWith('!~') ? 'does not contain' : v.startsWith('!') ? 'is not' : v.startsWith('~') ? 'contains' : '';
  v = v.replace(/^!?~?/, '');
  const values = v.split('|').filter(Boolean);
  const list = values.length > 1 ? `any of ${values.join(', ')}` : values[0] ?? '';
  return `${prefix}${op ? `${op} ` : ''}${list}`;
}

const RANGE_KEYS = ['preset', 'from', 'to', 'granularity', 'compare'] as const;
type RangeKey = (typeof RANGE_KEYS)[number];

export interface QueryState {
  /** Everything the API needs: range + active filters. */
  query: Query;
  preset: string;
  from: string;
  to: string;
  granularity: string;
  compare: string;
  filters: Array<{ key: FilterKey; value: string }>;
  setRange: (patch: Partial<Record<RangeKey, string>>) => void;
  setFilter: (key: FilterKey, value: string | null) => void;
  clearFilters: () => void;
  /** Replace every filter at once, as one history entry (applying a saved segment). */
  applyFilters: (filters: Record<string, string>) => void;
  /** Stable string for effect dependencies. */
  signature: string;
}

export function useQueryState(): QueryState {
  const [params, setParams] = useSearchParams();

  const preset = params.get('preset') || 'last_7d';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const granularity = params.get('granularity') || '';
  const compare = params.get('compare') || '';

  const filters = useMemo(
    () => FILTER_KEYS
      .map((key) => ({ key, value: params.get(key) || '' }))
      .filter((f) => f.value !== ''),
    [params],
  );

  const query = useMemo<Query>(() => {
    const q: Query = { preset };
    if (preset === 'custom') {
      if (from) q.from = from;
      if (to) q.to = to;
    }
    if (granularity) q.granularity = granularity;
    if (compare) q.compare = compare;
    for (const f of filters) q[f.key] = f.value;
    return q;
  }, [preset, from, to, granularity, compare, filters]);

  const setRange = useCallback(
    (patch: Partial<Record<RangeKey, string>>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          // A named preset makes explicit dates meaningless — drop them.
          if (patch.preset && patch.preset !== 'custom') {
            next.delete('from');
            next.delete('to');
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const setFilter = useCallback(
    (key: FilterKey, value: string | null) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: false }, // filter changes are navigable history
      );
    },
    [setParams],
  );

  const clearFilters = useCallback(() => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const key of FILTER_KEYS) next.delete(key);
        return next;
      },
      { replace: false },
    );
  }, [setParams]);

  const applyFilters = useCallback((values: Record<string, string>) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const key of FILTER_KEYS) {
          const v = values[key];
          if (v) next.set(key, v);
          else next.delete(key);
        }
        return next;
      },
      { replace: false },
    );
  }, [setParams]);

  return {
    query,
    preset, from, to, granularity, compare,
    filters,
    setRange, setFilter, clearFilters, applyFilters,
    signature: JSON.stringify(query),
  };
}

// ── Formatting helpers shared across the dashboard ──────────

export function formatNumber(value: number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function formatDuration(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(Number(seconds ?? 0)));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function formatMs(ms: number | null | undefined): string {
  const n = Number(ms ?? 0);
  if (!Number.isFinite(n) || n === 0) return '—';
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`;
}

/** Chart axis label appropriate to the bucket granularity. */
export function formatBucket(bucket: string, granularity: string): string {
  if (!bucket) return '';
  if (granularity === 'hour') {
    // Bucket keys are already the project's local hour. Parsing them as UTC
    // shifted every label by the viewer's offset.
    return bucket.slice(11, 16) || bucket;
  }
  if (granularity === 'month') return bucket.slice(0, 7);
  return bucket.slice(5); // MM-DD
}

let regionNames: Intl.DisplayNames | null = null;

export function countryName(code: string): string {
  if (!code || code.length !== 2) return code || 'Unknown';
  try {
    if (!regionNames) regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
    return regionNames.of(code.toUpperCase()) || code;
  } catch {
    return code;
  }
}
