/*!
 * Pulse session replay
 *
 * Loaded by t.js only on sites that set data-replay="<percent>", and only for
 * the sampled share of tabs. Records the page with rrweb and posts batches to
 * /api/collect/replay, where they are attached to the visitor's open session.
 *
 * Privacy defaults:
 *   - every input value is masked (typed text never leaves the browser)
 *   - elements with data-pulse-block are not recorded at all (drawn as a box)
 *   - text inside data-pulse-mask is replaced with asterisks;
 *     data-replay-mask="all" on the script tag masks all page text
 *   - no canvas, fonts or images are copied; images load from your site on playback
 */
(function (window, document) {
  'use strict';

  var config = window.__pulse_replay_config;
  if (!config || window.__pulse_replay_loaded) return;
  window.__pulse_replay_loaded = true;

  var FLUSH_MS = 5000;
  var FLUSH_EVENTS = 300;
  var BEACON_LIMIT = 60000; // sendBeacon and keepalive fetch cap bodies near 64 KB
  var MAX_RECORDING_MS = 60 * 60 * 1000;
  var SEQ_KEY = '_pulse_rp_seq';
  var FULL_SNAPSHOT = 2;

  var record = null;
  var stopRecording = null;
  var buffer = [];
  var seq = 0;
  var timer = null;
  var stopped = false;
  var started = Date.now();
  try { seq = Number(sessionStorage.getItem(SEQ_KEY)) || 0; } catch (e) { /* storage blocked */ }

  function stop() {
    stopped = true;
    if (stopRecording) {
      try { stopRecording(); } catch (e) { /* already stopped */ }
      stopRecording = null;
    }
    if (timer) { clearInterval(timer); timer = null; }
  }

  function send(unloading) {
    if (!buffer.length) return;
    if (config.optedOut()) { buffer = []; stop(); return; }
    var who = config.identity();
    var body = JSON.stringify({ p: config.id, d: who.d || null, uid: who.uid || null, seq: seq++, e: buffer });
    buffer = [];
    try { sessionStorage.setItem(SEQ_KEY, String(seq)); } catch (e) { /* ignore */ }

    var url = config.api + '/replay';
    if (unloading && body.length < BEACON_LIMIT && navigator.sendBeacon) {
      try {
        if (navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }))) return;
      } catch (e) { /* fall through to fetch */ }
    }
    fetch(url, {
      method: 'POST',
      body: body,
      headers: { 'Content-Type': 'text/plain' },
      credentials: 'omit',
      keepalive: body.length < BEACON_LIMIT
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (reply) {
        if (!reply || stopped) return;
        if (reply.stop) stop();
        // The server has no snapshot for this session yet (a new session began
        // mid-page, or the first batch was lost): send one so playback can start.
        else if (reply.snapshot && record && record.takeFullSnapshot) record.takeFullSnapshot(true);
      })
      .catch(function () { /* a lost batch only leaves a gap in the replay */ });
  }

  function emit(event) {
    if (stopped) return;
    buffer.push(event);
    if (event.type === FULL_SNAPSHOT || buffer.length >= FLUSH_EVENTS) send(false);
  }

  function begin() {
    record = window.rrwebRecord && window.rrwebRecord.record;
    if (!record || stopped || config.excluded()) return;
    try {
      stopRecording = record({
        emit: emit,
        maskAllInputs: true,
        maskTextSelector: config.maskText ? '*' : '[data-pulse-mask]',
        blockSelector: '[data-pulse-block]',
        recordCanvas: false,
        collectFonts: false,
        inlineImages: false,
        sampling: { mousemove: 50, scroll: 150, media: 800, input: 'last' },
        slimDOMOptions: {
          script: true, comment: true, headFavicon: true, headWhitespace: true, headMetaSocial: true,
          headMetaRobots: true, headMetaHttpEquiv: true, headMetaVerification: true, headMetaAuthorship: true
        },
        // A fresh snapshot now and then lets playback recover from a lost batch.
        checkoutEveryNms: 10 * 60 * 1000
      });
    } catch (e) {
      stop();
      return;
    }
    timer = setInterval(function () {
      send(false);
      if (Date.now() - started > MAX_RECORDING_MS || config.excluded()) stop();
    }, FLUSH_MS);
  }

  function onHide() { send(true); }
  function onVisibility() { if (document.visibilityState === 'hidden') send(true); }
  window.addEventListener('pagehide', onHide);
  document.addEventListener('visibilitychange', onVisibility);

  var loader = document.createElement('script');
  loader.src = config.origin + '/replay-recorder.js';
  loader.async = true;
  loader.onload = begin;
  (document.head || document.documentElement).appendChild(loader);

  window.__pulse_replay_teardown = function () {
    stop();
    window.removeEventListener('pagehide', onHide);
    document.removeEventListener('visibilitychange', onVisibility);
    window.__pulse_replay_loaded = false;
    window.__pulse_replay_teardown = null;
  };
})(window, document);
