import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { LayoutDashboard, Plus, Trash2, ChevronLeft, ChevronRight, Maximize2, Minimize2, X, Pencil } from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import type { QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner } from '../ui';
import TrendChart, { type TrendQuery } from '../TrendChart';
import { newTileId } from './Explore';

interface Tile { id: string; name: string; width: 1 | 2; query: TrendQuery }
interface Dashboard { id: string; name: string; tiles: Tile[] }

/** A sensible first dashboard, so a new one is useful before anything is saved to it. */
const starterTiles = (): Tile[] => [
  { id: newTileId(), name: 'Visitors and pageviews', width: 2, query: { series: [{ event: '$pageview', math: 'visitors' }, { event: '$pageview', math: 'total' }], chart: 'line' } },
  { id: newTileId(), name: 'Visitors by channel', width: 1, query: { series: [{ event: '$pageview', math: 'visitors' }], breakdown: 'channel', chart: 'bar' } },
  { id: newTileId(), name: 'Top pages', width: 1, query: { series: [{ event: '$pageview', math: 'total' }], breakdown: 'path', chart: 'table' } },
  { id: newTileId(), name: 'Errors and rage clicks', width: 1, query: { series: [{ event: '$js_error', math: 'sessions' }, { event: '$rage_click', math: 'sessions' }], chart: 'line' } },
  { id: newTileId(), name: 'Form submissions', width: 1, query: { series: [{ event: '$form_submit', math: 'total' }], chart: 'number' } },
];

/** Custom dashboards: grids of saved trend charts that follow the range and filters above. */
export default function Dashboards({ projectId, state, canEdit }: { projectId: string; state: QueryState; canEdit: boolean }) {
  const list = useAsync(() => api.getDashboards(projectId), [projectId]);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (list.error) return <ErrorNote message={list.error} onRetry={list.reload} />;
  if (!list.data) return <Spinner />;
  const dashboards: Dashboard[] = list.data.dashboards ?? [];
  const active = dashboards.find((d) => d.id === selected) ?? dashboards[0] ?? null;

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api.createDashboard(projectId, { name: name.trim() || 'My dashboard', tiles: starterTiles() });
      setCreating(false);
      setName('');
      list.reload();
      if (r.dashboard?.id) setSelected(r.dashboard.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the dashboard');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {dashboards.map((d) => (
          <button key={d.id} type="button" onClick={() => setSelected(d.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border ${active?.id === d.id ? 'bg-forest text-white border-forest' : 'bg-white text-forest-muted border-meadow-200 hover:border-meadow-400'}`}>
            {d.name}
          </button>
        ))}
        {canEdit && (creating ? (
          <form onSubmit={create} className="flex items-center gap-2">
            <input autoFocus maxLength={80} placeholder="Dashboard name" value={name} onChange={(e) => setName(e.target.value)}
              className="text-xs bg-white border border-meadow-200 rounded-full px-3 py-1.5 focus:outline-none focus:border-meadow-500" aria-label="Dashboard name" />
            <button className="bg-forest text-white text-xs font-medium px-3 py-1.5 rounded-full">Create</button>
            <button type="button" onClick={() => setCreating(false)} className="text-xs text-forest-muted">Cancel</button>
          </form>
        ) : (
          <button type="button" onClick={() => setCreating(true)} className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1 px-2">
            <Plus className="w-3 h-3" /> New dashboard
          </button>
        ))}
        {error && <span className="text-xs text-red-600">{error}</span>}
      </div>

      {!active ? (
        <Panel>
          <EmptyState icon={LayoutDashboard} title="No dashboards yet"
            hint="A dashboard keeps the charts you check every week in one place. New dashboards start with a few useful charts; add your own from Explore." />
        </Panel>
      ) : (
        <DashboardView key={active.id} projectId={projectId} state={state} dashboard={active} canEdit={canEdit} onChange={list.reload} />
      )}
    </div>
  );
}

function DashboardView({ projectId, state, dashboard: d, canEdit, onChange }: {
  projectId: string; state: QueryState; dashboard: Dashboard; canEdit: boolean; onChange: () => void;
}) {
  const [, setParams] = useSearchParams();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(d.name);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: { name?: string; tiles?: Tile[] }) {
    setError(null);
    try { await api.updateDashboard(projectId, d.id, patch); onChange(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); }
  }
  const move = (i: number, by: number) => {
    const tiles = [...d.tiles];
    const [tile] = tiles.splice(i, 1);
    tiles.splice(Math.max(0, Math.min(tiles.length, i + by)), 0, tile);
    void save({ tiles });
  };
  const openExplore = () => setParams((p) => { const next = new URLSearchParams(p); next.set('tab', 'explore'); return next; });

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {renaming ? (
            <form onSubmit={(e) => { e.preventDefault(); setRenaming(false); if (name.trim() && name.trim() !== d.name) void save({ name: name.trim() }); }} className="flex items-center gap-2">
              <input autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className="bg-white border border-meadow-200 rounded-lg px-2 py-1" aria-label="Dashboard name" />
              <button className="font-medium text-meadow-600">Save</button>
            </form>
          ) : (
            <button type="button" onClick={() => setRenaming(true)} className="text-forest-muted hover:text-forest inline-flex items-center gap-1"><Pencil className="w-3 h-3" /> Rename</button>
          )}
          <button type="button" onClick={openExplore} className="text-forest-muted hover:text-forest inline-flex items-center gap-1"><Plus className="w-3 h-3" /> Add a chart from Explore</button>
          <button type="button"
            onClick={async () => {
              if (!confirm(`Delete the dashboard "${d.name}"?`)) return;
              try { await api.deleteDashboard(projectId, d.id); onChange(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete'); }
            }}
            className="text-forest-muted hover:text-red-600 inline-flex items-center gap-1"><Trash2 className="w-3 h-3" /> Delete dashboard</button>
          {error && <span className="text-red-600">{error}</span>}
        </div>
      )}

      {!d.tiles.length ? (
        <Panel><EmptyState icon={LayoutDashboard} title="This dashboard is empty" hint="Build a chart in Explore and choose Save to dashboard." /></Panel>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {d.tiles.map((tile, i) => (
            <Panel key={tile.id} className={tile.width === 2 ? 'lg:col-span-2' : ''} title={tile.name}
              action={canEdit && (
                <div className="flex items-center gap-1 text-forest-muted">
                  <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="p-1 hover:text-forest disabled:opacity-30" aria-label={`Move ${tile.name} earlier`}><ChevronLeft className="w-3.5 h-3.5" /></button>
                  <button type="button" disabled={i === d.tiles.length - 1} onClick={() => move(i, 1)} className="p-1 hover:text-forest disabled:opacity-30" aria-label={`Move ${tile.name} later`}><ChevronRight className="w-3.5 h-3.5" /></button>
                  <button type="button" onClick={() => void save({ tiles: d.tiles.map((t) => (t.id === tile.id ? { ...t, width: t.width === 2 ? 1 : 2 } : t)) })}
                    className="p-1 hover:text-forest" aria-label={tile.width === 2 ? `Make ${tile.name} half width` : `Make ${tile.name} full width`}>
                    {tile.width === 2 ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                  </button>
                  <button type="button" onClick={() => void save({ tiles: d.tiles.filter((t) => t.id !== tile.id) })} className="p-1 hover:text-red-600" aria-label={`Remove ${tile.name}`}><X className="w-3.5 h-3.5" /></button>
                </div>
              )}
            >
              <TrendChart projectId={projectId} state={state} query={tile.query} />
            </Panel>
          ))}
        </div>
      )}
    </div>
  );
}
