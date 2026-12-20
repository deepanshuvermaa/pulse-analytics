import { useState } from 'react';
import { FlaskConical, Plus, Square, Play, Trash2, AlertTriangle } from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import { formatNumber } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, DataTable, Pill } from '../ui';

interface Experiment { id: string; name: string; key: string; variants: string[]; goalId: string | null; status: string; startedAt: string; stoppedAt: string | null }
interface VariantResult {
  variant: string; sessions: number; conversions: number; conversionRate: number; isControl: boolean;
  uplift: number | null; diffLow: number | null; diffHigh: number | null; pValue: number | null;
  verdict: 'control' | 'winning' | 'losing' | 'inconclusive' | 'needs_data';
}
interface ExperimentReport {
  period: { from: string; to: string }; totalSessions: number; sampleRatioMismatch: boolean; srmP: number;
  excludedMixedSessions: number; unknownVariantSessions: number; variants: VariantResult[];
}

const VERDICTS: Record<VariantResult['verdict'], { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' }> = {
  control: { label: 'control', tone: 'neutral' },
  winning: { label: 'winning', tone: 'good' },
  losing: { label: 'losing', tone: 'bad' },
  inconclusive: { label: 'no clear difference', tone: 'neutral' },
  needs_data: { label: 'needs more data', tone: 'warn' },
};

