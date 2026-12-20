import { useState } from 'react';
import { Plus, X, LayoutDashboard } from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import type { QueryState } from '../../lib/query-state';
import { Panel } from '../ui';
import TrendChart, { BUILTIN_EVENTS, BREAKDOWNS, MATH_LABELS, describeTrend, type TrendQuery, type TrendMath, type TrendChartType } from '../TrendChart';

const select = 'text-sm bg-meadow-50 border border-meadow-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-meadow-500';

export const newTileId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12);

/** Trends builder: chart any event over time, compare up to four, break one down, save it to a dashboard. */
export default function Explore({ projectId, state, canEdit }: { projectId: string; state: QueryState; canEdit: boolean }) {
  const [query, setQuery] = useState<TrendQuery>({ series: [{ event: '$pageview', math: 'total' }], breakdown: null, chart: 'line' });
  const events = useAsync(() => api.report(projectId, 'events', state.query), [projectId, state.signature]);
  const customNames: string[] = (events.data?.data ?? []).map((e: { name: string }) => e.name);
  const first = query.series[0];
  const firstIsCustom = !first.event.startsWith('$');
  const props = useAsync(() => api.eventProperties(projectId, first.event, state.query), [projectId, first.event, state.signature], { enabled: firstIsCustom });
  const propKeys: string[] = firstIsCustom ? (props.data?.data ?? []).map((p: { key: string }) => p.key) : [];

  const setSeries = (i: number, patch: Partial<TrendQuery['series'][number]>) =>
    setQuery((q) => ({ ...q, series: q.series.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  // A breakdown applies to one series; choosing one keeps only the first.
  const setBreakdown = (value: string) =>
    setQuery((q) => ({ ...q, breakdown: value || null, series: value ? q.series.slice(0, 1) : q.series }));

  const eventOptions = (current: string) => (
    <>
      <optgroup label="Built in">
        {BUILTIN_EVENTS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
      </optgroup>
      <optgroup label="Custom events">
        {[...new Set([...customNames, ...(current.startsWith('$') ? [] : [current])])].map((n) => <option key={n} value={n}>{n}</option>)}
      </optgroup>
    </>
  );

  return (
    <div className="space-y-6">
      <Panel title="Explore">
        <div className="p-5 space-y-3">
          {query.series.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-forest-muted w-14">{i === 0 ? 'Show' : 'and'}</span>
              <select value={s.event} onChange={(e) => setSeries(i, { event: e.target.value })} className={select} aria-label={`Series ${i + 1} event`}>
                {eventOptions(s.event)}
              </select>
              <select value={s.math} onChange={(e) => setSeries(i, { math: e.target.value as TrendMath })} className={select} aria-label={`Series ${i + 1} measure`}>
                {(Object.keys(MATH_LABELS) as TrendMath[]).map((m) => <option key={m} value={m}>{MATH_LABELS[m]}</option>)}
              </select>
              {query.series.length > 1 && (
                <button type="button" onClick={() => setQuery((q) => ({ ...q, series: q.series.filter((_, j) => j !== i) }))}
                  className="p-1.5 text-forest-muted hover:text-red-600" aria-label={`Remove series ${i + 1}`}>
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
          {query.series.length < 4 && !query.breakdown && (
            <button type="button" onClick={() => setQuery((q) => ({ ...q, series: [...q.series, { event: '$pageview', math: 'visitors' }] }))}
              className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1 ml-16">
              <Plus className="w-3 h-3" /> Compare another event
            </button>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-meadow-100">
            <span className="text-xs font-semibold text-forest-muted w-14">Split by</span>
            <select value={query.breakdown ?? ''} onChange={(e) => setBreakdown(e.target.value)} className={select} aria-label="Breakdown">
              <option value="">Nothing</option>
              {BREAKDOWNS.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
              {propKeys.length > 0 && (
                <optgroup label={`${first.event} property`}>
                  {propKeys.map((k) => <option key={k} value={`prop:${k}`}>{k}</option>)}
                </optgroup>
              )}
            </select>
            <span className="text-xs font-semibold text-forest-muted ml-3">As</span>
            <select value={query.chart} onChange={(e) => setQuery((q) => ({ ...q, chart: e.target.value as TrendChartType }))} className={select} aria-label="Chart type">
              <option value="line">Line</option>
              <option value="bar">Bars</option>
              <option value="number">Total</option>
              <option value="table">Table</option>
            </select>
          </div>
          {query.breakdown && <p className="text-[11px] text-forest-muted">Split charts show the top five values and group the rest as "(other)".</p>}
        </div>
      </Panel>

      <Panel title={describeTrend(query)} action={canEdit && <SaveToDashboard projectId={projectId} query={query} />}>
        <TrendChart projectId={projectId} state={state} query={query} height={320} />
      </Panel>
    </div>
  );
}

function SaveToDashboard({ projectId, query }: { projectId: string; query: TrendQuery }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState('');
  const [newName, setNewName] = useState('');
  const [name, setName] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const list = useAsync(() => api.getDashboards(projectId), [projectId, open], { enabled: open });
  const dashboards: Array<{ id: string; name: string; tiles: unknown[] }> = list.data?.dashboards ?? [];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    const tile = { id: newTileId(), name: (name.trim() || describeTrend(query)).slice(0, 80), width: 1, query };
    try {
      const existing = dashboards.find((d) => d.id === (target || dashboards[0]?.id));
      if (existing && target !== 'new') await api.updateDashboard(projectId, existing.id, { tiles: [...existing.tiles, tile] });
      else await api.createDashboard(projectId, { name: newName.trim() || 'My dashboard', tiles: [tile] });
      setStatus('Saved');
      setOpen(false);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Could not save');
    }
  }

  if (!open) {
    return (
      <span className="flex items-center gap-2">
        {status && <span className="text-[11px] text-forest-muted">{status}</span>}
        <button type="button" onClick={() => { setOpen(true); setStatus(null); }} className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1">
          <LayoutDashboard className="w-3.5 h-3.5" /> Save to dashboard
        </button>
      </span>
    );
  }
  return (
    <form onSubmit={save} className="flex flex-wrap items-center gap-2">
      <input maxLength={80} placeholder={describeTrend(query).slice(0, 40)} value={name} onChange={(e) => setName(e.target.value)} className={`${select} text-xs w-44`} aria-label="Chart name" />
      <select value={target || dashboards[0]?.id || 'new'} onChange={(e) => setTarget(e.target.value)} className={`${select} text-xs`} aria-label="Dashboard">
        {dashboards.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        <option value="new">New dashboard…</option>
      </select>
      {(target === 'new' || (!target && !dashboards.length)) && (
        <input maxLength={80} placeholder="Dashboard name" value={newName} onChange={(e) => setNewName(e.target.value)} className={`${select} text-xs w-36`} aria-label="New dashboard name" />
      )}
      <button className="bg-forest text-white text-xs font-medium px-3 py-1.5 rounded-full">Save</button>
      <button type="button" onClick={() => setOpen(false)} className="text-xs text-forest-muted">Cancel</button>
      {status && <span className="text-[11px] text-red-600">{status}</span>}
    </form>
  );
}
