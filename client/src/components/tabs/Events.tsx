import { useState } from 'react';
import { Sparkles, Tags } from 'lucide-react';
import { api } from '../../api';
import { useAsync, useReport } from '../../lib/useReport';
import { formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, BarRow, DataTable, Pill } from '../ui';

interface EventRow { name: string; count: number; visitors: number; sessions: number }
interface PropValue { value: string; events: number; visitors: number; sessions: number; conversionRate: number }

/**
 * Custom events sent with pulse('name', { props }), and how each one splits by
 * its properties. Clicking a value filters the whole dashboard to sessions
 * that sent it.
 */
export default function Events({ projectId, state }: { projectId: string; state: QueryState }) {
  const events = useReport<{ data: EventRow[] }>(projectId, 'events', state.query);
  const [selected, setSelected] = useState<string | null>(null);

  if (events.error) return <ErrorNote message={events.error} onRetry={events.reload} />;
  if (!events.data) return <Spinner />;
  const list = events.data.data ?? [];
  const active = selected && list.some((e) => e.name === selected) ? selected : list[0]?.name ?? null;
  const max = Math.max(1, ...list.map((e) => e.count));

  if (!list.length) {
    return (
      <Panel>
        <EmptyState
          icon={Sparkles}
          title="No custom events in this period"
          hint="Send one from your site with pulse('signup', { plan: 'pro' }). Properties become breakdowns and filters here."
        />
      </Panel>
    );
  }

  return (
    <div className="grid lg:grid-cols-[minmax(0,22rem)_1fr] gap-6 items-start">
      <Panel title="Custom events">
        {list.map((e) => (
          <BarRow
            key={e.name}
            label={<span className={e.name === active ? 'font-semibold' : ''}>{e.name}</span>}
            value={e.count}
            max={max}
            secondary={`${formatNumber(e.visitors)} visitors`}
            onClick={() => setSelected(e.name)}
          />
        ))}
      </Panel>
      {active && <EventProperties projectId={projectId} state={state} name={active} />}
    </div>
  );
}

function EventProperties({ projectId, state, name }: { projectId: string; state: QueryState; name: string }) {
  const props = useAsync(() => api.eventProperties(projectId, name, state.query), [projectId, name, state.signature]);
  const [chosen, setChosen] = useState<string | null>(null);
  const keys: Array<{ key: string; events: number }> = props.data?.data ?? [];
  const prop = chosen && keys.some((k) => k.key === chosen) ? chosen : keys[0]?.key ?? null;

  if (props.error) return <ErrorNote message={props.error} onRetry={props.reload} />;
  if (!props.data) return <Panel><Spinner /></Panel>;

  return (
    <Panel
      title={<h3 className="font-semibold text-forest text-sm">{name} <span className="font-normal text-forest-muted">by property</span></h3>}
      action={keys.length > 0 && (
        <select value={prop ?? ''} onChange={(e) => setChosen(e.target.value)} aria-label="Property"
          className="text-xs bg-meadow-50 border border-meadow-200 rounded-lg px-2 py-1 focus:outline-none">
          {keys.map((k) => <option key={k.key} value={k.key}>{k.key} ({formatNumber(k.events)})</option>)}
        </select>
      )}
    >
      {!prop ? (
        <EmptyState icon={Tags} title="This event has no properties" hint={`Add some: pulse('${name}', { plan: 'pro', source: 'pricing' }).`} />
      ) : (
        <PropertyValues projectId={projectId} state={state} name={name} prop={prop} />
      )}
    </Panel>
  );
}

function PropertyValues({ projectId, state, name, prop }: { projectId: string; state: QueryState; name: string; prop: string }) {
  const values = useAsync(() => api.eventPropertyBreakdown(projectId, name, prop, state.query), [projectId, name, prop, state.signature]);
  if (values.error) return <ErrorNote message={values.error} onRetry={values.reload} />;
  if (!values.data) return <Spinner />;
  const rows: PropValue[] = values.data.data ?? [];

  return (
    <DataTable
      rows={rows}
      keyOf={(r) => r.value}
      empty={<EmptyState title="No values" />}
      columns={[
        {
          key: 'value', header: prop,
          render: (r) => r.value === '(not set)' ? <span className="text-forest-muted">(not set)</span> : (
            <button type="button" className="text-forest hover:underline text-left" title="Filter the dashboard to sessions with this value"
              onClick={() => state.setFilter('prop', `${prop}:${r.value}`)}>
              {r.value}
            </button>
          ),
        },
        { key: 'events', header: 'Events', align: 'right', render: (r) => formatNumber(r.events) },
        { key: 'visitors', header: 'Visitors', align: 'right', render: (r) => formatNumber(r.visitors) },
        { key: 'conv', header: 'Converted', align: 'right', render: (r) => <Pill tone={r.conversionRate > 0 ? 'good' : 'neutral'}>{r.conversionRate}%</Pill> },
      ]}
    />
  );
}
