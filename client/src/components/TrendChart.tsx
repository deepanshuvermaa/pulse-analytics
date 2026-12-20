import { useState } from 'react';
import { LineChart, Line, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend } from 'recharts';
import { TrendingUp } from 'lucide-react';
import { api } from '../api';
import { useAsync } from '../lib/useReport';
import { formatBucket, formatNumber, type QueryState } from '../lib/query-state';
import { EmptyState, ErrorNote, Spinner } from './ui';

export type TrendMath = 'total' | 'visitors' | 'sessions';
export type TrendChartType = 'line' | 'bar' | 'table' | 'number';
export interface TrendQuery {
  series: Array<{ event: string; math: TrendMath }>;
  breakdown?: string | null;
  chart: TrendChartType;
}
interface TrendSeries { event: string; math: TrendMath; breakdown: string | null; values: number[]; total: number }
interface TrendResult { granularity: string; buckets: string[]; series: TrendSeries[]; identityMode: string }

/** Built-in event types, matching BUILTIN_EVENTS on the server. */
export const BUILTIN_EVENTS: Array<{ value: string; label: string }> = [
  { value: '$pageview', label: 'Pageview' },
  { value: '$click', label: 'Click' },
  { value: '$rage_click', label: 'Rage click' },
  { value: '$dead_click', label: 'Dead click' },
  { value: '$js_error', label: 'JavaScript error' },
  { value: '$form_start', label: 'Form started' },
  { value: '$form_submit', label: 'Form submitted' },
  { value: '$form_abandon', label: 'Form abandoned' },
  { value: '$quick_back', label: 'Quick back' },
  { value: '$outbound', label: 'Outbound link' },
  { value: '$download', label: 'File download' },
  { value: '$site_search', label: 'Site search' },
  { value: '$not_found', label: '404 page' },
  { value: '$identify', label: 'User identified' },
  { value: '$exposure', label: 'Experiment exposure' },
  { value: '$survey', label: 'Survey activity' },
];

export const MATH_LABELS: Record<TrendMath, string> = { total: 'Count', visitors: 'Unique visitors', sessions: 'Sessions' };

export const BREAKDOWNS: Array<{ value: string; label: string }> = [
  { value: 'path', label: 'Page' },
  { value: 'channel', label: 'Channel' },
  { value: 'source', label: 'Source' },
  { value: 'referrer', label: 'Referrer' },
  { value: 'country', label: 'Country' },
  { value: 'device', label: 'Device' },
  { value: 'browser', label: 'Browser' },
  { value: 'os', label: 'Operating system' },
  { value: 'utm_source', label: 'UTM source' },
  { value: 'utm_medium', label: 'UTM medium' },
  { value: 'utm_campaign', label: 'UTM campaign' },
  { value: 'entry_page', label: 'Entry page' },
  { value: 'exit_page', label: 'Exit page' },
];

// Fixed categorical order, validated for colour-vision deficiency on the white panel.
// At most six series reach a chart (four series, or one broken down into five plus other).
const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300'];
const OTHER_COLOR = '#8b8f87';

export const eventLabel = (event: string) => BUILTIN_EVENTS.find((e) => e.value === event)?.label ?? event;

export function describeTrend(q: TrendQuery): string {
  const first = q.series[0];
  const base = q.series.map((s) => `${eventLabel(s.event)} (${MATH_LABELS[s.math].toLowerCase()})`).join(' vs ');
  const by = q.breakdown ? BREAKDOWNS.find((b) => b.value === q.breakdown)?.label ?? q.breakdown.replace(/^prop:/, '') : null;
  return first ? `${base}${by ? ` by ${by.toLowerCase()}` : ''}` : 'Trend';
}

