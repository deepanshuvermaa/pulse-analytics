/*!
 * Pulse Analytics tracker
 *
 * Deliberately readable. The previous build was hex-obfuscated, which fooled no
 * ad-blocker, made every customer bug report unactionable, and looked like
 * malware to anyone reviewing what they were putting on their site.
 *
 * Install:
 *   <script defer src="https://your-host/t.js" data-id="PROJECT_ID"></script>
 *
 * Optional attributes:
 *   data-identity="persistent"  keep a durable id in localStorage (needs consent)
 *   data-autocapture="false"    stop recording clicks on interactive elements
 *   data-track-localhost="true" collect from localhost during development
 *   data-exclude="/admin/*,/preview/*"
 *   data-api="https://analytics.yoursite.com"   custom collector origin (CNAME proxy)
 *   data-track-query="true"     count query-string changes as pageviews
 *   data-capture-text="true"    include clicked text (off by default; can leak PII)
 *   data-outbound="false"       stop recording clicks on links to other sites
 *   data-downloads="false"      stop recording file downloads
 *   data-search-params="q,s"    query params that hold a site-search term (default q,s,search,query,keyword)
 *   data-surveys="true"         load the survey widget (s.js) and show surveys set up in the dashboard
 *   data-replay="10"            record session replays for this percent of tabs (r.js; inputs always masked)
 *   data-replay-mask="all"      with data-replay, also mask all page text in recordings
 *
 * API:
 *   pulse('event', 'signup_completed', { plan: 'pro' })
 *   pulse('identify', 'user_123')
 *   pulse('pageview')
 *   pulse('404')                mark the current page as not found
 *   pulse('variant', 'hero-copy', ['control', 'bold'])   A/B variant for this visitor
 *   pulse('survey', surveyId, 'answered', { q1: 9 })     used by the survey widget
 *   pulse('opt_out') / pulse('opt_in')
 */
