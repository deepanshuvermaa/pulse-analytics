import { lazy, Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Eye, MousePointerClick, Flame, Ghost, AlertTriangle, FileText, LogOut, ExternalLink, Download, Search,
  FileX, Gauge, Target, Undo2, Sparkles, UserCheck, ListTree, X, PlayCircle, MessageSquareText, FlaskConical,
} from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import { countryName, formatDuration, formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, Pill } from '../ui';

const ReplayPlayer = lazy(() => import('../ReplayPlayer'));

interface SessionRow {
  sessionId: string; visitorId: string; userId: string | null; startedAt: string; durationSec: number;
  pageviews: number; entryPath: string | null; exitPath: string | null; source: string | null; channel: string | null;
  country: string | null; device: string | null; browser: string | null; os: string | null;
  bounced: boolean; newVisitor: boolean; converted: boolean; conversionValue: number;
  rageClicks: number; deadClicks: number; errors: number; quickBacks: number; formAbandons: number; maxScroll: number;
  hasReplay: boolean;
}
interface TimelineEvent { type: string; name: string | null; path: string | null; at: string; offsetSec: number; props: Record<string, any> | null }
interface Timeline {
  session: SessionRow & { utmCampaign: string | null; referrerHost: string | null };
  events: TimelineEvent[];
  truncated: boolean;
  otherSessions: Array<{ sessionId: string; startedAt: string; durationSec: number; pageviews: number; entryPath: string | null; source: string | null; converted: boolean }> | null;
}

const FLAGS = [
  { key: '', label: 'All sessions' },
  { key: 'frustrated', label: 'Any frustration' },
  { key: 'rage', label: 'Rage clicks' },
  { key: 'error', label: 'JavaScript errors' },
  { key: 'form_abandon', label: 'Abandoned a form' },
  { key: 'converted', label: 'Converted' },
  { key: 'bounced', label: 'Bounced' },
  { key: 'replay', label: 'With a replay' },
];

