import { useState } from 'react';
import { Layers, MousePointerClick, ArrowDownToLine } from 'lucide-react';
import { api } from '../../api';
import { useAsync, useReport } from '../../lib/useReport';
import { formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, Pill, StatCard } from '../ui';

/**
 * Click heatmap per page.
 *
 * Renders a normalised 0–1 grid of click points as a CSS heatmap (gaussian
 * blur + colour ramp). No canvas dependency, no images, and it degrades
 * gracefully to a dot cloud on small samples.
 */
export default function Heatmap({ projectId, state }: { projectId: string; state: QueryState }) {
  const pages = useReport(projectId, 'pages', { ...state.query, limit: '50' });
  const [selected, setSelected] = useState<string | null>(null);

  const activePath = selected ?? pages.data?.data?.[0]?.path ?? null;

  if (pages.error) return <ErrorNote message={pages.error} onRetry={pages.reload} />;
  if (!pages.data?.data?.length) {
    return (
      <Panel>
        <EmptyState
          icon={Layers}
          title="No click data yet"
          hint="Once your site has visitors, you will see click density per page here."
        />
      </Panel>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {pages.data.data.slice(0, 12).map((p: any) => (
          <button
            key={p.path}
            onClick={() => setSelected(p.path)}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors truncate max-w-[280px] ${
              activePath === p.path
                ? 'bg-forest text-white'
                : 'bg-white text-forest-muted border border-meadow-200 hover:border-meadow-400'
            }`}
          >
            {p.path}
          </button>
        ))}
      </div>

      {activePath && <HeatmapCanvas projectId={projectId} path={activePath} state={state} />}
      {activePath && <ScrollMap projectId={projectId} path={activePath} state={state} />}
    </div>
  );
}

function HeatmapCanvas({ projectId, path, state }: { projectId: string; path: string; state: QueryState }) {
  const q = { ...state.query, path };
  const heatmap = useAsync(() => api.heatmap(projectId, path, q), [projectId, path, state.signature]);

  if (heatmap.error) return <ErrorNote message={heatmap.error} onRetry={heatmap.reload} />;
  if (heatmap.loading && !heatmap.data) return <Panel><Spinner label="Aggregating clicks…" /></Panel>;

  const points: Array<{ x: number; y: number }> = heatmap.data?.points ?? [];
  const sample = heatmap.data?.sample ?? 0;

  return (
    <Panel
      title={`Heatmap — ${path}`}
      action={
        <div className="flex items-center gap-2">
          <Pill>{formatNumber(sample)} clicks</Pill>
        </div>
      }
    >
      {!points.length ? (
        <EmptyState
          icon={MousePointerClick}
          title="No clicks recorded for this page"
          hint="Click anywhere on the page on a live site to start collecting heat data."
        />
      ) : (
        <div className="p-4">
          <p className="text-[11px] text-forest-muted mb-3">
            Heatmap sampled from {formatNumber(sample)} clicks. Hover the surface to read raw
            density; darker red = more activity.
          </p>
          <div
            className="relative w-full rounded-2xl border border-meadow-200 overflow-hidden"
            style={{
              aspectRatio: '16 / 9',
              background:
                'linear-gradient(180deg, #ffffff 0%, #f7fbf7 100%), repeating-linear-gradient(0deg, transparent 0 23px, rgba(60, 100, 60, 0.04) 23px 24px), repeating-linear-gradient(90deg, transparent 0 23px, rgba(60, 100, 60, 0.04) 23px 24px)',
              backgroundBlendMode: 'multiply, normal, normal',
            }}
          >
            {points.map((p, i) => (
              <span
                key={i}
                title={`${Math.round(p.x * 100)}, ${Math.round(p.y * 100)}`}
                className="absolute rounded-full pointer-events-none"
                style={{
                  left: `${p.x * 100}%`,
                  top: `${p.y * 100}%`,
                  width: 14,
                  height: 14,
                  transform: 'translate(-50%, -50%)',
                  background: 'radial-gradient(circle, rgba(220, 38, 38, 0.55) 0%, rgba(220, 38, 38, 0.0) 70%)',
                  filter: 'blur(3px)',
                }}
              />
            ))}
            <div className="absolute inset-0 pointer-events-none">
              <div
                className="absolute inset-0 opacity-40"
                style={{
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.05) 50%, transparent 100%)',
                }}
              />
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
interface ScrollMapReport { samples: number; foldPct: number | null; bands: Array<{ pct: number; reached: number }> }

/** How far down the page visitors get: each 5% band shaded by the share of views that saw it. */
function ScrollMap({ projectId, path, state }: { projectId: string; path: string; state: QueryState }) {
  const map = useAsync<ScrollMapReport>(() => api.scrollmap(projectId, path, state.query), [projectId, path, state.signature]);

  if (map.error) return <ErrorNote message={map.error} onRetry={map.reload} />;
  if (map.loading && !map.data) return <Panel><Spinner label="Measuring scroll reach…" /></Panel>;
  const d = map.data;
  const reachAt = (pct: number) => d?.bands.find((b) => b.pct === pct)?.reached ?? 0;

  return (
    <Panel title={`Scroll reach — ${path}`} action={<Pill>{formatNumber(d?.samples ?? 0)} page views</Pill>}>
      {!d?.samples ? (
        <EmptyState
          icon={ArrowDownToLine}
          title="No scroll data for this page yet"
          hint="Recorded when a visitor leaves the page. Needs the current tracker (t.js); older visits did not report how much of the page was on screen."
        />
      ) : (
        <div className="p-4 grid lg:grid-cols-[1fr_16rem] gap-6">
          <div className="relative rounded-xl border border-meadow-200 overflow-hidden" role="img" aria-label="Scroll reach by page depth">
            {d.bands.filter((b) => b.pct < 100).map((b) => (
              <div
                key={b.pct}
                className="flex items-center justify-between px-3 text-[11px] h-6"
                style={{ background: `rgba(61, 139, 66, ${0.08 + (b.reached / 100) * 0.8})`, color: b.reached > 55 ? '#fff' : '#1f2d1c' }}
              >
                <span>{b.pct}–{b.pct + 5}% down</span>
                <span className="tabular-nums font-medium">{b.reached}% of views</span>
              </div>
            ))}
            {d.foldPct !== null && (
              <div className="absolute left-0 right-0 border-t-2 border-dashed border-amber-500 pointer-events-none" style={{ top: `${d.foldPct}%` }}>
                <span className="absolute right-2 -top-5 text-[10px] font-semibold bg-amber-100 text-amber-800 px-1.5 rounded">Average fold</span>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-1 gap-3 content-start">
            {[25, 50, 75, 95].map((pct) => (
              <StatCard key={pct} label={pct === 95 ? 'Reached the end' : `Reached ${pct}%`} value={reachAt(pct)} suffix="%" />
            ))}
            {d.foldPct !== null && (
              <p className="text-[11px] text-forest-muted col-span-2 lg:col-span-1">
                The first screen shows about {d.foldPct}% of this page. Content below the fold is only seen by those who scroll.
              </p>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
