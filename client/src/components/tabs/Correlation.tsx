import { useState } from 'react';
import { Sigma, TrendingUp, TrendingDown } from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import { formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner } from '../ui';

interface Signal { kind: string; label: string; sessions: number; conversions: number; rateWith: number; rateWithout: number; oddsRatio: number; q: number }
interface CorrelationReport { sessions: number; conversions: number; conversionRate: number; tested: number; positive: Signal[]; negative: Signal[] }

const KIND_LABELS: Record<string, string> = {
  page: 'Viewed', event: 'Did', property: 'Event property', channel: 'Channel', device: 'Device',
  country: 'Country', browser: 'Browser', entry: 'Landed on',
};

/** What goes with converting, and what goes with not, counting only what happened before the conversion. */
export default function Correlation({ projectId, state, goals }: {
  projectId: string; state: QueryState; goals: Array<{ id: string; name: string }>;
}) {
  const [goalId, setGoalId] = useState(goals[0]?.id ?? '');
  const active = goals.some((g) => g.id === goalId) ? goalId : goals[0]?.id ?? '';
  const report = useAsync<CorrelationReport>(
    () => api.correlation(projectId, active, state.query),
    [projectId, active, state.signature],
    { enabled: !!active },
  );

  return (
    <Panel
      title="What goes with converting"
      action={
        <select value={active} onChange={(e) => setGoalId(e.target.value)} aria-label="Goal"
          className="text-xs bg-meadow-50 border border-meadow-200 rounded-lg px-2 py-1 focus:outline-none">
          {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      }
    >
      {report.error ? <ErrorNote message={report.error} onRetry={report.reload} /> : !report.data ? <Spinner label="Testing signals…" /> : (
        <div>
          <p className="px-5 pt-4 text-xs text-forest-muted">
            {formatNumber(report.data.sessions)} sessions, {report.data.conversionRate}% converted. {formatNumber(report.data.tested)} signals with at
            least 10 sessions each were tested; only those still significant after correcting for that many tests are shown.
            Correlation, not causation: use it to pick what to test next.
          </p>
          {!report.data.positive.length && !report.data.negative.length ? (
            <EmptyState icon={Sigma} title="No significant signals" hint="Needs more sessions or conversions in this period, or nothing stands out yet." />
          ) : (
            <div className="grid lg:grid-cols-2 gap-6 p-5">
              <SignalList title="More likely to convert" icon={TrendingUp} tone="text-meadow-700" items={report.data.positive} />
              <SignalList title="Less likely to convert" icon={TrendingDown} tone="text-red-700" items={report.data.negative} />
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function SignalList({ title, icon: Icon, tone, items }: { title: string; icon: any; tone: string; items: Signal[] }) {
  return (
    <div>
      <h4 className={`text-xs font-semibold uppercase tracking-wide mb-2 inline-flex items-center gap-1.5 ${tone}`}>
        <Icon className="w-3.5 h-3.5" aria-hidden /> {title}
      </h4>
      {!items.length ? <p className="text-xs text-forest-muted">None significant.</p> : (
        <ul className="space-y-2">
          {items.map((s) => (
            <li key={`${s.kind}:${s.label}`} className="text-xs border border-meadow-100 rounded-lg px-3 py-2">
              <div className="flex justify-between gap-2">
                <span className="text-forest min-w-0 break-words">
                  <span className="text-forest-muted">{KIND_LABELS[s.kind] ?? s.kind}: </span>{s.label}
                </span>
                <span className={`font-semibold tabular-nums whitespace-nowrap ${tone}`}>{s.oddsRatio}× odds</span>
              </div>
              <p className="text-forest-muted mt-0.5">
                {s.rateWith}% convert with it vs {s.rateWithout}% without · {formatNumber(s.sessions)} sessions
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