/** Drill from an aggregate into the sessions behind it, keeping the date range and filters. */
export function SessionsLink({ flag, label = 'View sessions' }: { flag: string; label?: string }) {
  const [params, setParams] = useSearchParams();
  return (
    <button
      type="button"
      onClick={() => {
        const next = new URLSearchParams(params);
        next.set('tab', 'sessions');
        next.set('flag', flag);
        next.delete('session');
        setParams(next);
      }}
      className="text-xs font-medium text-meadow-600 hover:text-forest inline-flex items-center gap-1"
    >
      <ListTree className="w-3.5 h-3.5" /> {label}
    </button>
  );
}

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** Browse individual visits and replay what happened in each, event by event. */
export default function Sessions({ projectId, state }: { projectId: string; state: QueryState }) {
  const [params, setParams] = useSearchParams();
  const flag = params.get('flag') ?? '';
  const selected = params.get('session');
  const [pages, setPages] = useState<SessionRow[][]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const first = useAsync(() => api.sessions(projectId, { ...state.query, flag: flag || undefined }), [projectId, state.signature, flag]);
  useEffect(() => {
    if (!first.data) return;
    setPages([first.data.sessions]);
    setCursor(first.data.nextCursor);
  }, [first.data]);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  };

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const more = await api.sessions(projectId, { ...state.query, flag: flag || undefined, cursor });
      setPages((p) => [...p, more.sessions]);
      setCursor(more.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  }

  if (first.error) return <ErrorNote message={first.error} onRetry={first.reload} />;
  const sessions = pages.flat();

  return (
    <div className={`grid gap-6 ${selected ? 'xl:grid-cols-[1fr_30rem]' : ''}`}>
      <Panel
        title="Sessions"
        action={
          <select value={flag} onChange={(e) => setParam('flag', e.target.value || null)} aria-label="Filter sessions"
            className="text-xs bg-meadow-50 border border-meadow-200 rounded-lg px-2 py-1 focus:outline-none">
            {FLAGS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        }
      >
        {first.loading && !sessions.length ? <Spinner label="Loading sessions…" /> : !sessions.length ? (
          <EmptyState icon={ListTree} title="No sessions match" hint="Widen the date range or clear the filter." />
        ) : (
          <>
            <ul className="divide-y divide-meadow-100">
              {sessions.map((s) => (
                <li key={s.sessionId}>
                  <button
                    type="button"
                    onClick={() => setParam('session', s.sessionId)}
                    className={`w-full text-left px-5 py-3 hover:bg-meadow-50/60 ${selected === s.sessionId ? 'bg-meadow-50' : ''}`}
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                      <span className="font-medium text-forest">{time(s.startedAt)}</span>
                      <span className="text-forest-muted">{formatDuration(s.durationSec)} · {s.pageviews} page{s.pageviews === 1 ? '' : 's'}</span>
                      <span className="text-forest-muted">{s.source ?? 'Direct'}</span>
                      <span className="text-forest-muted">{s.country ? countryName(s.country) : 'Unknown'} · {s.device} · {s.browser}</span>
                      <span className="flex gap-1 ml-auto">
                        {s.hasReplay && <Pill>replay</Pill>}
                        {s.converted && <Pill tone="good">converted</Pill>}
                        {s.rageClicks > 0 && <Pill tone="bad">{s.rageClicks} rage</Pill>}
                        {s.errors > 0 && <Pill tone="bad">{s.errors} error{s.errors === 1 ? '' : 's'}</Pill>}
                        {s.deadClicks > 0 && <Pill tone="warn">{s.deadClicks} dead</Pill>}
                        {s.formAbandons > 0 && <Pill tone="warn">form abandoned</Pill>}
                        {s.bounced && <Pill>bounced</Pill>}
                      </span>
                    </div>
                    <p className="text-xs text-forest-muted font-mono truncate mt-0.5">
                      {s.entryPath}{s.exitPath && s.exitPath !== s.entryPath ? ` → … → ${s.exitPath}` : ''}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
            {cursor && (
              <div className="p-4 text-center border-t border-meadow-100">
                <button type="button" onClick={loadMore} disabled={loadingMore} className="text-sm font-medium text-meadow-600 disabled:opacity-50">
                  {loadingMore ? 'Loading…' : 'Load more sessions'}
                </button>
              </div>
            )}
          </>
        )}
      </Panel>

      {selected && <SessionDetail projectId={projectId} sessionId={selected} onClose={() => setParam('session', null)} onOpen={(id) => setParam('session', id)} />}
    </div>
  );
}

function SessionDetail({ projectId, sessionId, onClose, onOpen }: {
  projectId: string; sessionId: string; onClose: () => void; onOpen: (id: string) => void;
}) {
  const detail = useAsync<Timeline>(() => api.sessionTimeline(projectId, sessionId), [projectId, sessionId]);
  const [watching, setWatching] = useState(false);
  const close = (
    <button type="button" onClick={onClose} aria-label="Close session" className="text-forest-muted hover:text-forest">
      <X className="w-4 h-4" />
    </button>
  );

  if (detail.error) return <Panel title="Session" action={close}><ErrorNote message={detail.error} onRetry={detail.reload} /></Panel>;
  if (!detail.data) return <Panel title="Session" action={close}><Spinner label="Loading timeline…" /></Panel>;
  const { session: s, events, truncated, otherSessions } = detail.data;

  return (
    <div className="space-y-4 xl:sticky xl:top-4 self-start">
      <Panel title={`Session · ${time(s.startedAt)}`} action={close}>
        {s.hasReplay && (
          <div className="px-5 pt-4">
            <button type="button" onClick={() => setWatching(true)}
              className="w-full inline-flex items-center justify-center gap-2 bg-forest text-white text-sm font-medium px-4 py-2 rounded-full">
              <PlayCircle className="w-4 h-4" /> Watch replay
            </button>
          </div>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-5 py-4 text-xs">
          <Fact label="Duration" value={formatDuration(s.durationSec)} />
          <Fact label="Pages" value={formatNumber(s.pageviews)} />
          <Fact label="Source" value={[s.source ?? 'Direct', s.utmCampaign].filter(Boolean).join(' · ')} />
          <Fact label="Location" value={s.country ? countryName(s.country) : 'Unknown'} />
          <Fact label="Device" value={`${s.device ?? '?'} · ${s.browser ?? '?'} · ${s.os ?? '?'}`} />
          <Fact label="Visitor" value={`${s.newVisitor ? 'New' : 'Returning'}${s.userId ? ` · ${s.userId}` : ''}`} />
          <Fact label="Deepest scroll" value={`${s.maxScroll}%`} />
          <Fact label="Converted" value={s.converted ? `Yes${s.conversionValue ? ` (${formatNumber(s.conversionValue)})` : ''}` : 'No'} />
        </dl>
      </Panel>

      <Panel title={`Timeline · ${events.length} events`}>
        <ol className="px-5 py-3 space-y-2 max-h-[34rem] overflow-y-auto">
          {events.map((e, i) => <TimelineItem key={i} event={e} />)}
        </ol>
        {truncated && <p className="px-5 pb-3 text-[11px] text-forest-muted">Showing the first 2,000 events.</p>}
      </Panel>

      {watching && (
        <Suspense fallback={null}>
          <ReplayPlayer projectId={projectId} sessionId={sessionId} onClose={() => setWatching(false)} />
        </Suspense>
      )}

      {otherSessions && otherSessions.length > 0 && (
        <Panel title="Other visits by this visitor">
          <ul className="divide-y divide-meadow-100">
            {otherSessions.map((o) => (
              <li key={o.sessionId}>
                <button type="button" onClick={() => onOpen(o.sessionId)} className="w-full text-left px-5 py-2 text-xs hover:bg-meadow-50/60 flex justify-between gap-2">
                  <span className="text-forest">{time(o.startedAt)} · {o.pageviews} pages · {formatDuration(o.durationSec)}</span>
                  <span className="text-forest-muted truncate">{o.source ?? 'Direct'}{o.converted ? ' · converted' : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-forest-muted">{label}</dt>
      <dd className="text-forest font-medium truncate" title={value}>{value}</dd>
    </div>
  );
}

const ICONS: Record<string, { icon: any; tone: string }> = {
  pageview: { icon: FileText, tone: 'text-meadow-600' },
  click: { icon: MousePointerClick, tone: 'text-forest-muted' },
  rage_click: { icon: Flame, tone: 'text-red-600' },
  dead_click: { icon: Ghost, tone: 'text-amber-600' },
  js_error: { icon: AlertTriangle, tone: 'text-red-600' },
  session_end: { icon: LogOut, tone: 'text-forest-muted' },
  outbound: { icon: ExternalLink, tone: 'text-blue-600' },
  download: { icon: Download, tone: 'text-blue-600' },
  site_search: { icon: Search, tone: 'text-blue-600' },
  not_found: { icon: FileX, tone: 'text-red-600' },
  performance: { icon: Gauge, tone: 'text-forest-muted' },
  form_start: { icon: Target, tone: 'text-forest-muted' },
  form_submit: { icon: Target, tone: 'text-meadow-600' },
  form_abandon: { icon: Target, tone: 'text-amber-600' },
  quick_back: { icon: Undo2, tone: 'text-amber-600' },
  custom: { icon: Sparkles, tone: 'text-purple-600' },
  identify: { icon: UserCheck, tone: 'text-forest-muted' },
  survey: { icon: MessageSquareText, tone: 'text-blue-600' },
  exposure: { icon: FlaskConical, tone: 'text-purple-600' },
};

/** One readable line per event type; falls back to the raw properties. */
export function describeEvent(e: TimelineEvent): string {
  const p = e.props ?? {};
  switch (e.type) {
    case 'pageview': return `Viewed ${e.path ?? '/'}`;
    case 'click': return `Clicked ${p.text ? `"${p.text}"` : p.selector ?? p.tag ?? 'an element'}`;
    case 'rage_click': return `Rage-clicked ${p.selector ?? 'an element'} ${p.count ?? ''} times`.trim();
    case 'dead_click': return `Clicked ${p.text ? `"${p.text}"` : p.selector ?? 'something'}, nothing happened`;
    case 'js_error': return `Error: ${p.message ?? 'unknown'}`;
    case 'session_end': return `Left ${p.path ?? e.path ?? 'the page'} after ${formatDuration(Number(p.engaged_sec ?? p.duration ?? 0))}${p.scroll_depth !== undefined ? `, scrolled ${p.scroll_depth}%` : ''}`;
    case 'outbound': return `Left for ${p.url ?? 'another site'}`;
    case 'download': return `Downloaded ${p.url ?? 'a file'}`;
    case 'site_search': return `Searched "${p.term ?? ''}"`;
    case 'not_found': return `Hit a 404 on ${e.path ?? 'a page'}`;
    case 'performance': return `Page speed: ${['lcp', 'inp', 'cls', 'ttfb'].filter((k) => p[k] !== undefined).map((k) => `${k.toUpperCase()} ${p[k]}`).join(', ') || 'measured'}`;
    case 'form_start': return `Started form ${p.form ?? ''}`.trim();
    case 'form_submit': return `Submitted form ${p.form ?? ''}`.trim();
    case 'form_abandon': return `Abandoned form ${p.form ?? ''}${p.last_field ? ` at "${p.last_field}"` : ''}`;
    case 'quick_back': return `Bounced back from ${p.from ?? 'a page'} in ${p.seconds ?? '?'}s`;
    case 'custom': return `${e.name ?? 'Custom event'}${Object.keys(p).length ? ` ${JSON.stringify(p).slice(0, 120)}` : ''}`;
    case 'identify': return 'Identified as a signed-in user';
    case 'exposure': return `Saw variant "${p.variant ?? '?'}" of experiment ${p.experiment ?? ''}`.trim();
    case 'survey':
      if (p.action === 'answered') return `Answered a survey${p.answers ? ` ${JSON.stringify(p.answers).slice(0, 120)}` : ''}`;
      return p.action === 'dismissed' ? 'Dismissed a survey' : 'Was shown a survey';
    default: return `${e.type}${Object.keys(p).length ? ` ${JSON.stringify(p).slice(0, 120)}` : ''}`;
  }
}

function TimelineItem({ event }: { event: TimelineEvent }) {
  const meta = ICONS[event.type] ?? { icon: Eye, tone: 'text-forest-muted' };
  const Icon = meta.icon;
  return (
    <li className="flex items-start gap-3 text-xs">
      <span className="text-forest-muted tabular-nums w-10 shrink-0 pt-0.5">{clock(event.offsetSec)}</span>
      <Icon className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${meta.tone}`} aria-hidden />
      <span className="text-forest break-words min-w-0">{describeEvent(event)}</span>
    </li>
  );
}
