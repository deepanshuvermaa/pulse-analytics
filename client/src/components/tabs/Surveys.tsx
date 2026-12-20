import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MessageSquareText, Plus, Pause, Play, Trash2, X } from 'lucide-react';
import { api } from '../../api';
import { useAsync } from '../../lib/useReport';
import { formatNumber, type QueryState } from '../../lib/query-state';
import { Panel, EmptyState, ErrorNote, Spinner, StatCard, BarRow, Pill } from '../ui';

type QuestionType = 'nps' | 'rating' | 'choice' | 'text';
interface Question { id: string; type: QuestionType; text: string; choices?: string[] }
type Targeting = { path: string; device: 'any' | 'mobile' | 'desktop'; delaySec: number; scrollPct: number; exitIntent: boolean; sampleRate: number; thankYou: string };
interface Survey { id: string; name: string; status: 'active' | 'paused'; questions: Question[]; targeting: Targeting; createdAt: string }

interface ScaleResult { id: string; type: 'nps' | 'rating'; text: string; responses: number; distribution: number[]; min: number; average: number | null; nps: number | null; trend: Array<{ week: string; responses: number; score: number | null }> }
interface ChoiceResult { id: string; type: 'choice'; text: string; responses: number; choices: Array<{ label: string; responses: number }> }
interface TextResult { id: string; type: 'text'; text: string; responses: number; answers: Array<{ text: string; path: string | null; at: string; sessionId: string }> }
interface SurveyReport { shown: number; dismissed: number; answered: number; responseRate: number; questions: Array<ScaleResult | ChoiceResult | TextResult> }

const TEMPLATES: Record<string, { name: string; questions: Question[] }> = {
  nps: {
    name: 'Net Promoter Score',
    questions: [
      { id: 'q1', type: 'nps', text: 'How likely are you to recommend us to a friend or colleague?' },
      { id: 'q2', type: 'text', text: 'What is the main reason for your score?' },
    ],
  },
  exit: {
    name: 'Why are you leaving?',
    questions: [
      { id: 'q1', type: 'choice', text: 'What stopped you from signing up today?', choices: ['Too expensive', 'Missing a feature I need', 'Just looking', 'Hard to understand', 'Something else'] },
      { id: 'q2', type: 'text', text: 'Anything we could do better?' },
    ],
  },
  page: {
    name: 'Page feedback',
    questions: [
      { id: 'q1', type: 'rating', text: 'How useful was this page?' },
      { id: 'q2', type: 'text', text: 'What were you looking for?' },
    ],
  },
};

const DEFAULT_TARGETING: Targeting = { path: '', device: 'any', delaySec: 5, scrollPct: 0, exitIntent: false, sampleRate: 100, thankYou: 'Thanks for your feedback!' };
const field = 'px-3 py-2 rounded-lg border border-meadow-200 bg-meadow-50 text-sm focus:outline-none focus:border-meadow-500';