/** A/B tests: define, read significance, stop. Assignment happens on the site via pulse('variant'). */
export default function Experiments({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const list = useAsync(() => api.getExperiments(projectId), [projectId]);
  const goals = useAsync(() => api.getGoals(projectId), [projectId]);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  if (list.error) return <ErrorNote message={list.error} onRetry={list.reload} />;
  if (!list.data) return <Spinner />;
  const experiments: Experiment[] = list.data.experiments ?? [];
  const goalList: Array<{ id: string; name: string }> = goals.data?.goals ?? [];
  const active = experiments.find((e) => e.id === selected) ?? experiments[0] ?? null;

  return (
    <div className="space-y-6">
      <Panel
        title="Experiments"
        action={canEdit && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1">
            <Plus className="w-3 h-3" /> New experiment
          </button>
        )}
      >
        {adding && <NewExperiment projectId={projectId} goals={goalList} onDone={(id) => { setAdding(false); list.reload(); if (id) setSelected(id); }} />}
        {!experiments.length && !adding ? (
          <EmptyState icon={FlaskConical} title="No experiments yet"
            hint="Test two versions of a page against a goal. Pulse assigns each visitor a variant, tracks who saw what, and tells you when the difference is real." />
        ) : (
          <ul className="divide-y divide-meadow-100">
            {experiments.map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => setSelected(e.id)}
                  className={`w-full text-left px-5 py-3 flex items-center justify-between gap-3 hover:bg-meadow-50/60 ${active?.id === e.id ? 'bg-meadow-50' : ''}`}>
                  <span>
                    <span className="font-medium text-forest text-sm">{e.name}</span>
                    <code className="ml-2 text-xs text-forest-muted">{e.key}</code>
                  </span>
                  <span className="flex items-center gap-2 text-xs text-forest-muted">
                    {e.variants.join(' vs ')}
                    <Pill tone={e.status === 'running' ? 'good' : 'neutral'}>{e.status}</Pill>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {active && <ExperimentDetail key={active.id} projectId={projectId} experiment={active} goals={goalList} canEdit={canEdit} onChange={list.reload} />}
    </div>
  );
}

function NewExperiment({ projectId, goals, onDone }: { projectId: string; goals: Array<{ id: string; name: string }>; onDone: (id?: string) => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [variants, setVariants] = useState('control, test');
  const [goalId, setGoalId] = useState(goals[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const field = 'px-3 py-2 rounded-lg border border-meadow-200 bg-meadow-50 text-sm focus:outline-none focus:border-meadow-500';

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api.createExperiment(projectId, {
        name: name.trim(),
        key: key.trim() || name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        variants: variants.split(',').map((v) => v.trim()).filter(Boolean),
        goalId: goalId || null,
      });
      onDone(r.experiment?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the experiment');
    }
  }

  return (
    <form onSubmit={create} className="p-5 border-b border-meadow-100 space-y-3">
      <div className="flex flex-wrap gap-2">
        <input required maxLength={120} placeholder="Name, e.g. Bolder pricing headline" value={name} onChange={(e) => setName(e.target.value)} className={`${field} flex-1 min-w-[200px]`} aria-label="Experiment name" />
        <input maxLength={64} placeholder="key (optional)" value={key} onChange={(e) => setKey(e.target.value)} className={`${field} w-40`} aria-label="Experiment key" />
        <input required placeholder="control, test" value={variants} onChange={(e) => setVariants(e.target.value)} className={`${field} w-48`} aria-label="Variants, comma separated" />
        <select value={goalId} onChange={(e) => setGoalId(e.target.value)} className={field} aria-label="Goal">
          <option value="">Any conversion</option>
          {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </div>
      <p className="text-[11px] text-forest-muted">Two to four variants; the first is the control. Measure against a goal so only conversions after the visitor saw the variant count.</p>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button className="bg-forest text-white text-sm font-medium px-4 py-1.5 rounded-full">Create</button>
        <button type="button" onClick={() => onDone()} className="text-sm text-forest-muted px-3">Cancel</button>
      </div>
    </form>
  );
}

function ExperimentDetail({ projectId, experiment: e, goals, canEdit, onChange }: {
  projectId: string; experiment: Experiment; goals: Array<{ id: string; name: string }>; canEdit: boolean; onChange: () => void;
}) {
  const report = useAsync<ExperimentReport>(() => api.experimentReport(projectId, e.id), [projectId, e.id, e.status, e.goalId]);
  const [error, setError] = useState<string | null>(null);
  const goalName = goals.find((g) => g.id === e.goalId)?.name ?? 'any conversion';
  const snippet = `const variant = pulse('variant', '${e.key}', [${e.variants.map((v) => `'${v}'`).join(', ')}]);\nif (variant === '${e.variants[1]}') {\n  // show the new version\n}`;

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try { await fn(); onChange(); report.reload(); } catch (err) { setError(err instanceof Error ? err.message : 'Failed'); }
  }

  return (
    <Panel
      title={<h3 className="font-semibold text-forest text-sm">{e.name} <span className="font-normal text-forest-muted">· measuring {goalName}</span></h3>}
      action={canEdit && (
        <div className="flex items-center gap-3">
          {e.status === 'running'
            ? <button type="button" onClick={() => act(() => api.updateExperiment(projectId, e.id, { status: 'stopped' }))} className="text-xs text-forest-muted hover:text-forest inline-flex items-center gap-1"><Square className="w-3 h-3" /> Stop</button>
            : <button type="button" onClick={() => act(() => api.updateExperiment(projectId, e.id, { status: 'running' }))} className="text-xs text-forest-muted hover:text-forest inline-flex items-center gap-1"><Play className="w-3 h-3" /> Resume</button>}
          <button type="button" aria-label="Delete experiment"
            onClick={() => { if (confirm('Delete this experiment? Its exposure data stays in your events.')) void act(() => api.deleteExperiment(projectId, e.id)); }}
            className="text-forest-muted hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button>
        </div>
      )}
    >
      {error && <p className="px-5 pt-3 text-xs text-red-600">{error}</p>}
      {report.error ? <ErrorNote message={report.error} onRetry={report.reload} /> : !report.data ? <Spinner /> : (
        <div>
          <p className="px-5 pt-4 text-xs text-forest-muted">
            {report.data.period.from} to {report.data.period.to} · {formatNumber(report.data.totalSessions)} sessions exposed
            {report.data.excludedMixedSessions > 0 && ` · ${formatNumber(report.data.excludedMixedSessions)} excluded for seeing more than one variant`}
          </p>
          {report.data.sampleRatioMismatch && (
            <p className="mx-5 mt-3 text-xs bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2 flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
              Sample ratio mismatch: the split between variants is far from even (p = {report.data.srmP}). Assignment or tracking is broken
              for one variant (a redirect, a crash, a cached page), so these results cannot be trusted until that is fixed.
            </p>
          )}
          <div className="mt-3">
            <DataTable
              rows={report.data.variants}
              keyOf={(r) => r.variant}
              empty={<EmptyState icon={FlaskConical} title="No exposures yet" />}
              columns={[
                { key: 'variant', header: 'Variant', render: (r) => <span className="font-medium text-forest">{r.variant}</span> },
                { key: 'sessions', header: 'Sessions', align: 'right', render: (r) => formatNumber(r.sessions) },
                { key: 'conv', header: 'Conversions', align: 'right', render: (r) => formatNumber(r.conversions) },
                { key: 'rate', header: 'Rate', align: 'right', render: (r) => `${r.conversionRate}%` },
                { key: 'uplift', header: 'Uplift', align: 'right', render: (r) => (r.uplift === null ? '—' : `${r.uplift > 0 ? '+' : ''}${r.uplift}%`) },
                { key: 'ci', header: '95% interval', align: 'right', render: (r) => (r.diffLow === null ? '—' : `${r.diffLow} to ${r.diffHigh} pts`) },
                { key: 'p', header: 'p', align: 'right', render: (r) => (r.pValue === null ? '—' : r.pValue) },
                { key: 'verdict', header: '', align: 'right', render: (r) => <Pill tone={VERDICTS[r.verdict].tone}>{VERDICTS[r.verdict].label}</Pill> },
              ]}
            />
          </div>
          <p className="px-5 py-3 text-[11px] text-forest-muted border-t border-meadow-100">
            Verdicts need at least 100 sessions and 10 conversions per variant, and p-values are corrected when there are several variants.
            Decide on a sample size up front: stopping the moment a result turns significant overstates it.
          </p>
          <details className="px-5 pb-4">
            <summary className="text-xs font-medium text-meadow-600 cursor-pointer">Add it to your site</summary>
            <pre className="mt-2 text-xs bg-meadow-50 border border-meadow-200 rounded-lg p-3 overflow-x-auto">{snippet}</pre>
            <p className="text-[11px] text-forest-muted mt-1">
              The same visitor always gets the same variant: by their identify() id, else their device in persistent mode, else per tab in cookieless mode.
            </p>
          </details>
        </div>
      )}
    </Panel>
  );
}
