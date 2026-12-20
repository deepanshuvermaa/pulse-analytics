import { useState } from 'react';
import { GitBranch } from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import { formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, DataTable } from '../ui';

interface CreditRow { value: string; firstTouch: number; lastTouch: number; lastNonDirect: number; linear: number; positionBased: number }
interface AttributionReport {
  conversions: number; truncated: boolean; crossDay: boolean; note?: string;
  credits: CreditRow[]; paths: Array<{ path: string[]; conversions: number }>; avgTouches: number; avgDays: number;
}

const MODELS: Array<{ key: keyof Omit<CreditRow, 'value'>; label: string; hint: string }> = [
  { key: 'firstTouch', label: 'First touch', hint: 'All credit to the visit that first brought them' },
  { key: 'lastNonDirect', label: 'Last non-direct', hint: 'All credit to the last visit that was not direct (GA default)' },
  { key: 'lastTouch', label: 'Last touch', hint: 'All credit to the converting visit' },
  { key: 'linear', label: 'Linear', hint: 'Equal credit to every visit on the path' },
  { key: 'positionBased', label: 'Position-based', hint: '40% first, 40% last, 20% shared by the middle' },
];

/** Which channels, sources or campaigns deserve credit for conversions. */
export default function Attribution({ projectId, state, goals }: {
  projectId: string; state: QueryState; goals: Array<{ id: string; name: string }>;
}) {
  const [goalId, setGoalId] = useState('');
  const [dimension, setDimension] = useState('channel');
  const [lookback, setLookback] = useState('30');
  const report = useAsync<AttributionReport>(
    () => api.attribution(projectId, { ...state.query, goalId: goalId || undefined, dimension, lookback }),
    [projectId, state.signature, goalId, dimension, lookback],
  );
  const select = 'text-xs bg-meadow-50 border border-meadow-200 rounded-lg px-2 py-1 focus:outline-none';

  return (
    <Panel
      title="Attribution"
      action={
        <div className="flex flex-wrap gap-2">
          <select value={goalId} onChange={(e) => setGoalId(e.target.value)} aria-label="Goal" className={select}>
            <option value="">Any goal</option>
            {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          <select value={dimension} onChange={(e) => setDimension(e.target.value)} aria-label="Credit by" className={select}>
            <option value="channel">by channel</option>
            <option value="source">by source</option>
            <option value="campaign">by campaign</option>
          </select>
          <select value={lookback} onChange={(e) => setLookback(e.target.value)} aria-label="Lookback window" className={select}>
            {['7', '14', '30', '60', '90'].map((d) => <option key={d} value={d}>{d}-day lookback</option>)}
          </select>
        </div>
      }
    >
      {report.error ? <ErrorNote message={report.error} onRetry={report.reload} /> : !report.data ? <Spinner /> : !report.data.conversions ? (
        <EmptyState icon={GitBranch} title="No conversions to attribute" hint="Define a goal, then conversions in this period are credited to the visits that led to them." />
      ) : (
        <div>
          <p className="px-5 pt-4 text-xs text-forest-muted">
            {formatNumber(report.data.conversions)} conversions · {report.data.avgTouches} visits on average · {report.data.avgDays} days from first visit to conversion
            {report.data.truncated && ' · newest 20,000 conversions only'}
          </p>
          {report.data.note && (
            <p className="mx-5 mt-3 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">{report.data.note}</p>
          )}
          <div className="mt-3">
            <DataTable
              rows={report.data.credits}
              keyOf={(r) => r.value}
              empty={null}
              columns={[
                { key: 'value', header: dimension, render: (r) => <span className="text-forest">{r.value}</span> },
                ...MODELS.map((m) => ({
                  key: m.key, header: m.label, align: 'right' as const,
                  render: (r: CreditRow) => <span title={m.hint}>{formatNumber(Math.round(r[m.key] * 10) / 10)}</span>,
                })),
              ]}
            />
          </div>
          {report.data.paths.length > 0 && (
            <div className="px-5 py-4 border-t border-meadow-100">
              <h4 className="text-xs font-semibold text-forest-muted uppercase tracking-wide mb-2">Top conversion paths</h4>
              <ol className="space-y-1.5">
                {report.data.paths.slice(0, 10).map((p) => (
                  <li key={p.path.join('>')} className="flex items-center justify-between gap-3 text-xs">
                    <span className="flex flex-wrap items-center gap-1 text-forest">
                      {p.path.map((step, i) => (
                        <span key={i} className="inline-flex items-center gap-1">
                          {i > 0 && <span className="text-forest-muted" aria-hidden>→</span>}
                          <span className="bg-meadow-50 border border-meadow-200 rounded px-1.5 py-0.5">{step}</span>
                        </span>
                      ))}
                    </span>
                    <span className="font-semibold tabular-nums text-forest">{formatNumber(p.conversions)}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
