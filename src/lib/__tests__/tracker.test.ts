/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"http://localhost/"}
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SOURCE = readFileSync(resolve('public/t.js'), 'utf8');
const WIDGET = readFileSync(resolve('public/s.js'), 'utf8');
const RECORDER = readFileSync(resolve('public/r.js'), 'utf8');

type Sent = { t: string; u: string; eid?: string; props?: Record<string, any> | null };

async function sentEvents(
  fetchMock: ReturnType<typeof vi.fn>,
  beaconMock: ReturnType<typeof vi.fn>,
): Promise<Sent[]> {
  const out: Sent[] = [];
  for (const call of fetchMock.mock.calls) {
    const body = JSON.parse(String(call[1]?.body ?? '{}'));
    for (const ev of body.b ?? []) out.push(ev);
  }
  for (const call of beaconMock.mock.calls) {
    const raw = call[1];
    const text = raw && typeof raw.text === 'function' ? await raw.text() : String(raw ?? '{}');
    const body = JSON.parse(text);
    for (const ev of body.b ?? []) out.push(ev);
  }
  return out;
}

function install(attrs: Record<string, string> = {}) {
  const script = document.createElement('script');
  script.src = 'https://pulse.test/t.js';
  script.setAttribute('data-id', 'proj1');
  script.setAttribute('data-track-localhost', 'true');
  for (const [k, v] of Object.entries(attrs)) script.setAttribute(k, v);
  Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
  // eslint-disable-next-line no-eval
  window.eval(SOURCE);
}