/** Runs one trend query against the dashboard's range and filters and draws it. */
export default function TrendChart({ projectId, state, query, height = 260 }: {
  projectId: string; state: QueryState; query: TrendQuery; height?: number;
}) {
  const [asTable, setAsTable] = useState(false);
  const signature = JSON.stringify(query);
  const report = useAsync<TrendResult>(() => api.trend(projectId, query, state.query), [projectId, state.signature, signature]);

  if (report.error) return <ErrorNote message={report.error} onRetry={report.reload} />;
  if (!report.data) return <Spinner />;
  const { buckets, granularity, identityMode } = report.data;
  const series = report.data.series.map((s, i) => ({
    ...s,
    key: `s${i}`,
    name: s.breakdown !== null ? s.breakdown || '(none)' : `${eventLabel(s.event)} · ${MATH_LABELS[s.math]}`,
    color: s.breakdown === '(other)' ? OTHER_COLOR : PALETTE[Math.min(i, PALETTE.length - 1)],
  }));
  if (!series.some((s) => s.total > 0)) {
    return <EmptyState icon={TrendingUp} title="No matching events in this period" hint="Try a wider date range or a different event." />;
  }

  const visitorNote = identityMode !== 'persistent' && query.series.some((s) => s.math === 'visitors') && (granularity === 'week' || granularity === 'month' || query.chart === 'number')
    ? 'Cookieless mode gives each visitor a new id every day, so unique visitors over more than a day are overcounted.'
    : null;
  const rows = buckets.map((bucket, i) => Object.fromEntries([['bucket', bucket], ...series.map((s) => [s.key, s.values[i]])]));
  const showTable = query.chart === 'table' || asTable;

  return (
    <div>
      {query.chart === 'number' ? (
        <div className="p-5 flex flex-wrap gap-8">
          {series.map((s) => (
            <div key={s.key}>
              <div className="text-xs text-forest-muted flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} aria-hidden /> {s.name}
              </div>
              <div className="text-3xl font-bold text-forest mt-1 tabular-nums">{formatNumber(s.total)}</div>
            </div>
          ))}
        </div>
      ) : showTable ? (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-forest-muted text-left">
                <th className="px-4 py-2 font-medium">Series</th>
                <th className="px-4 py-2 font-medium text-right">Total</th>
                {buckets.map((b) => <th key={b} className="px-3 py-2 font-medium text-right whitespace-nowrap">{formatBucket(b, granularity)}</th>)}
              </tr>
            </thead>
            <tbody>
              {series.map((s) => (
                <tr key={s.key} className="border-t border-meadow-100">
                  <td className="px-4 py-2 text-forest whitespace-nowrap">
                    <span className="inline-block w-2.5 h-2.5 rounded-sm mr-1.5 align-middle" style={{ background: s.color }} aria-hidden />{s.name}
                  </td>
                  <td className="px-4 py-2 text-right font-semibold text-forest tabular-nums">{formatNumber(s.total)}</td>
                  {s.values.map((v, i) => <td key={i} className="px-3 py-2 text-right tabular-nums text-forest-muted">{formatNumber(v)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-4">
          <ResponsiveContainer width="100%" height={height}>
            {query.chart === 'bar' ? (
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#dceede" vertical={false} />
                <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: '#4b5b47' }} tickFormatter={(b) => formatBucket(b, granularity)} minTickGap={24} />
                <YAxis tick={{ fontSize: 11, fill: '#4b5b47' }} allowDecimals={false} width={48} />
                <Tooltip contentStyle={{ borderRadius: 12, border: '1px solid #dceede', fontSize: 12 }} labelFormatter={(b) => formatBucket(String(b), granularity)} cursor={{ fill: '#f0f7f1' }} />
                {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
                {series.map((s) => (
                  <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color} stackId={query.breakdown ? 'stack' : undefined}
                    stroke="#fff" strokeWidth={query.breakdown ? 1 : 0} radius={query.breakdown ? 0 : [4, 4, 0, 0]} />
                ))}
              </BarChart>
            ) : (
              <LineChart data={rows} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#dceede" vertical={false} />
                <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: '#4b5b47' }} tickFormatter={(b) => formatBucket(b, granularity)} minTickGap={24} />
                <YAxis tick={{ fontSize: 11, fill: '#4b5b47' }} allowDecimals={false} width={48} />
                <Tooltip contentStyle={{ borderRadius: 12, border: '1px solid #dceede', fontSize: 12 }} labelFormatter={(b) => formatBucket(String(b), granularity)} />
                {series.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
                {series.map((s) => (
                  <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                ))}
              </LineChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
      <div className="px-5 pb-3 flex flex-wrap items-center justify-between gap-2">
        {visitorNote ? <p className="text-[11px] text-amber-800">{visitorNote}</p> : <span />}
        {(query.chart === 'line' || query.chart === 'bar') && (
          <button type="button" onClick={() => setAsTable((v) => !v)} className="text-[11px] font-medium text-meadow-600 hover:text-forest">
            {asTable ? 'Show chart' : 'Show as table'}
          </button>
        )}
      </div>
    </div>
  );
}
