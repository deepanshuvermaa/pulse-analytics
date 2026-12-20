import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, ReferenceLine } from 'recharts';
import { Activity } from 'lucide-react';
import { api } from '../../api';
import { useReport, useAsync } from '../../lib/useReport';
import { formatBucket, formatDuration, formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, StatCard, EmptyState, ErrorNote, BarRow } from '../ui';
import { AnnotationList, ANNOTATION_COLORS, annotationBucket, type Annotation } from '../Annotations';

const CHART_METRICS = [
  { key: 'visitors', label: 'Visitors', color: '#3d8b42' },
  { key: 'pageviews', label: 'Pageviews', color: '#85c488' },
  { key: 'sessions', label: 'Sessions', color: '#2d6e32' },
];

export default function Overview({ projectId, state, identityMode, canEdit = false }: { projectId: string; state: QueryState; identityMode?: string; canEdit?: boolean }) {
  const overview = useReport(projectId, 'overview', state.query, { refreshMs: 60_000 });
  const audience = useReport(projectId, 'audience', state.query);
  const pages = useReport(projectId, 'pages', { ...state.query, limit: '8' });
  const notes = useAsync(() => api.getAnnotations(projectId, state.query), [projectId, state.signature]);

  if (overview.error) return <ErrorNote message={overview.error} onRetry={overview.reload} />;

  const stats = overview.data?.stats?.current;
  const change = overview.data?.stats?.change ?? {};
  const series = overview.data?.series ?? [];
  const granularity = overview.data?.range?.granularity ?? 'day';
  const comparing = !!overview.data?.range?.compare;
  const changeHint = overview.data?.stats?.compared
    ? 'Change compares complete days, or the same elapsed hours when the range is today'
    : undefined;

  const annotations: Annotation[] = notes.data?.annotations ?? [];
  const buckets = series.map((p: any) => String(p.bucket));
  const notesByBucket = new Map<string, Annotation[]>();
  for (const a of annotations) {
    const b = annotationBucket(a.day, buckets, granularity);
    if (b) notesByBucket.set(b, [...(notesByBucket.get(b) ?? []), a]);
  }

  const maxSource = Math.max(1, ...(audience.data?.sources ?? []).map((s: any) => s.visitors));
  const maxPage = Math.max(1, ...(pages.data?.data ?? []).map((p: any) => p.views));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Live now" value={overview.data?.liveVisitors ?? 0} accent hint="Active in the last 5 minutes" />
        <StatCard
          label={identityMode !== 'persistent' && (overview.data?.range?.days ?? 1) > 1 ? 'Visitors (daily unique, summed)' : 'Visitors'}
          value={stats?.visitors ?? 0}
          change={comparing ? change.visitors : undefined}
          loading={overview.loading && !stats}
          hint={changeHint ?? (identityMode !== 'persistent' ? 'Cookieless ids rotate each local day' : undefined)}
        />
        <StatCard label="Pageviews" value={stats?.pageviews ?? 0} change={comparing ? change.pageviews : undefined} loading={overview.loading && !stats} />
        <StatCard label="Sessions" value={stats?.sessions ?? 0} change={comparing ? change.sessions : undefined} loading={overview.loading && !stats} />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Bounce rate"
          value={stats?.bounceRate ?? 0}
          suffix="%"
          change={comparing ? change.bounceRate : undefined}
          invertColor
          hint="One page, no interaction, under 10s"
          loading={overview.loading && !stats}
        />
        <StatCard
          label="Avg. session"
          value={formatDuration(stats?.avgSessionSec)}
          change={comparing ? change.avgSessionSec : undefined}
          loading={overview.loading && !stats}
        />
        <StatCard
          label="Pages / session"
          value={stats?.pagesPerSession ?? 0}
          change={comparing ? change.pagesPerSession : undefined}
          loading={overview.loading && !stats}
        />
        <StatCard
          label="New visitors"
          value={stats?.newVisitors ?? 0}
          change={comparing ? change.newVisitors : undefined}
          hint={identityMode === 'persistent' && stats ? `${formatNumber(stats.returningVisitors)} returning` : undefined}
          loading={overview.loading && !stats}
        />
      </div>

      <Panel title="Traffic">
        {series.length === 0 ? (
          <EmptyState
            icon={Activity}
            title="No traffic in this period"
            hint="Try a wider date range, or check the Setup tab to confirm the snippet is installed."
          />
        ) : (
          <div className="p-4">
            <ResponsiveContainer width="100%" height={280}>
              <AreaChart data={series} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <defs>
                  {CHART_METRICS.map((m) => (
                    <linearGradient key={m.key} id={`grad-${m.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={m.color} stopOpacity={0.28} />
                      <stop offset="100%" stopColor={m.color} stopOpacity={0} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#dceede" vertical={false} />
                <XAxis
                  dataKey="bucket"
                  tick={{ fontSize: 11, fill: '#4b5b47' }}
                  tickFormatter={(b) => formatBucket(b, granularity)}
                  minTickGap={24}
                />
                <YAxis tick={{ fontSize: 11, fill: '#4b5b47' }} allowDecimals={false} width={48} />
                <Tooltip
                  contentStyle={{ borderRadius: 12, border: '1px solid #dceede', fontSize: 12 }}
                  labelFormatter={(b) => {
                    const label = formatBucket(String(b), granularity);
                    const here = notesByBucket.get(String(b));
                    return here ? `${label} · ${here.map((a) => a.text).join(' · ')}` : label;
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {[...notesByBucket].map(([bucket, list]) => (
                  <ReferenceLine
                    key={bucket}
                    x={bucket}
                    stroke={ANNOTATION_COLORS[list[0].color] ?? ANNOTATION_COLORS.slate}
                    strokeDasharray="4 3"
                    label={{ value: list.length > 1 ? `${list.length} notes` : list[0].text.slice(0, 24), position: 'insideTopLeft', fontSize: 10, fill: '#4b5b47' }}
                  />
                ))}
                {CHART_METRICS.map((m) => (
                  <Area
                    key={m.key}
                    type="monotone"
                    dataKey={m.key}
                    name={m.label}
                    stroke={m.color}
                    strokeWidth={2}
                    fill={`url(#grad-${m.key})`}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        <AnnotationList
          projectId={projectId}
          notes={annotations}
          defaultDay={overview.data?.range?.to ?? new Date().toISOString().slice(0, 10)}
          canEdit={canEdit}
          onChange={notes.reload}
        />
      </Panel>

      <div className="grid lg:grid-cols-2 gap-6">
        <Panel title="Top pages">
          {(pages.data?.data ?? []).length === 0 ? (
            <EmptyState title="No pages yet" />
          ) : (
            <div>
              {pages.data.data.map((p: any) => (
                <BarRow
                  key={p.path}
                  label={p.path}
                  value={p.views}
                  max={maxPage}
                  secondary={`${p.visitors} visitors`}
                  onClick={() => state.setFilter('path', p.path)}
                />
              ))}
            </div>
          )}
        </Panel>

        <Panel title="Top sources">
          {(audience.data?.sources ?? []).length === 0 ? (
            <EmptyState title="No referral data yet" hint="Traffic with no referrer is reported as Direct." />
          ) : (
            <div>
              {audience.data.sources.slice(0, 8).map((s: any) => (
                <BarRow
                  key={s.value}
                  label={s.value}
                  value={s.visitors}
                  max={maxSource}
                  secondary={`${s.bounceRate}% bounce`}
                  onClick={() => state.setFilter('source', s.value)}
                />
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