(function (window, document) {
  'use strict';

  if (window.__pulse_loaded) return;
  window.__pulse_loaded = true;

  var script = document.currentScript;
  if (!script) return;

  var PROJECT_ID = script.getAttribute('data-id');
  if (!PROJECT_ID) return;

  var SCRIPT_ORIGIN = script.src.replace(/\/t\.js.*$/, '');
  var API = (script.getAttribute('data-api') || SCRIPT_ORIGIN) + '/api/collect';
  var SURVEYS = script.getAttribute('data-surveys') === 'true';
  var replayAttr = script.getAttribute('data-replay');
  var REPLAY_RATE = replayAttr === 'true' ? 100 : Math.min(100, Math.max(0, Number(replayAttr) || 0));
  var PERSISTENT = script.getAttribute('data-identity') === 'persistent';
  var AUTOCAPTURE = script.getAttribute('data-autocapture') !== 'false';
  var TRACK_LOCALHOST = script.getAttribute('data-track-localhost') === 'true';
  var TRACK_QUERY = script.getAttribute('data-track-query') === 'true';
  var CAPTURE_TEXT = script.getAttribute('data-capture-text') === 'true';
  var EXCLUDES = (script.getAttribute('data-exclude') || '').split(',')
    .map(function (s) { return s.trim(); }).filter(Boolean);
  var TRACK_OUTBOUND = script.getAttribute('data-outbound') !== 'false';
  var TRACK_DOWNLOADS = script.getAttribute('data-downloads') !== 'false';
  var SEARCH_PARAMS = (script.getAttribute('data-search-params') || 'q,s,search,query,keyword').split(',')
    .map(function (s) { return s.trim(); }).filter(Boolean);
  var DOWNLOAD_EXT = /\.(pdf|xlsx?|docx?|pptx?|pps|txt|rtf|csv|odt|ods|epub|key|exe|msi|dmg|pkg|apk|deb|rpm|iso|7z|rar|gz|tgz|zip|avi|mov|mp4|mpeg|wmv|webm|mp3|wav|wma|midi)$/i;
  var IDLE_MS = 30000;

  var OPT_OUT_KEY = '_pulse_opt_out';
  var DURABLE_KEY = '_pulse_did';
  var TAB_KEY = '_pulse_tab';
  var REPLAY_KEY = '_pulse_rp';
  var RETRY_KEY = '_pulse_retry';

  // ── Guards ────────────────────────────────────────────────
  var host = location.hostname;
  var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '' || host.indexOf('.local') > -1;
  if (isLocal && !TRACK_LOCALHOST) return;
  if (navigator.doNotTrack === '1' || window.doNotTrack === '1') return;
  if (navigator.webdriver) return;

  function optedOut() {
    try { return localStorage.getItem(OPT_OUT_KEY) === '1'; } catch (e) { return false; }
  }

  function excluded(path) {
    for (var i = 0; i < EXCLUDES.length; i++) {
      var p = EXCLUDES[i];
      if (p.charAt(p.length - 1) === '*') {
        if (path.indexOf(p.slice(0, -1)) === 0) return true;
      } else if (path === p) return true;
    }
    return false;
  }

  // ── State ─────────────────────────────────────────────────
  var userId = null;
  var currentPath = pageKey();
  var pageStart = Date.now();
  var maxScroll = 0;
  var maxSeen = 0;
  var lastPath = null;
  var lastPathAt = 0;
  var pageEnded = false;
  var queue = [];
  var flushTimer = null;
  var engagedMs = 0;
  var lastActive = Date.now();
  var isHidden = document.visibilityState === 'hidden';
  var notFoundSent = false;

  function pageKey() {
    return TRACK_QUERY ? (location.pathname + location.search) : location.pathname;
  }

  function newEventId() {
    var bytes = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    var hex = '';
    for (var j = 0; j < bytes.length; j++) hex += (bytes[j] + 256).toString(16).slice(1);
    return hex;
  }

  // Search terms keep their digits ("iphone 15"), but not emails or phone-like runs.
  function redactTerm(text) {
    return String(text || '')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\d{6,}/g, '[number]');
  }

  function redact(text) {
    return String(text || '')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\d/g, '#');
  }

  function durableId() {
    if (!PERSISTENT) return null;
    try {
      var id = localStorage.getItem(DURABLE_KEY);
      if (!id) {
        id = 'd' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        localStorage.setItem(DURABLE_KEY, id);
      }
      return id;
    } catch (e) { return null; }
  }

  // ── Transport ─────────────────────────────────────────────
  // Events are batched over a short window and retried from localStorage, so a
  // transient network failure no longer silently drops data.

  function envelope(batch) {
    return JSON.stringify({
      p: PROJECT_ID,
      d: durableId(),
      uid: userId,
      w: !!navigator.webdriver,
      b: batch
    });
  }

  function persistRetry(batch) {
    try {
      var stored = JSON.parse(localStorage.getItem(RETRY_KEY) || '[]');
      localStorage.setItem(RETRY_KEY, JSON.stringify(stored.concat(batch).slice(-50)));
    } catch (e) { /* storage full or blocked — drop */ }
  }

  function send(batch, useBeacon) {
    if (!batch.length) return;
    var body = envelope(batch);

    // On page hide, fetch can be cancelled; sendBeacon survives the unload.
    if (useBeacon && navigator.sendBeacon) {
      var ok = navigator.sendBeacon(API, new Blob([body], { type: 'text/plain' }));
      if (!ok) persistRetry(batch);
      return;
    }

    fetch(API, {
      method: 'POST',
      body: body,
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      credentials: 'omit',
      mode: 'cors'
    }).then(function (res) {
      if (!res.ok && res.status !== 429) persistRetry(batch);
    }).catch(function () {
      persistRetry(batch);
    });
  }

  function flush(useBeacon) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (!queue.length) return;
    var batch = queue.splice(0, queue.length);
    send(batch, useBeacon);
  }

  function flushRetries() {
    try {
      var stored = JSON.parse(localStorage.getItem(RETRY_KEY) || '[]');
      if (!stored.length) return;
      localStorage.removeItem(RETRY_KEY);
      send(stored, false);
    } catch (e) { /* ignore */ }
  }

  function track(type, props, name) {
    if (optedOut()) return;
    var path = location.pathname + location.search;
    if (excluded(location.pathname)) return;

    queue.push({
      t: type,
      n: name || null,
      u: path,
      r: document.referrer || null,
      ts: new Date().toISOString(),
      eid: newEventId(),
      props: props || null
    });

    // Pageviews go out immediately so the live view is actually live;
    // everything else batches.
    if (type === 'pageview' || queue.length >= 20) flush(false);
    else if (!flushTimer) flushTimer = setTimeout(function () { flush(false); }, 3000);
  }

  // ── Page lifecycle ────────────────────────────────────────

  function utmParams() {
    var params = new URLSearchParams(location.search);
    var keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'];
    var out = null;
    for (var i = 0; i < keys.length; i++) {
      var v = params.get(keys[i]);
      if (v) { out = out || {}; out[keys[i]] = v; }
    }
    return out;
  }

  function pageview() {
    var now = Date.now();
    var path = pageKey();

    // Quick-back / pogosticking: they went somewhere, came straight back.
    // lastPath is the page before the one we just left, captured before overwrite.
    if (lastPath && lastPath === path && now - lastPathAt < 10000) {
      track('quick_back', { from: currentPath, seconds: Math.round((now - lastPathAt) / 1000) });
    }

    pageStart = now;
    maxScroll = 0;
    maxSeen = 0;
    currentPath = path;
    pageEnded = false;
    engagedMs = 0;
    lastActive = now;
    notFoundSent = false;
    track('pageview', utmParams());

    var search = searchTerm();
    if (search) track('site_search', search);
    // SPA routers often set the title after the route change.
    checkNotFound();
    setTimeout(function () { if (pageKey() === path) checkNotFound(); }, 600);
  }

  // ── Engaged time ──────────────────────────────────────────
  // Foreground time with an idle cap: a tab left open behind others is not reading.

  function tickEngaged() {
    var now = Date.now();
    if (!isHidden) engagedMs += Math.min(now - lastActive, IDLE_MS);
    lastActive = now;
  }

  function onActivity() {
    if (Date.now() - lastActive > 1000) tickEngaged();
  }

  // ── Site search and 404s ──────────────────────────────────

  function searchTerm() {
    try {
      var params = new URLSearchParams(location.search);
      for (var i = 0; i < SEARCH_PARAMS.length; i++) {
        var v = params.get(SEARCH_PARAMS[i]);
        if (v && v.trim()) return { term: redactTerm(v.trim().toLowerCase()).slice(0, 100), param: SEARCH_PARAMS[i] };
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  // The HTTP status of the page load itself, where the browser exposes it
  // (Chrome/Edge 109+, Firefox 129+). Cleared on the first SPA route change.
  var navStatus = (function () {
    try {
      var nav = performance.getEntriesByType('navigation')[0];
      return (nav && nav.responseStatus) || 0;
    } catch (e) { return 0; }
  })();

  function looksNotFound() {
    if (navStatus === 404) return true;
    if (document.querySelector && document.querySelector('meta[name="pulse-404"]')) return true;
    return /(^|\D)404(\D|$)|page not found|^not found/i.test(document.title || '');
  }

  function checkNotFound(force) {
    if (notFoundSent || !(force || looksNotFound())) return;
    notFoundSent = true;
    track('not_found', null);
  }

  // ── Outbound links and downloads ──────────────────────────

  function trackLink(target) {
    var a = target && target.closest ? target.closest('a[href]') : null;
    if (!a) return;
    var url;
    try { url = new URL(a.href, location.href); } catch (e) { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    // Query strings are dropped: they carry tokens and emails as often as not.
    var clean = url.origin + url.pathname;
    if (TRACK_DOWNLOADS && (a.hasAttribute('download') || DOWNLOAD_EXT.test(url.pathname))) {
      track('download', { url: clean });
      flush(true);
    } else if (TRACK_OUTBOUND && url.hostname !== location.hostname) {
      track('outbound', { url: clean });
      flush(true);
    }
  }

  function onAuxClick(event) {
    if (event.button === 1) trackLink(event.target);
  }

  function endPage(useBeacon, abandoning) {
    if (pageEnded) {
      flush(useBeacon !== false);
      return;
    }
    pageEnded = true;
    if (abandoning && formState.started && !formState.submitted) reportFormAbandon();
    tickEngaged();
    measureSeen();

    track('session_end', {
      duration: Math.round((Date.now() - pageStart) / 1000),
      engaged_sec: Math.round(engagedMs / 1000),
      scroll_depth: maxScroll,
      // Share of the page that was on screen at some point, so a visitor who
      // never scrolled still "saw" the first screen. Feeds the scroll map.
      seen_pct: maxSeen,
      vh: window.innerHeight,
      dh: document.documentElement.scrollHeight,
      path: currentPath
    });
    flush(useBeacon !== false);
  }

  function onRouteChange() {
    var path = pageKey();
    if (path === currentPath) return;

    var leaving = currentPath;
    endPage(false, false);
    navStatus = 0;
    lastPathAt = Date.now();
    resetFormState();
    pageview();
    // Keep the page we left so the next hop can detect a quick return to it.
    lastPath = leaving;
  }

  // ── Scroll depth ──────────────────────────────────────────
  var scrollScheduled = false;
  function onScroll() {
    if (scrollScheduled) return;
    scrollScheduled = true;
    requestAnimationFrame(function () {
      scrollScheduled = false;
      measureSeen();
      var scrollable = document.documentElement.scrollHeight - window.innerHeight;
      if (scrollable <= 0) { maxScroll = 100; return; }
      var pct = Math.round((window.scrollY / scrollable) * 100);
      if (pct > maxScroll) maxScroll = Math.min(pct, 100);
    });
  }

  function measureSeen() {
    var height = document.documentElement.scrollHeight;
    if (!height) return;
    var pct = Math.round(((window.scrollY + window.innerHeight) / height) * 100);
    if (pct > maxSeen) maxSeen = Math.min(pct, 100);
  }

  // ── Click handling: autocapture, rage clicks, dead clicks ─

  var INTERACTIVE = 'a,button,input,select,textarea,label,summary,[role="button"],[role="link"],[role="tab"],[onclick],[data-track]';

  function describe(el) {
    var out = { tag: el.tagName };
    if (CAPTURE_TEXT) {
      var text = redact((el.textContent || '').trim().replace(/\s+/g, ' ')).slice(0, 60);
      if (text) out.text = text;
    }
    if (el.id) out.id = el.id;
    if (el.getAttribute('href')) out.href = el.getAttribute('href').slice(0, 300);
    if (el.dataset && el.dataset.track) out.label = el.dataset.track;
    var cls = (el.getAttribute('class') || '').trim().split(/\s+/).slice(0, 3).join(' ');
    if (cls) out.classes = cls;
    out.selector = selectorFor(el);
    return out;
  }

  // A stable-enough selector so goals can be defined retroactively.
  function selectorFor(el) {
    if (el.id) return '#' + el.id;
    var parts = [];
    var node = el;
    for (var depth = 0; node && node.nodeType === 1 && depth < 4; depth++) {
      var part = node.tagName.toLowerCase();
      if (node.getAttribute && node.getAttribute('data-track')) {
        part += '[data-track="' + node.getAttribute('data-track') + '"]';
        parts.unshift(part);
        break;
      }
      var parent = node.parentElement;
      if (parent) {
        var siblings = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === node.tagName; });
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ').slice(0, 200);
  }

  var recentClicks = [];

  function onClick(event) {
    var target = event.target;
    if (!target || target.nodeType !== 1) return;

    detectRageClick(event);
    trackLink(target);

    var interactive = target.closest ? target.closest(INTERACTIVE) : null;

    if (interactive) {
      if (AUTOCAPTURE) {
        var props = describe(interactive);
        // Coordinates relative to the viewport and document — enough to
        // reconstruct a heatmap without storing the DOM tree.
        props.vx = Math.round(event.clientX || 0);
        props.vy = Math.round(event.clientY || 0);
        var docEl = document.documentElement;
        props.dx = Math.round(((event.clientX || 0) + window.scrollX) || 0);
        props.dy = Math.round(((event.clientY || 0) + window.scrollY) || 0);
        props.vw = docEl.clientWidth || window.innerWidth;
        props.vh = docEl.clientHeight || window.innerHeight;
        props.dw = Math.max(docEl.scrollWidth || 0, document.body ? document.body.scrollWidth : 0, props.vw);
        props.dh = Math.max(docEl.scrollHeight || 0, document.body ? document.body.scrollHeight : 0, props.vh);
        track('click', props);
      }
    } else {
      detectDeadClick(event, target);
    }
  }

  function detectRageClick(event) {
    var now = Date.now();
    recentClicks.push({ x: event.clientX, y: event.clientY, t: now });
    recentClicks = recentClicks.filter(function (c) { return now - c.t < 1000; });

    if (recentClicks.length < 3) return;
    var first = recentClicks[0];
    var clustered = recentClicks.every(function (c) {
      return Math.abs(c.x - first.x) < 30 && Math.abs(c.y - first.y) < 30;
    });
    if (!clustered) return;
    try {
      if (window.getSelection && String(window.getSelection()) !== '') return;
    } catch (e) { /* ignore */ }
    var rageTarget = event.target;
    if (rageTarget && rageTarget.closest && !rageTarget.closest(INTERACTIVE)) return;

    track('rage_click', {
      x: first.x, y: first.y,
      count: recentClicks.length,
      selector: selectorFor(event.target)
    });
    recentClicks = [];
  }

  /**
   * A dead click is a click on something non-interactive that produced no
   * reaction — no DOM change, no navigation, no network call. That is a user
   * expecting something to be clickable when it is not.
   */
  function looksClickable(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = (el.tagName || '').toLowerCase();
    if (tag === 'a' || tag === 'button') return true;
    var role = el.getAttribute && el.getAttribute('role');
    if (role === 'button' || role === 'link') return true;
    try {
      var cursor = window.getComputedStyle ? window.getComputedStyle(el).cursor : '';
      if (cursor === 'pointer') return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function detectDeadClick(event, target) {
    if (!looksClickable(target) && !(target.closest && looksClickable(target.closest('a,button,[role="button"]')))) return;
    var pathBefore = location.pathname + location.search;
    var mutated = false;

    var observer;
    try {
      observer = new MutationObserver(function () { mutated = true; });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    } catch (e) { return; }

    setTimeout(function () {
      observer.disconnect();
      var navigated = (location.pathname + location.search) !== pathBefore;
      if (mutated || navigated) return;
      track('dead_click', {
        x: event.clientX,
        y: event.clientY,
        selector: selectorFor(target),
        text: CAPTURE_TEXT ? redact((target.textContent || '').trim()).slice(0, 60) : undefined
      });
    }, 1000);
  }

  // ── Forms ─────────────────────────────────────────────────
  // Which field they were on when they gave up is the actionable part. Per
  // field we keep focus time, refocus count, validation failures and whether
  // it was edited. Field names only: values never leave the page.

  var MAX_FIELDS = 30;
  var formState;

  function resetFormState() {
    formState = {
      started: false, submitted: false, name: null, lastField: null, fieldCount: 0,
      fields: {}, order: [], current: null, focusAt: 0
    };
  }
  resetFormState();

  function fieldStats(name) {
    var f = formState.fields[name];
    if (!f) {
      if (formState.order.length >= MAX_FIELDS) return null;
      f = formState.fields[name] = { ms: 0, n: 0, inv: 0, ch: false };
      formState.order.push(name);
    }
    return f;
  }

  function closeField() {
    if (!formState.current) return;
    var f = formState.fields[formState.current];
    if (f) f.ms += Math.min(Date.now() - formState.focusAt, 10 * 60 * 1000);
    formState.current = null;
  }

  function fieldSummary() {
    closeField();
    return formState.order.map(function (name) {
      var f = formState.fields[name];
      return { f: name, ms: f.ms, n: f.n, inv: f.inv, ch: f.ch };
    });
  }

  function isFormField(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return false;
    return el.type !== 'hidden' && el.type !== 'submit' && el.type !== 'button';
  }

  function fieldName(el) {
    return el.getAttribute('name') || el.getAttribute('id') || el.getAttribute('placeholder') || el.type || 'unnamed';
  }

  function formLabel(form) {
    if (!form || !form.getAttribute) return '(no form)';
    return form.getAttribute('name') || form.getAttribute('id') || form.getAttribute('action') || '(unnamed form)';
  }

  function formNameOf(el) {
    return formLabel(el.form || (el.closest ? el.closest('form') : null));
  }

  function onFocusIn(event) {
    var el = event.target;
    if (!isFormField(el)) return;

    if (!formState.started) {
      formState.started = true;
      formState.name = formNameOf(el);
      track('form_start', { form: formState.name, first_field: fieldName(el) });
    }
    var name = fieldName(el);
    closeField();
    var f = fieldStats(name);
    if (f) {
      f.n++;
      formState.current = name;
      formState.focusAt = Date.now();
    }
    formState.lastField = name;
    formState.fieldCount++;
  }

  function onFocusOut(event) {
    if (isFormField(event.target) && formState.current === fieldName(event.target)) closeField();
  }

  function onFieldInput(event) {
    if (!isFormField(event.target)) return;
    var f = formState.fields[fieldName(event.target)];
    if (f) f.ch = true;
  }

  // `invalid` does not bubble, so it is caught in the capture phase.
  function onInvalid(event) {
    if (!isFormField(event.target)) return;
    var f = fieldStats(fieldName(event.target));
    if (f) f.inv++;
  }

  function onSubmit(event) {
    formState.submitted = true;
    track('form_submit', {
      form: formLabel(event.target),
      fields_touched: formState.fieldCount,
      fields: fieldSummary()
    });
  }

  function reportFormAbandon() {
    track('form_abandon', {
      form: formState.name,
      last_field: formState.lastField,
      fields_touched: formState.fieldCount,
      fields: fieldSummary()
    });
    formState.started = false;
  }

  // ── Errors ────────────────────────────────────────────────

  function onError(event) {
    track('js_error', {
      message: String(event.message || 'Unknown error').slice(0, 500),
      source: String(event.filename || '').slice(0, 300),
      line: event.lineno || null,
      column: event.colno || null,
      stack: event.error && event.error.stack ? String(event.error.stack).slice(0, 2000) : null
    });
  }

  function onRejection(event) {
    var reason = event.reason;
    track('js_error', {
      message: ('Unhandled rejection: ' + (reason && reason.message ? reason.message : String(reason))).slice(0, 500),
      source: null,
      line: null,
      column: null,
      stack: reason && reason.stack ? String(reason.stack).slice(0, 2000) : null
    });
  }

  // ── Core Web Vitals ───────────────────────────────────────
  // performance.timing is deprecated and measures the wrong things. These are
  // the metrics Google actually grades, reported once on page hide.

  var vitals = {};

  function observe(type, handler, opts) {
    try {
      var po = new PerformanceObserver(function (list) { list.getEntries().forEach(handler); });
      po.observe(Object.assign({ type: type, buffered: true }, opts || {}));
      return po;
    } catch (e) { return null; }
  }

  function collectVitals() {
    observe('largest-contentful-paint', function (entry) {
      vitals.lcp = Math.round(entry.startTime);
    });

    observe('paint', function (entry) {
      if (entry.name === 'first-contentful-paint') vitals.fcp = Math.round(entry.startTime);
    });

    var clsValue = 0;
    observe('layout-shift', function (entry) {
      if (!entry.hadRecentInput) {
        clsValue += entry.value;
        vitals.cls = Math.round(clsValue * 1000) / 1000;
      }
    });

    // INP approximated by the worst interaction latency observed.
    observe('event', function (entry) {
      var duration = entry.duration;
      if (duration > (vitals.inp || 0)) vitals.inp = Math.round(duration);
    }, { durationThreshold: 40 });

    try {
      var nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        vitals.ttfb = Math.round(nav.responseStart);
        vitals.dom_ready = Math.round(nav.domContentLoadedEventEnd);
        vitals.load_time = Math.round(nav.loadEventEnd || nav.duration);
      }
    } catch (e) { /* ignore */ }
  }

  var vitalsSent = false;
  function reportVitals() {
    if (vitalsSent) return;
    if (!Object.keys(vitals).length) return;
    vitalsSent = true;
    track('performance', vitals);
  }

  // ── Experiments ───────────────────────────────────────────
  // pulse('variant', key, variants) returns this visitor's variant and records
  // one exposure per page load. Assignment is a hash, so the same visitor always
  // gets the same variant: keyed on the identify() id, else the durable id
  // (persistent mode), else a per-tab id (cookieless mode: stable per tab only).

  var exposed = {};

  function hashString(text) {
    var h = 0x811c9dc5; // FNV-1a
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    // FNV's low bits are just the parity of the input; `% variants` reads exactly
    // those, so mix with the murmur3 finaliser before using them.
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  function assignmentUnit() {
    if (userId) return 'u:' + userId;
    var durable = durableId();
    if (durable) return durable;
    try {
      var tab = sessionStorage.getItem(TAB_KEY);
      if (!tab) {
        tab = 't' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        sessionStorage.setItem(TAB_KEY, tab);
      }
      return tab;
    } catch (e) {
      // No storage: random per page load is inconsistent but never biased.
      return 'r' + Math.random();
    }
  }

  function variant(key, variants, callback) {
    var list = (variants && variants.length ? variants : ['control', 'test']).slice(0, 4).map(String);
    key = String(key || '').slice(0, 64);
    var chosen = key ? list[hashString(assignmentUnit() + ':' + key) % list.length] : list[0];
    if (key && !exposed[key]) {
      exposed[key] = true;
      track('exposure', { experiment: key, variant: chosen });
    }
    if (typeof callback === 'function') {
      try { callback(chosen); } catch (e) { /* the site's callback is not our failure */ }
    }
    return chosen;
  }

  // ── Public API ────────────────────────────────────────────

  function pulse(command) {
    var args = Array.prototype.slice.call(arguments, 1);

    switch (command) {
      case 'variant':
        return variant(args[0], args[1], args[2]);
      case 'event':
        track('custom', args[1] || null, args[0]);
        break;
      case 'identify':
        userId = args[0] ? String(args[0]).slice(0, 120) : null;
        if (userId) track('identify', args[1] || null);
        break;
      case 'pageview':
        pageview();
        break;
      case '404':
        checkNotFound(true);
        break;
      case 'opt_out':
        try { localStorage.setItem(OPT_OUT_KEY, '1'); } catch (e) { /* ignore */ }
        break;
      case 'opt_in':
        try { localStorage.removeItem(OPT_OUT_KEY); } catch (e) { /* ignore */ }
        break;
      case 'survey':
        track('survey', { survey: String(args[0] || ''), action: args[1], answers: args[2] || undefined });
        flush(false);
        break;
      case 'flush':
        flush(false);
        break;
      default:
        break;
    }
  }

  // Drain anything the page queued via the async stub before this file loaded.
  var pending = (window.pulse && window.pulse.q) || [];
  window.pulse = pulse;
  var pendingHadPageview = false;
  for (var i = 0; i < pending.length; i++) {
    if (pending[i] && pending[i][0] === 'pageview') pendingHadPageview = true;
    pulse.apply(null, pending[i]);
  }

  function onVisibility() {
    // Hidden only flushes; session_end waits for pagehide so a tab switch is not a new session.
    if (document.visibilityState === 'hidden') {
      tickEngaged();
      isHidden = true;
      reportVitals();
      flush(true);
    } else {
      isHidden = false;
      lastActive = Date.now();
    }
  }
  function onHide() { reportVitals(); endPage(true, true); }
  function onHash() { if (TRACK_QUERY) onRouteChange(); }

  // ── Wiring ────────────────────────────────────────────────

  collectVitals();
  flushRetries();
  if (!pendingHadPageview) pageview();

  // The survey widget is a separate file so sites without surveys never pay for it.
  if (SURVEYS && !optedOut()) {
    window.__pulse_survey_config = { api: API, id: PROJECT_ID, persistent: PERSISTENT };
    var widget = document.createElement('script');
    widget.src = SCRIPT_ORIGIN + '/s.js';
    widget.async = true;
    (document.head || document.documentElement).appendChild(widget);
  }

  // Session replay: sampled once per tab, so a recording is never cut off by a reload.
  function replaySampled() {
    if (!REPLAY_RATE) return false;
    try {
      var decided = sessionStorage.getItem(REPLAY_KEY);
      if (decided === null) {
        decided = Math.random() * 100 < REPLAY_RATE ? '1' : '0';
        sessionStorage.setItem(REPLAY_KEY, decided);
      }
      return decided === '1';
    } catch (e) { return false; }
  }

  if (replaySampled() && !optedOut()) {
    window.__pulse_replay_config = {
      api: API,
      origin: SCRIPT_ORIGIN,
      id: PROJECT_ID,
      maskText: script.getAttribute('data-replay-mask') === 'all',
      identity: function () { return { d: durableId(), uid: userId }; },
      optedOut: optedOut,
      excluded: function () { return excluded(location.pathname); }
    };
    var recorder = document.createElement('script');
    recorder.src = SCRIPT_ORIGIN + '/r.js';
    recorder.async = true;
    (document.head || document.documentElement).appendChild(recorder);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('scroll', onActivity, { passive: true });
  document.addEventListener('mousemove', onActivity, { passive: true });
  document.addEventListener('keydown', onActivity, true);
  document.addEventListener('touchstart', onActivity, { passive: true });
  document.addEventListener('click', onClick, true);
  document.addEventListener('auxclick', onAuxClick, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('input', onFieldInput, true);
  document.addEventListener('change', onFieldInput, true);
  document.addEventListener('invalid', onInvalid, true);
  document.addEventListener('submit', onSubmit, true);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  document.addEventListener('visibilitychange', onVisibility);
  // pagehide is the reliable unload signal on iOS Safari, where beforeunload never fires.
  window.addEventListener('pagehide', onHide);

  // SPA route changes. Query-string and hash changes are ignored unless opted in.
  var pushState = history.pushState;
  history.pushState = function () { pushState.apply(this, arguments); onRouteChange(); };
  var replaceState = history.replaceState;
  history.replaceState = function () {
    replaceState.apply(this, arguments);
    if (pageKey() !== currentPath) onRouteChange();
  };
  window.addEventListener('popstate', onRouteChange);
  window.addEventListener('hashchange', onHash);

  // Lets tests (and a rare remount) drop listeners instead of stacking a second tracker.
  window.__pulse_teardown = function () {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('scroll', onActivity);
    document.removeEventListener('mousemove', onActivity);
    document.removeEventListener('keydown', onActivity, true);
    document.removeEventListener('touchstart', onActivity);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('auxclick', onAuxClick, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('input', onFieldInput, true);
    document.removeEventListener('change', onFieldInput, true);
    document.removeEventListener('invalid', onInvalid, true);
    document.removeEventListener('submit', onSubmit, true);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('popstate', onRouteChange);
    window.removeEventListener('hashchange', onHash);
    history.pushState = pushState;
    history.replaceState = replaceState;
    window.__pulse_loaded = false;
    window.__pulse_teardown = null;
  };
})(window, document);
