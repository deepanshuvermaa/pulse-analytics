import { useState } from 'react';
import { StickyNote, Trash2, Plus } from 'lucide-react';
import { api } from '../api';

export interface Annotation { id: string; day: string; text: string; color: string }

export const ANNOTATION_COLORS: Record<string, string> = {
  slate: '#64748b', green: '#3d8b42', blue: '#2563eb', amber: '#d97706', red: '#dc2626', purple: '#7c3aed',
};

/** The chart bucket an annotation day falls in, or null when it is off the chart. */
export function annotationBucket(day: string, buckets: string[], granularity: string): string | null {
  const match = granularity === 'month'
    ? buckets.find((b) => b.slice(0, 7) === day.slice(0, 7))
    : buckets.find((b) => b.slice(0, 10) === day);
  return match ?? null;
}

/** Notes under the traffic chart, with an inline form for members. */
export function AnnotationList({ projectId, notes, defaultDay, canEdit, onChange }: {
  projectId: string;
  notes: Annotation[];
  defaultDay: string;
  canEdit: boolean;
  onChange: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [day, setDay] = useState(defaultDay);
  const [text, setText] = useState('');
  const [color, setColor] = useState('slate');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.createAnnotation(projectId, { day, text: text.trim(), color });
      setText('');
      setAdding(false);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the note');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await api.deleteAnnotation(projectId, id);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete the note');
    }
  }

  if (!notes.length && !canEdit) return null;

  return (
    <div className="px-4 pb-4 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {notes.map((n) => (
          <span key={n.id} className="inline-flex items-center gap-1.5 text-xs bg-meadow-50 border border-meadow-200 rounded-full pl-2 pr-1 py-0.5">
            <span className="w-2 h-2 rounded-full" style={{ background: ANNOTATION_COLORS[n.color] ?? ANNOTATION_COLORS.slate }} aria-hidden />
            <span className="text-forest-muted">{n.day.slice(5)}</span>
            <span className="text-forest">{n.text}</span>
            {canEdit && (
              <button type="button" onClick={() => remove(n.id)} className="p-0.5 text-forest-muted hover:text-red-600" aria-label={`Delete note ${n.text}`}>
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </span>
        ))}
        {canEdit && !adding && (
          <button type="button" onClick={() => { setDay(defaultDay); setAdding(true); }} className="inline-flex items-center gap-1 text-xs font-medium text-forest-muted hover:text-forest">
            {notes.length ? <Plus className="w-3.5 h-3.5" /> : <StickyNote className="w-3.5 h-3.5" />}
            {notes.length ? 'Add note' : 'Annotate the chart: mark a launch, campaign or outage'}
          </button>
        )}
      </div>
      {adding && (
        <form onSubmit={save} className="flex flex-wrap items-center gap-2">
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} required aria-label="Note date"
            className="text-xs border border-meadow-200 rounded-lg px-2 py-1" />
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} required autoFocus placeholder="What happened?"
            aria-label="Note text" className="text-xs border border-meadow-200 rounded-lg px-2 py-1 flex-1 min-w-[12rem]" />
          <select value={color} onChange={(e) => setColor(e.target.value)} aria-label="Note color" className="text-xs border border-meadow-200 rounded-lg px-2 py-1">
            {Object.keys(ANNOTATION_COLORS).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button disabled={busy} className="text-xs font-medium bg-forest text-white rounded-lg px-3 py-1 disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setAdding(false)} className="text-xs text-forest-muted hover:text-forest">Cancel</button>
        </form>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