/** On-site surveys and NPS: ask visitors directly, then cut the answers by any segment. */
export default function Surveys({ projectId, state, canEdit }: { projectId: string; state: QueryState; canEdit: boolean }) {
  const list = useAsync(() => api.getSurveys(projectId), [projectId]);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  if (list.error) return <ErrorNote message={list.error} onRetry={list.reload} />;
  if (!list.data) return <Spinner />;
  const surveys: Survey[] = list.data.surveys ?? [];
  const active = surveys.find((s) => s.id === selected) ?? surveys[0] ?? null;

  return (
    <div className="space-y-6">
      <Panel
        title="Surveys"
        action={canEdit && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1">
            <Plus className="w-3 h-3" /> New survey
          </button>
        )}
      >
        {adding && <NewSurvey projectId={projectId} onDone={(id) => { setAdding(false); list.reload(); if (id) setSelected(id); }} />}
        {!surveys.length && !adding ? (
          <EmptyState icon={MessageSquareText} title="No surveys yet"
            hint="Ask visitors a question on the page: an NPS score, why they are leaving, whether a page helped. Answers carry the visitor's session, so you can filter them like any other report." />
        ) : (
          <ul className="divide-y divide-meadow-100">
            {surveys.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => setSelected(s.id)}
                  className={`w-full text-left px-5 py-3 flex items-center justify-between gap-3 hover:bg-meadow-50/60 ${active?.id === s.id ? 'bg-meadow-50' : ''}`}>
                  <span className="font-medium text-forest text-sm">{s.name}</span>
                  <span className="flex items-center gap-2 text-xs text-forest-muted">
                    {s.targeting.path || 'all pages'}
                    <Pill tone={s.status === 'active' ? 'good' : 'neutral'}>{s.status}</Pill>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="px-5 py-3 text-[11px] text-forest-muted border-t border-meadow-100">
          Surveys show only on sites whose tracking snippet has <code>data-surveys="true"</code>. Each visitor sees a survey once
          (once per browser tab in cookieless mode).
        </p>
      </Panel>

      {active && <SurveyDetail key={active.id} projectId={projectId} survey={active} state={state} canEdit={canEdit} onChange={list.reload} />}
    </div>
  );
}

function NewSurvey({ projectId, onDone }: { projectId: string; onDone: (id?: string) => void }) {
  const [name, setName] = useState(TEMPLATES.nps.name);
  const [questions, setQuestions] = useState<Question[]>(TEMPLATES.nps.questions);
  const [targeting, setTargeting] = useState<Targeting>(DEFAULT_TARGETING);
  const [error, setError] = useState<string | null>(null);

  const applyTemplate = (key: string) => {
    const t = TEMPLATES[key];
    if (t) { setName(t.name); setQuestions(t.questions); }
    else { setName(''); setQuestions([{ id: 'q1', type: 'text', text: '' }]); }
  };
  const setQuestion = (i: number, patch: Partial<Question>) =>
    setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const setTarget = <K extends keyof Targeting>(key: K, value: Targeting[K]) => setTargeting((t) => ({ ...t, [key]: value }));

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api.createSurvey(projectId, {
        name: name.trim(),
        questions: questions.map((q, i) => ({
          id: `q${i + 1}`, type: q.type, text: q.text.trim(),
          ...(q.type === 'choice' ? { choices: (q.choices ?? []).map((c) => c.trim()).filter(Boolean) } : {}),
        })),
        targeting,
      });
      onDone(r.survey?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the survey');
    }
  }

  return (
    <form onSubmit={create} className="p-5 border-b border-meadow-100 space-y-4">
      <div className="flex flex-wrap gap-2">
        <select onChange={(e) => applyTemplate(e.target.value)} defaultValue="nps" className={field} aria-label="Template">
          <option value="nps">NPS</option>
          <option value="exit">Exit reason</option>
          <option value="page">Page feedback</option>
          <option value="custom">Start blank</option>
        </select>
        <input required maxLength={120} placeholder="Survey name" value={name} onChange={(e) => setName(e.target.value)} className={`${field} flex-1 min-w-[200px]`} aria-label="Survey name" />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-forest mb-1">Questions</legend>
        {questions.map((q, i) => (
          <div key={i} className="flex flex-wrap items-start gap-2">
            <select value={q.type} onChange={(e) => setQuestion(i, { type: e.target.value as QuestionType })} className={field} aria-label={`Question ${i + 1} type`}>
              <option value="nps">0-10 score (NPS)</option>
              <option value="rating">1-5 rating</option>
              <option value="choice">Multiple choice</option>
              <option value="text">Free text</option>
            </select>
            <input required maxLength={200} placeholder="Question" value={q.text} onChange={(e) => setQuestion(i, { text: e.target.value })} className={`${field} flex-1 min-w-[220px]`} aria-label={`Question ${i + 1}`} />
            {q.type === 'choice' && (
              <input required placeholder="Choices, comma separated" value={(q.choices ?? []).join(', ')}
                onChange={(e) => setQuestion(i, { choices: e.target.value.split(',').map((c) => c.trimStart()).slice(0, 8) })}
                className={`${field} w-full`} aria-label={`Question ${i + 1} choices`} />
            )}
            {questions.length > 1 && (
              <button type="button" onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))} className="p-2 text-forest-muted hover:text-red-600" aria-label={`Remove question ${i + 1}`}>
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ))}
        {questions.length < 3 && (
          <button type="button" onClick={() => setQuestions((qs) => [...qs, { id: `q${qs.length + 1}`, type: 'text', text: '' }])} className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1">
            <Plus className="w-3 h-3" /> Add question
          </button>
        )}
      </fieldset>

      <fieldset className="grid gap-3 sm:grid-cols-3 text-xs text-forest">
        <legend className="text-xs font-semibold text-forest mb-1">Who sees it, and when</legend>
        <label className="flex flex-col gap-1">Page (exact, or /blog/* for a section; blank for all)
          <input maxLength={300} placeholder="/pricing" value={targeting.path} onChange={(e) => setTarget('path', e.target.value)} className={field} />
        </label>
        <label className="flex flex-col gap-1">Device
          <select value={targeting.device} onChange={(e) => setTarget('device', e.target.value as Targeting['device'])} className={field}>
            <option value="any">Any</option><option value="desktop">Desktop</option><option value="mobile">Mobile</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">Show to this % of visitors
          <input type="number" min={1} max={100} value={targeting.sampleRate} onChange={(e) => setTarget('sampleRate', Math.min(100, Math.max(1, Number(e.target.value) || 1)))} className={field} />
        </label>
        <label className="flex flex-col gap-1">After seconds on the page
          <input type="number" min={0} max={600} value={targeting.delaySec} onChange={(e) => setTarget('delaySec', Math.min(600, Math.max(0, Number(e.target.value) || 0)))} className={field} />
        </label>
        <label className="flex flex-col gap-1">After scrolling this % of the page
          <input type="number" min={0} max={100} value={targeting.scrollPct} onChange={(e) => setTarget('scrollPct', Math.min(100, Math.max(0, Number(e.target.value) || 0)))} className={field} />
        </label>
        <label className="flex items-center gap-2 sm:pt-5">
          <input type="checkbox" checked={targeting.exitIntent} onChange={(e) => setTarget('exitIntent', e.target.checked)} />
          Only when the cursor leaves the page (exit intent)
        </label>
        <label className="flex flex-col gap-1 sm:col-span-3">Thank-you message
          <input maxLength={200} value={targeting.thankYou} onChange={(e) => setTarget('thankYou', e.target.value)} className={field} />
        </label>
      </fieldset>

      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button className="bg-forest text-white text-sm font-medium px-4 py-1.5 rounded-full">Create and launch</button>
        <button type="button" onClick={() => onDone()} className="text-sm text-forest-muted px-3">Cancel</button>
      </div>
    </form>
  );
}

function SurveyDetail({ projectId, survey: s, state, canEdit, onChange }: {
  projectId: string; survey: Survey; state: QueryState; canEdit: boolean; onChange: () => void;
}) {
  const report = useAsync<SurveyReport>(() => api.surveyReport(projectId, s.id, state.query), [projectId, s.id, state.signature]);
  const [error, setError] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try { await fn(); onChange(); } catch (err) { setError(err instanceof Error ? err.message : 'Failed'); }
  }

  return (
    <div className="space-y-6">
      <Panel
        title={<h3 className="font-semibold text-forest text-sm">{s.name}</h3>}
        action={canEdit && (
          <div className="flex items-center gap-3">
            {s.status === 'active'
              ? <button type="button" onClick={() => act(() => api.updateSurvey(projectId, s.id, { status: 'paused' }))} className="text-xs text-forest-muted hover:text-forest inline-flex items-center gap-1"><Pause className="w-3 h-3" /> Pause</button>
              : <button type="button" onClick={() => act(() => api.updateSurvey(projectId, s.id, { status: 'active' }))} className="text-xs text-forest-muted hover:text-forest inline-flex items-center gap-1"><Play className="w-3 h-3" /> Resume</button>}
            <button type="button" aria-label="Delete survey"
              onClick={() => { if (confirm('Delete this survey? Its responses stay in your events but the report goes with it.')) void act(() => api.deleteSurvey(projectId, s.id)); }}
              className="text-forest-muted hover:text-red-600"><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
        )}
      >
        {error && <p className="px-5 pt-3 text-xs text-red-600">{error}</p>}
        {report.error ? <ErrorNote message={report.error} onRetry={report.reload} /> : !report.data ? <Spinner /> : (
          <div className="p-5 grid gap-4 grid-cols-2 lg:grid-cols-4">
            <StatCard label="Shown" value={report.data.shown} hint="sessions" />
            <StatCard label="Answered" value={report.data.answered} accent />
            <StatCard label="Response rate" value={report.data.responseRate} suffix="%" />
            <StatCard label="Dismissed" value={report.data.dismissed} />
          </div>
        )}
      </Panel>
      {report.data?.questions.map((q) => <QuestionResult key={q.id} result={q} />)}
    </div>
  );
}

function QuestionResult({ result: q }: { result: ScaleResult | ChoiceResult | TextResult }) {
  const [, setParams] = useSearchParams();
  const openSession = (sessionId: string) => setParams((p) => {
    const next = new URLSearchParams(p);
    next.set('tab', 'sessions');
    next.set('session', sessionId);
    return next;
  });

  if (q.type === 'text') {
    return (
      <Panel title={q.text} action={<span className="text-xs text-forest-muted">{formatNumber(q.responses)} answers</span>}>
        {!q.answers.length ? <EmptyState title="No answers yet" /> : (
          <ul className="divide-y divide-meadow-100">
            {q.answers.map((a, i) => (
              <li key={i} className="px-5 py-3 text-sm">
                <p className="text-forest whitespace-pre-wrap break-words">{a.text}</p>
                <p className="mt-1 text-[11px] text-forest-muted flex flex-wrap gap-3">
                  <span>{new Date(a.at).toLocaleString()}</span>
                  {a.path && <span>on {a.path}</span>}
                  <button type="button" onClick={() => openSession(a.sessionId)} className="text-meadow-600 hover:text-forest font-medium">View session</button>
                </p>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    );
  }

  if (q.type === 'choice') {
    const max = Math.max(...q.choices.map((c) => c.responses), 0);
    return (
      <Panel title={q.text} action={<span className="text-xs text-forest-muted">{formatNumber(q.responses)} answers</span>}>
        {q.choices.map((c) => (
          <BarRow key={c.label} label={c.label} value={c.responses} max={max}
            secondary={q.responses ? `${Math.round((c.responses / q.responses) * 100)}%` : undefined} />
        ))}
      </Panel>
    );
  }

  const max = Math.max(...q.distribution, 0);
  const tone = (score: number) => (q.type !== 'nps' ? 'bg-meadow-500' : score <= 6 ? 'bg-red-400' : score <= 8 ? 'bg-amber-400' : 'bg-meadow-500');
  return (
    <Panel title={q.text} action={<span className="text-xs text-forest-muted">{formatNumber(q.responses)} answers</span>}>
      <div className="p-5 grid gap-6 md:grid-cols-[12rem_1fr]">
        <div>
          {q.type === 'nps' ? (
            <>
              <div className="text-xs font-medium uppercase tracking-wide text-forest-muted">NPS</div>
              <div className="text-4xl font-bold text-forest mt-1">{q.nps ?? '—'}</div>
              <p className="text-[11px] text-forest-muted mt-2">% promoters (9-10) minus % detractors (0-6). Ranges from -100 to 100.</p>
            </>
          ) : (
            <>
              <div className="text-xs font-medium uppercase tracking-wide text-forest-muted">Average</div>
              <div className="text-4xl font-bold text-forest mt-1">{q.average ?? '—'}<span className="text-base font-medium text-forest-muted"> / 5</span></div>
            </>
          )}
        </div>
        <div>
          <div className="flex items-end gap-1 h-28" role="img" aria-label={`Distribution of ${q.responses} answers`}>
            {q.distribution.map((count, i) => (
              <div key={i} className="flex-1 flex flex-col items-center justify-end h-full gap-1" title={`${i + q.min}: ${count}`}>
                <div className={`w-full rounded-t ${tone(i + q.min)}`} style={{ height: max ? `${Math.max((count / max) * 100, count ? 4 : 0)}%` : 0 }} />
                <span className="text-[10px] text-forest-muted tabular-nums">{i + q.min}</span>
              </div>
            ))}
          </div>
          {q.trend.length > 1 && (
            <div className="mt-4 text-xs text-forest-muted flex flex-wrap gap-x-4 gap-y-1">
              <span className="font-medium text-forest">By week:</span>
              {q.trend.map((w) => <span key={w.week}>{w.week}: <b className="text-forest">{w.score ?? '—'}</b> ({w.responses})</span>)}
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}
