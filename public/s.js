/*!
 * Pulse survey widget
 *
 * Loaded by t.js only when the site sets data-surveys="true". Fetches the
 * project's active surveys, shows at most one per page when its targeting
 * matches, and reports shown / dismissed / answered through pulse('survey'),
 * so responses carry the same visitor, session and filters as every other event.
 *
 * A visitor sees a survey once: remembered in localStorage in persistent mode,
 * in sessionStorage (once per tab) in cookieless mode.
 */
(function (window, document) {
  'use strict';

  var config = window.__pulse_survey_config;
  if (!config || window.__pulse_surveys_loaded || typeof window.pulse !== 'function') return;
  if (!document.documentElement.attachShadow) return;
  window.__pulse_surveys_loaded = true;

  var SEEN_PREFIX = '_pulse_sv_';
  var store = null;
  try { store = config.persistent ? window.localStorage : window.sessionStorage; } catch (e) { /* storage blocked */ }

  var surveys = [];
  var showing = false;
  var armedPath = null;
  var disarmers = [];
  var routeTimer = null;

  function seen(id) {
    try { return !!(store && store.getItem(SEEN_PREFIX + id)); } catch (e) { return false; }
  }

  function remember(id, value) {
    try { if (store) store.setItem(SEEN_PREFIX + id, value); } catch (e) { /* ignore */ }
  }

  function pathMatches(pattern) {
    if (!pattern) return true;
    var path = location.pathname;
    if (pattern.charAt(pattern.length - 1) === '*') return path.indexOf(pattern.slice(0, -1)) === 0;
    return path === pattern;
  }

  function media(query) {
    return !!(window.matchMedia && window.matchMedia(query).matches);
  }

  function deviceMatches(device) {
    if (!device || device === 'any') return true;
    return (device === 'mobile') === media('(max-width: 767px)');
  }

  function scrolledPct() {
    var doc = document.documentElement;
    var height = Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0);
    var viewport = window.innerHeight || doc.clientHeight;
    if (height <= viewport) return 100;
    return Math.round(((window.scrollY || doc.scrollTop || 0) / (height - viewport)) * 100);
  }

  // ── Targeting ─────────────────────────────────────────────

  function disarm() {
    for (var i = 0; i < disarmers.length; i++) disarmers[i]();
    disarmers = [];
  }

  function arm() {
    disarm();
    armedPath = location.pathname;
    if (showing) return;
    for (var i = 0; i < surveys.length; i++) {
      var s = surveys[i];
      var t = s.targeting || {};
      if (seen(s.id) || !pathMatches(t.path) || !deviceMatches(t.device)) continue;
      // Sampling is decided once per visitor, so a reload does not re-roll it.
      if (Math.random() * 100 >= (t.sampleRate || 100)) { remember(s.id, 'skip'); continue; }
      armSurvey(s);
      return; // one survey per page
    }
  }

  function armSurvey(s) {
    var t = s.targeting || {};
    var delayDone = !(t.delaySec > 0);
    var scrollDone = !(t.scrollPct > 0);
    // Touch screens have no cursor to leave the page with; delay and scroll rules apply alone.
    var exitDone = !t.exitIntent || media('(hover: none)');

    function check() {
      if (delayDone && scrollDone && exitDone && !showing) {
        disarm();
        show(s);
      }
    }

    if (!delayDone) {
      var timer = setTimeout(function () { delayDone = true; check(); }, t.delaySec * 1000);
      disarmers.push(function () { clearTimeout(timer); });
    }
    if (!scrollDone) {
      var onScroll = function () {
        if (scrolledPct() >= t.scrollPct) { scrollDone = true; check(); }
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      disarmers.push(function () { window.removeEventListener('scroll', onScroll); });
    }
    if (!exitDone) {
      var onLeave = function (e) {
        if (!e.relatedTarget && e.clientY <= 0) { exitDone = true; check(); }
      };
      document.addEventListener('mouseout', onLeave);
      disarmers.push(function () { document.removeEventListener('mouseout', onLeave); });
    }
    check();
  }

  // ── Widget ────────────────────────────────────────────────

  var STYLE = [
    ':host{all:initial}',
    '.box{position:fixed;right:16px;bottom:16px;z-index:2147483000;width:min(360px,calc(100vw - 32px));box-sizing:border-box;',
    'background:#fff;color:#1f2933;border:1px solid #d9e2ec;border-radius:12px;box-shadow:0 10px 30px rgba(15,23,42,.18);',
    'font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px}',
    '.top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}',
    'h2{font-size:15px;font-weight:600;margin:0 0 12px}',
    '.close{border:0;background:none;color:#52606d;font-size:20px;line-height:1;cursor:pointer;padding:0 2px}',
    '.scale{display:flex;flex-wrap:wrap;gap:4px}',
    '.scale button{flex:1 0 26px;min-width:26px;padding:7px 0}',
    '.ends{display:flex;justify-content:space-between;font-size:11px;color:#52606d;margin-top:6px}',
    '.choices{display:flex;flex-direction:column;gap:6px}',
    '.choices button{text-align:left;padding:8px 10px}',
    'button.opt{border:1px solid #cbd2d9;border-radius:8px;background:#f5f7fa;color:inherit;font:inherit;cursor:pointer}',
    'button.opt:hover{border-color:#2f855a;background:#f0fff4}',
    'textarea{width:100%;box-sizing:border-box;min-height:80px;border:1px solid #cbd2d9;border-radius:8px;padding:8px;font:inherit;color:inherit;background:#fff;resize:vertical}',
    '.send{margin-top:8px;border:0;border-radius:999px;background:#1f2933;color:#fff;font:inherit;font-weight:600;padding:7px 16px;cursor:pointer}',
    '.step{font-size:11px;color:#52606d;margin-top:10px}',
    'button:focus-visible,textarea:focus-visible{outline:2px solid #2f855a;outline-offset:2px}',
    '@media (prefers-color-scheme: dark){.box{background:#1f2933;color:#f5f7fa;border-color:#3e4c59}',
    'button.opt{background:#323f4b;border-color:#52606d}textarea{background:#323f4b;border-color:#52606d}',
    '.close,.ends,.step{color:#9aa5b1}.send{background:#f5f7fa;color:#1f2933}}'
  ].join('');

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    for (var k in attrs) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'onclick') node.addEventListener('click', attrs[k]);
      else node.setAttribute(k, attrs[k]);
    }
    for (var i = 0; children && i < children.length; i++) node.appendChild(children[i]);
    return node;
  }

  function show(s) {
    var questions = s.questions || [];
    if (!questions.length) return;
    showing = true;
    remember(s.id, 'shown');
    window.pulse('survey', s.id, 'shown');

    var answers = {};
    var answered = false;
    var step = 0;
    var finished = false;

    var host = el('div', { 'data-pulse-survey': s.id });
    var root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: STYLE }));
    var box = el('div', { 'class': 'box', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'pulse-q', 'aria-live': 'polite' });
    root.appendChild(box);
    document.body.appendChild(host);

    // Closing after answering some questions still keeps those answers.
    function report() {
      if (finished) return;
      finished = true;
      if (answered) window.pulse('survey', s.id, 'answered', answers);
      else window.pulse('survey', s.id, 'dismissed');
    }

    function close() {
      report();
      if (host.parentNode) host.parentNode.removeChild(host);
      document.removeEventListener('keydown', onKey, true);
      showing = false;
    }

    function onKey(e) {
      if (e.key === 'Escape' && root.activeElement) close();
    }
    document.addEventListener('keydown', onKey, true);

    function answer(id, value) {
      answers[id] = value;
      answered = true;
      next();
    }

    function next() {
      step++;
      if (step < questions.length) return render(true);
      report();
      box.textContent = '';
      box.appendChild(el('div', { 'class': 'top' }, [
        el('h2', { id: 'pulse-q', text: (s.targeting && s.targeting.thankYou) || 'Thanks for your feedback!' }),
        closeButton()
      ]));
      setTimeout(close, 3000);
    }

    function closeButton() {
      return el('button', { type: 'button', 'class': 'close', 'aria-label': 'Close survey', text: '×', onclick: close });
    }

    function scale(q, from, to, low, high) {
      var buttons = [];
      for (var v = from; v <= to; v++) {
        (function (value) {
          buttons.push(el('button', { type: 'button', 'class': 'opt', 'aria-label': value + ' of ' + to, text: String(value), onclick: function () { answer(q.id, value); } }));
        })(v);
      }
      return [el('div', { 'class': 'scale', role: 'group', 'aria-labelledby': 'pulse-q' }, buttons),
        el('div', { 'class': 'ends', 'aria-hidden': 'true' }, [el('span', { text: low }), el('span', { text: high })])];
    }

    function render(moveFocus) {
      var q = questions[step];
      box.textContent = '';
      box.appendChild(el('div', { 'class': 'top' }, [el('h2', { id: 'pulse-q', text: q.text }), closeButton()]));
      var body;
      if (q.type === 'nps') body = scale(q, 0, 10, 'Not likely', 'Very likely');
      else if (q.type === 'rating') body = scale(q, 1, 5, 'Poor', 'Excellent');
      else if (q.type === 'choice') {
        body = [el('div', { 'class': 'choices', role: 'group', 'aria-labelledby': 'pulse-q' }, (q.choices || []).map(function (label, i) {
          return el('button', { type: 'button', 'class': 'opt', text: label, onclick: function () { answer(q.id, i); } });
        }))];
      } else {
        var input = el('textarea', { maxlength: '1000', 'aria-labelledby': 'pulse-q' });
        body = [input, el('button', {
          type: 'button', 'class': 'send', text: step === questions.length - 1 ? 'Send' : 'Next',
          onclick: function () {
            var value = input.value.trim();
            if (value) answer(q.id, value);
            else next();
          }
        })];
      }
      for (var i = 0; i < body.length; i++) box.appendChild(body[i]);
      if (questions.length > 1) box.appendChild(el('div', { 'class': 'step', text: (step + 1) + ' of ' + questions.length }));
      // The clicked button is gone; keep keyboard users inside the survey.
      if (moveFocus) {
        var first = box.querySelector('button.opt, textarea');
        if (first) first.focus();
      }
    }

    render(false);
  }

  // ── Start ─────────────────────────────────────────────────

  function start(list) {
    surveys = (list || []).filter(function (s) { return s && s.id && s.questions && s.questions.length; });
    if (!surveys.length) return;
    arm();
    // SPA navigation: re-evaluate targeting when the path changes.
    routeTimer = setInterval(function () {
      if (location.pathname !== armedPath) arm();
    }, 1000);
  }

  fetch(config.api + '/surveys?p=' + encodeURIComponent(config.id), { credentials: 'omit' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) { if (data) start(data.surveys); })
    .catch(function () { /* surveys are optional */ });

  window.__pulse_surveys_teardown = function () {
    disarm();
    if (routeTimer) clearInterval(routeTimer);
    var hosts = document.querySelectorAll('[data-pulse-survey]');
    for (var i = 0; i < hosts.length; i++) hosts[i].parentNode.removeChild(hosts[i]);
    window.__pulse_surveys_loaded = false;
    window.__pulse_surveys_teardown = null;
  };
})(window, document);
