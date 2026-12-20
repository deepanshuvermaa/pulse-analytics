import { ExternalLink, Download, Search, FileX, Clock } from 'lucide-react';
import { useReport } from '../../lib/useReport';
import { formatNumber, formatDuration, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, BarRow, DataTable, StatCard } from '../ui';

interface InteractionsReport {
  outbound: Array<{ url: string; clicks: number; visitors: number }>;
  downloads: Array<{ url: string; file: string; downloads: number; visitors: number }>;
  searches: Array<{ term: string; searches: number; visitors: number }>;
  notFound: Array<{ path: string; hits: number; visitors: number; lastReferrer: string | null }>;
  engagement: Array<{ path: string; avgEngagedSec: number; medianEngagedSec: number; samples: number }>;
}

/**
 * Enhanced measurement, recorded automatically by the tracker: where visitors
 * leave to, what they download, what they search for, which links are broken,
 * and how long they actually pay attention to each page.
 */
export default function Interactions({ projectId, state }: { projectId: string; state: QueryState }) {
  const report = useReport<InteractionsReport>(projectId, 'interactions', state.query);

  if (report.error) return <ErrorNote message={report.error} onRetry={report.reload} />;
  if (!report.data) return <Spinner />;
  const d = report.data;

  const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
  const maxOf = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((m, r) => Math.max(m, pick(r)), 0);
  const weightedEngaged = sum(d.engagement, (r) => r.avgEngagedSec * r.samples);
  const engagedSamples = sum(d.engagement, (r) => r.samples);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard label="Outbound clicks" value={sum(d.outbound, (r) => r.clicks)} />
        <StatCard label="Downloads" value={sum(d.downloads, (r) => r.downloads)} />
        <StatCard label="Site searches" value={sum(d.searches, (r) => r.searches)} />
        <StatCard label="404 hits" value={sum(d.notFound, (r) => r.hits)} invertColor />
        <StatCard
          label="Avg engaged time"
          value={engagedSamples ? formatDuration(Math.round(weightedEngaged / engagedSamples)) : '—'}
          hint="Foreground time per page; idle gaps count at most 30s"
        />
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <Panel title="Outbound links">
          {d.outbound.length === 0 ? (
            <EmptyState icon={ExternalLink} title="No outbound clicks" hint="Clicks on links to other sites appear here automatically." />
          ) : d.outbound.map((r) => (
            <BarRow
              key={r.url}
              label={<a href={r.url} target="_blank" rel="noreferrer noopener" className="hover:underline">{r.url.replace(/^https?:\/\//, '')}</a>}
              value={r.clicks}
              max={maxOf(d.outbound, (x) => x.clicks)}
              secondary={`${formatNumber(r.visitors)} visitors`}
            />
          ))}
        </Panel>

        <Panel title="File downloads">
          {d.downloads.length === 0 ? (
            <EmptyState icon={Download} title="No downloads" hint="Links to PDFs, archives, documents and media are tracked automatically." />
          ) : d.downloads.map((r) => (
            <BarRow key={r.url} label={<span title={r.url}>{r.file}</span>} value={r.downloads} max={maxOf(d.downloads, (x) => x.downloads)} secondary={`${formatNumber(r.visitors)} visitors`} />
          ))}
        </Panel>

        <Panel title="Site search terms">
          {d.searches.length === 0 ? (
            <EmptyState icon={Search} title="No searches" hint="Pages with ?q=, ?s=, ?search=, ?query= or ?keyword= in the URL are counted as searches. Change the params with data-search-params." />
          ) : d.searches.map((r) => (
            <BarRow key={r.term} label={r.term} value={r.searches} max={maxOf(d.searches, (x) => x.searches)} secondary={`${formatNumber(r.visitors)} visitors`} />
          ))}
        </Panel>

        <Panel title="Broken pages (404)">
          {d.notFound.length === 0 ? (
            <EmptyState icon={FileX} title="No 404s recorded" hint={'Detected from a "404" or "Page not found" title, <meta name="pulse-404">, or pulse(\'404\').'} />
          ) : (
            <DataTable
              rows={d.notFound}
              keyOf={(r) => r.path}
              empty={null}
              columns={[
                { key: 'path', header: 'Path', render: (r) => <span className="font-mono text-xs">{r.path}</span> },
                { key: 'hits', header: 'Hits', align: 'right', render: (r) => formatNumber(r.hits) },
                { key: 'visitors', header: 'Visitors', align: 'right', render: (r) => formatNumber(r.visitors) },
                { key: 'ref', header: 'Last referrer', render: (r) => r.lastReferrer ?? <span className="text-forest-muted">direct</span> },
              ]}
            />
          )}
        </Panel>
      </div>

      <Panel title="Engaged time by page">
        {d.engagement.length === 0 ? (
          <EmptyState icon={Clock} title="No engagement data yet" hint="Recorded when visitors leave a page." />
        ) : (
          <DataTable
            rows={d.engagement}
            keyOf={(r) => r.path}
            empty={null}
            columns={[
              { key: 'path', header: 'Page', render: (r) => <span className="font-mono text-xs">{r.path}</span> },
              { key: 'avg', header: 'Avg engaged', align: 'right', render: (r) => formatDuration(r.avgEngagedSec) },
              { key: 'median', header: 'Median', align: 'right', render: (r) => formatDuration(r.medianEngagedSec) },
              { key: 'samples', header: 'Page exits', align: 'right', render: (r) => formatNumber(r.samples) },
            ]}
          />
        )}
      </Panel>
    </div>
  );
}