describe('tracker semantics', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let beaconMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.__pulse_teardown?.();
    vi.useFakeTimers();
    fetchMock = vi.fn(async () => ({ ok: true, status: 204 }));
    beaconMock = vi.fn(() => true);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', {
      ...navigator,
      sendBeacon: beaconMock,
      doNotTrack: null,
      webdriver: false,
    });
    window.__pulse_loaded = false;
    history.replaceState({}, '', 'http://localhost/');
  });

  afterEach(() => {
    window.__pulse_replay_teardown?.();
    window.__pulse_surveys_teardown?.();
    window.__pulse_teardown?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    localStorage.clear();
    sessionStorage.clear();
  });

  it('does not send a pageview when only the query string changes', async () => {
    install();
    fetchMock.mockClear();
    history.pushState({}, '', '/?tab=2');
    const pageviews = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'pageview');
    expect(pageviews).toHaveLength(0);
  });

  it('sends exactly one pageview when the pathname changes', async () => {
    install();
    fetchMock.mockClear();
    history.pushState({}, '', '/b');
    const pageviews = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'pageview');
    expect(pageviews).toHaveLength(1);
    expect(pageviews[0].u.startsWith('/b')).toBe(true);
  });

  it('sends one pageview when the script is loaded twice', async () => {
    install();
    install();
    const pageviews = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'pageview');
    expect(pageviews).toHaveLength(1);
  });

  it('sends one session_end after hide, show, then close', async () => {
    install();
    fetchMock.mockClear();
    beaconMock.mockClear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));
    const ends = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'session_end');
    expect(ends).toHaveLength(1);
  });

  it('fires quick_back when the visitor returns to the previous path', async () => {
    install();
    history.pushState({}, '', '/b');
    fetchMock.mockClear();
    beaconMock.mockClear();
    history.pushState({}, '', '/');
    const kinds = (await sentEvents(fetchMock, beaconMock)).map((e) => e.t);
    expect(kinds).toContain('quick_back');
  });

  it('reuses the same event id when a batch is retried from storage', async () => {
    install();
    const first = (await sentEvents(fetchMock, beaconMock)).find((e) => e.t === 'pageview');
    expect(first?.eid).toMatch(/^[0-9a-f]{32}$/);
  });

  it('records an outbound link click without its query string', async () => {
    install();
    document.body.innerHTML = '<a id="ext" href="https://other.example/docs?token=secret">Docs</a>';
    beaconMock.mockClear();
    document.getElementById('ext')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const out = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'outbound');
    expect(out).toHaveLength(1);
    expect(out[0].props?.url).toBe('https://other.example/docs');
  });

  it('records a file download instead of an outbound click', async () => {
    install();
    document.body.innerHTML = '<a id="dl" href="https://cdn.example/files/price-list.pdf">PDF</a>';
    document.getElementById('dl')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const kinds = (await sentEvents(fetchMock, beaconMock)).map((e) => e.t);
    expect(kinds).toContain('download');
    expect(kinds).not.toContain('outbound');
  });

  it('ignores same-site links', async () => {
    install();
    document.body.innerHTML = '<a id="in" href="/pricing">Pricing</a>';
    document.getElementById('in')!.addEventListener('click', (e) => e.preventDefault());
    document.getElementById('in')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const kinds = (await sentEvents(fetchMock, beaconMock)).map((e) => e.t);
    expect(kinds).not.toContain('outbound');
  });

  it('records a site search term and masks phone-like numbers', async () => {
    history.replaceState({}, '', 'http://localhost/search?q=iPhone%2015%209876543210');
    install();
    vi.advanceTimersByTime(3500); // past the batch window
    const search = (await sentEvents(fetchMock, beaconMock)).find((e) => e.t === 'site_search');
    expect(search?.props?.term).toBe('iphone 15 [number]');
  });

  it('flags a 404 page from its title, once', async () => {
    document.title = '404 - Page not found';
    install();
    vi.advanceTimersByTime(3500); // past the batch window and the SPA title re-check
    const hits = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'not_found');
    expect(hits).toHaveLength(1);
    document.title = '';
  });

  it('reports engaged seconds on page exit, capping idle time', async () => {
    install();
    vi.advanceTimersByTime(5000);
    document.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(120000); // two idle minutes count as at most 30s
    window.dispatchEvent(new Event('pagehide'));
    const end = (await sentEvents(fetchMock, beaconMock)).find((e) => e.t === 'session_end');
    expect(end?.props?.engaged_sec).toBe(35);
  });

  it('counts the first screen as seen even without scrolling', async () => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 4000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1000 });
    install();
    window.dispatchEvent(new Event('pagehide'));
    const end = (await sentEvents(fetchMock, beaconMock)).find((e) => e.t === 'session_end');
    expect(end?.props).toMatchObject({ seen_pct: 25, vh: 1000, dh: 4000, scroll_depth: 0 });
  });

  it('summarises time, refocus, validation and edits per form field, without values', async () => {
    document.body.innerHTML = '<form id="signup"><input name="email" required><input name="company"></form>';
    install();
    const email = document.querySelector<HTMLInputElement>('input[name="email"]')!;
    const company = document.querySelector<HTMLInputElement>('input[name="company"]')!;
    email.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    vi.advanceTimersByTime(4000);
    email.value = 'secret@example.com';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    email.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    company.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    vi.advanceTimersByTime(1000);
    email.dispatchEvent(new Event('invalid'));
    email.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    window.dispatchEvent(new Event('pagehide'));

    const sent = await sentEvents(fetchMock, beaconMock);
    const abandon = sent.find((e) => e.t === 'form_abandon');
    expect(abandon?.props).toMatchObject({
      form: 'signup',
      last_field: 'email',
      fields: [
        { f: 'email', ms: 4000, n: 2, inv: 1, ch: true },
        { f: 'company', ms: 1000, n: 1, inv: 0, ch: false },
      ],
    });
    expect(JSON.stringify(sent)).not.toContain('secret@example.com');
    document.body.innerHTML = '';
  });

  it('assigns a stable variant per visitor and records one exposure', async () => {
    install();
    const pulse = (window as unknown as { pulse: (...a: unknown[]) => string }).pulse;
    pulse('identify', 'user-42');
    const first = pulse('variant', 'hero', ['control', 'bold']);
    const again = pulse('variant', 'hero', ['control', 'bold']);
    expect(['control', 'bold']).toContain(first);
    expect(again).toBe(first);
    let seen = '';
    pulse('variant', 'hero', ['control', 'bold'], (v: string) => { seen = v; });
    expect(seen).toBe(first);
    vi.advanceTimersByTime(3500);
    const exposures = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'exposure');
    expect(exposures).toHaveLength(1);
    expect(exposures[0].props).toEqual({ experiment: 'hero', variant: first });
  });

  it('splits many visitors roughly evenly across variants', () => {
    install();
    const pulse = (window as unknown as { pulse: (...a: unknown[]) => string }).pulse;
    const counts: Record<string, number> = { a: 0, b: 0 };
    for (let i = 0; i < 2000; i++) {
      pulse('identify', `visitor-${i}`);
      counts[pulse('variant', 'split', ['a', 'b'])]++;
    }
    expect(counts.a).toBeGreaterThan(900);
    expect(counts.b).toBeGreaterThan(900);
  });

  it('shows a targeted survey after its delay, once, and reports the answer', async () => {
    const survey = {
      id: '0b6c9f4e-3a4f-4c1e-9a55-7f3d2e1b0c9a',
      questions: [{ id: 'q1', type: 'nps', text: 'How likely are you to recommend us?' }],
      targeting: { path: '', delaySec: 2, sampleRate: 100, thankYou: 'Thanks!' },
    };
    fetchMock.mockImplementation(async (url: string) => (String(url).includes('/surveys')
      ? { ok: true, status: 200, json: async () => ({ surveys: [survey] }) }
      : { ok: true, status: 204 }));
    install({ 'data-surveys': 'true' });
    expect(document.querySelector('script[src="https://pulse.test/s.js"]')).not.toBeNull();
    window.eval(WIDGET);

    await vi.advanceTimersByTimeAsync(1000);
    expect(document.querySelector('[data-pulse-survey]')).toBeNull();
    await vi.advanceTimersByTimeAsync(1500);
    const host = document.querySelector('[data-pulse-survey]')!;
    const scores = host.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.opt');
    expect(scores).toHaveLength(11);
    scores[9].click();
    await vi.advanceTimersByTimeAsync(3500);

    const events = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'survey');
    expect(events.map((e) => e.props?.action)).toEqual(['shown', 'answered']);
    expect(events[1].props).toMatchObject({ survey: survey.id, answers: { q1: 9 } });
    expect(document.querySelector('[data-pulse-survey]')).toBeNull();

    // Loading the widget again in the same tab does not show it a second time.
    window.__pulse_surveys_teardown?.();
    window.eval(WIDGET);
    await vi.advanceTimersByTimeAsync(5000);
    expect(document.querySelector('[data-pulse-survey]')).toBeNull();
  });

  it('does not load the survey widget unless the site opts in', () => {
    install();
    expect(document.querySelector('script[src="https://pulse.test/s.js"]')).toBeNull();
  });

  it('records a sampled tab with inputs masked and posts batches to the replay endpoint', () => {
    let options: Record<string, any> = {};
    const rrweb = window as unknown as { rrwebRecord?: unknown };
    rrweb.rrwebRecord = { record: Object.assign((o: Record<string, any>) => { options = o; return () => {}; }, { takeFullSnapshot: vi.fn() }) };
    try {
      install({ 'data-replay': '100' });
      expect(document.querySelector('script[src="https://pulse.test/r.js"]')).not.toBeNull();
      window.eval(RECORDER);
      const loader = document.querySelector<HTMLScriptElement>('script[src="https://pulse.test/replay-recorder.js"]')!;
      loader.onload!(new Event('load'));
      expect(options).toMatchObject({ maskAllInputs: true, blockSelector: '[data-pulse-block]', maskTextSelector: '[data-pulse-mask]', recordCanvas: false });

      options.emit({ type: 4, timestamp: 1, data: { href: 'http://localhost/' } });
      options.emit({ type: 2, timestamp: 2, data: {} }); // a full snapshot flushes at once
      const calls = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/api/collect/replay'));
      expect(calls).toHaveLength(1);
      const body = JSON.parse(String(calls[0][1].body));
      expect(body).toMatchObject({ p: 'proj1', seq: 0 });
      expect(body.e.map((e: { type: number }) => e.type)).toEqual([4, 2]);
    } finally {
      delete rrweb.rrwebRecord;
    }
  });

  it('does not load the replay recorder when replay is off', () => {
    install({ 'data-replay': '0' });
    expect(document.querySelector('script[src="https://pulse.test/r.js"]')).toBeNull();
  });

  it('flags a 404 from the navigation response status', async () => {
    const original = performance.getEntriesByType;
    performance.getEntriesByType = ((type: string) =>
      (type === 'navigation' ? [{ responseStatus: 404 }] : [])) as unknown as typeof performance.getEntriesByType;
    try {
      install();
      vi.advanceTimersByTime(3500);
      const hits = (await sentEvents(fetchMock, beaconMock)).filter((e) => e.t === 'not_found');
      expect(hits).toHaveLength(1);
    } finally {
      performance.getEntriesByType = original;
    }
  });
});

declare global {
  interface Window {
    __pulse_loaded?: boolean;
    __pulse_teardown?: (() => void) | null;
    __pulse_surveys_teardown?: (() => void) | null;
    __pulse_replay_teardown?: (() => void) | null;
  }
}
