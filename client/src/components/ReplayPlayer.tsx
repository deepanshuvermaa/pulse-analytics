import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import Player from 'rrweb-player';
import 'rrweb-player/dist/style.css';
import { api } from '../api';
import { ErrorNote, Spinner } from './ui';

/**
 * Full-width replay of one session. Loaded with React.lazy, so rrweb's player
 * only downloads when someone presses play.
 */
export default function ReplayPlayer({ projectId, sessionId, onClose }: { projectId: string; sessionId: string; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    // The player is a Svelte component; svelte's own types are not installed, so name the one method used.
    let player: { $destroy?: () => void } | null = null;
    let cancelled = false;
    const target = host.current;
    api.sessionReplay(projectId, sessionId)
      .then((data: { events: unknown[] }) => {
        if (cancelled || !target) return;
        if (data.events.length < 2) throw new Error('This recording is too short to play.');
        const width = Math.min(target.clientWidth, 1280);
        player = new Player({
          target,
          props: {
            events: data.events as never,
            width,
            height: Math.round(width * 0.56),
            autoPlay: true,
            skipInactive: true,
            showController: true,
          },
        }) as unknown as { $destroy?: () => void };
      })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the replay'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
      player?.$destroy?.();
      if (target) target.innerHTML = '';
    };
  }, [projectId, sessionId]);

  return (
    <div className="fixed inset-0 z-50 bg-forest/70 flex items-start justify-center overflow-y-auto p-4 sm:p-8" role="dialog" aria-modal="true" aria-label="Session replay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white rounded-2xl w-full max-w-6xl">
        <div className="flex items-center justify-between px-5 py-3 border-b border-meadow-100">
          <h3 className="font-semibold text-forest text-sm">Session replay</h3>
          <button ref={closeButton} type="button" onClick={onClose} aria-label="Close replay" className="text-forest-muted hover:text-forest"><X className="w-4 h-4" /></button>
        </div>
        {error && <ErrorNote message={error} />}
        {loading && <Spinner label="Loading recording…" />}
        <div ref={host} className="p-4 [&_.rr-player]:mx-auto" />
        <p className="px-5 pb-4 text-[11px] text-forest-muted">
          Form inputs are masked while recording, and anything marked data-pulse-block is never captured. Idle stretches are skipped.
        </p>
      </div>
    </div>
  );
}
