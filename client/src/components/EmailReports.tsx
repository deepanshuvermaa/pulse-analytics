import { useState } from 'react';
import { Mail } from 'lucide-react';
import { api } from '../api';
import { useAsync } from '../lib/useReport';
import { Panel } from './ui';

/** Subscribe yourself to a weekly or monthly email summary of this project. */
export default function EmailReports({ projectId }: { projectId: string }) {
  const sub = useAsync(() => api.getReportSubscription(projectId), [projectId]);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(frequency: 'off' | 'weekly' | 'monthly') {
    setBusy(true);
    setMessage(null);
    try {
      await api.setReportSubscription(projectId, frequency);
      sub.reload();
      setMessage({ tone: 'ok', text: frequency === 'off' ? 'Unsubscribed.' : `You will get a ${frequency} report starting with the next full ${frequency === 'weekly' ? 'week' : 'month'}.` });
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not save' });
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.sendTestReport(projectId);
      setMessage({ tone: 'ok', text: `Sent the latest report to ${r.to}.` });
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : 'Could not send' });
    } finally {
      setBusy(false);
    }
  }

  const frequency = sub.data?.frequency ?? 'off';
  const configured = sub.data?.mailConfigured !== false;

  return (
    <Panel title="Email reports">
      <div className="p-5 space-y-3">
        <p className="text-sm text-forest-muted">
          A summary of visitors, conversions and what changed, in your inbox every Monday or on the 1st of the month.
        </p>
        {!configured && (
          <p className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
            Email is not configured on this server yet. Set <code>SMTP_URL</code> (any mailbox, e.g. Gmail with an app password) or <code>RESEND_API_KEY</code>.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Report frequency">
          {(['off', 'weekly', 'monthly'] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={frequency === f}
              disabled={busy || sub.loading}
              onClick={() => change(f)}
              className={`text-sm px-4 py-1.5 rounded-full border ${frequency === f ? 'bg-forest text-white border-forest' : 'bg-white text-forest-muted border-meadow-200 hover:border-meadow-400'}`}
            >
              {f === 'off' ? 'Off' : f === 'weekly' ? 'Weekly' : 'Monthly'}
            </button>
          ))}
          <button type="button" onClick={test} disabled={busy || !configured}
            className="text-xs font-medium text-meadow-600 inline-flex items-center gap-1 ml-2 disabled:opacity-50">
            <Mail className="w-3.5 h-3.5" /> Send me one now
          </button>
        </div>
        {message && <p className={`text-xs ${message.tone === 'ok' ? 'text-meadow-700' : 'text-red-600'}`}>{message.text}</p>}
      </div>
    </Panel>
  );
}
