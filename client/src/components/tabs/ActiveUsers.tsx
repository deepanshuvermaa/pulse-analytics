import { LineChart, Line, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, ReferenceLine } from 'recharts';
import { Users } from 'lucide-react';
import { useReport } from '../../lib/useReport';
import { formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, StatCard, EmptyState, ErrorNote, Spinner, BarRow } from '../ui';

interface ActiveUsersReport {
  reliable: boolean;
  reason?: string;
  series: Array<{ day: string; dau: number; wau: number | null; mau: number | null }>;
  stickiness: Array<{ days: number; visitors: number; capped: boolean }>;
  lifecycle: Array<{ week: string; new: number; returning: number; resurrecting: number; dormant: number }>;
  dauMau: number | null;
}

const axis = { fontSize: 11, fill: '#4b5b47' };
const tooltip = { borderRadius: 12, border: '1px solid #dceede', fontSize: 12 };

/** DAU/WAU/MAU, how many days people come back on, and who is new, back, or gone each week. */
export default function ActiveUsers({ projectId, state }: { projectId: string; state: QueryState }) {
  const report = useReport<ActiveUsersReport>(projectId, 'active-users', state.query);

  if (report.error) return <ErrorNote message={report.error} onRetry={report.reload} />;
  if (!report.data) return <Spinner />;
  const d = report.data;
  const last = d.series[d.series.length - 1];
  const avgDau = d.series.length ? Math.round(d.series.reduce((s, p) => s + p.dau, 0) / d.series.length) : 0;
  const lifecycle = d.lifecycle.map((w) => ({ ...w, dormant: -w.dormant }));
  const maxSticky = Math.max(1, ...d.stickiness.map((s) => s.visitors));
  const stickyTotal = d.stickiness.reduce((s, r) => s + r.visitors, 0);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Avg daily users" value={avgDau} />
        <StatCard label="Weekly users" value={d.reliable ? last?.wau ?? 0 : '—'} hint="Distinct visitors in the 7 days to the end of the range" />
        <StatCard label="Monthly users" value={d.reliable ? last?.mau ?? 0 : '—'} hint="Distinct visitors in the 30 days to the end of the range" />
        <StatCard label="DAU / MAU" value={d.dauMau ?? '—'} suffix={d.dauMau === null ? undefined : '%'} hint="Stickiness: above 20% is good for most products" />
      </div>

      {!d.reliable && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl px-5 py-4 text-sm text-amber-800">{d.reason}</div>
      )}

      <Panel title="Active users">
        {d.series.every((p) => !p.dau) ? (
          <EmptyState icon={Users} title="No visitors in this period" />
        ) : (
          <div className="p-4">
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={d.series} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#dceede" vertical={false} />
                <XAxis dataKey="day" tick={axis} tickFormatter={(v) => String(v).slice(5)} minTickGap={24} />
                <YAxis tick={axis} allowDecimals={false} width={48} />
                <Tooltip contentStyle={tooltip} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="dau" name="Daily" stroke="#3d8b42" strokeWidth={2} dot={false} />
                {d.reliable && <Line type="monotone" dataKey="wau" name="Weekly (7d)" stroke="#2d6e32" strokeWidth={2} dot={false} />}
                {d.reliable && <Line type="monotone" dataKey="mau" name="Monthly (30d)" stroke="#85c488" strokeWidth={2} dot={false} />}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      {d.reliable && (
        <div className="grid lg:grid-cols-2 gap-6">
          <Panel title="Stickiness: days active in the period">
            {!d.stickiness.length ? <EmptyState icon={Users} title="No visitors in this period" /> : d.stickiness.map((s) => (
              <BarRow
                key={s.days}
                label={`${s.days}${s.capped ? '+' : ''} day${s.days === 1 && !s.capped ? '' : 's'}`}
                value={s.visitors}
                max={maxSticky}
                secondary={`${stickyTotal ? Math.round((s.visitors / stickyTotal) * 100) : 0}%`}
              />
            ))}
          </Panel>

          <Panel title="Lifecycle by week">
            {!lifecycle.length ? <EmptyState icon={Users} title="No weekly activity yet" /> : (
              <div className="p-4">
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={lifecycle} stackOffset="sign" margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#dceede" vertical={false} />
                    <XAxis dataKey="week" tick={axis} tickFormatter={(v) => String(v).slice(5)} />
                    <YAxis tick={axis} allowDecimals={false} width={48} />
                    <Tooltip contentStyle={tooltip} formatter={(v: number) => formatNumber(Math.abs(v))} labelFormatter={(v) => `Week of ${v}`} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <ReferenceLine y={0} stroke="#94a3b8" />
                    <Bar dataKey="new" name="New" stackId="a" fill="#3d8b42" />
                    <Bar dataKey="returning" name="Returning" stackId="a" fill="#2563eb" />
                    <Bar dataKey="resurrecting" name="Resurrecting" stackId="a" fill="#d97706" />
                    <Bar dataKey="dormant" name="Dormant" stackId="a" fill="#dc2626" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
