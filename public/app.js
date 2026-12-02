// Dashboard page. Conservative syntax on purpose: older Android browsers.
import { levelFor, formatClock, resetLabel, usageView } from './format.js';

var KEY = new URLSearchParams(location.search).get('key') || '';
// The clock uses the phone's own time and timezone (the phone is in Hanoi).
var TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Ho_Chi_Minh';
var SILENCE_MS = 60000; // server pings every 25 s; no word for 60 s = cut off
var RETRY_MS = 10000; // while cut off, try a new connection this often
var ERROR_RETRY_MS = 3000; // after an HTTP error; short, but no tight loop while it keeps failing
var state = { usage: null, weather: null, media: null };
var connected = false;
var lastHeard = 0;
var lastAttempt = 0;
var es = null;

function $(id) { return document.getElementById(id); }
function text(id, value) { $(id).textContent = value == null ? '' : value; }
function hhmm(ms) { return formatClock(ms, TZ).time; }

// ---- clock ---------------------------------------------------------------------
function renderClock() {
  var c = formatClock(Date.now(), TZ);
  text('clock', c.time);
  text('date', c.date);
}

// ---- usage ---------------------------------------------------------------------
// Rings use pathLength="100", so the dash length is the percentage.
function setBar(ringId, pctId, pct) {
  var level = levelFor(pct);
  var ring = $(ringId);
  var base = ring.getAttribute('class').split(' ').slice(0, 2).join(' ');
  ring.style.strokeDasharray = Math.min(Math.max(pct, 0), 100) + ' 100';
  // A round cap would draw a dot at 0%. Rings keep their colour; the number shows the level.
  ring.setAttribute('class', base + (pct <= 0 ? ' empty' : ''));
  if (pctId) {
    text(pctId, Math.round(pct) + '%');
    $(pctId).className = 'pct' + (level === 'ok' ? '' : ' ' + level);
  }
}

function renderUsage() {
  var u = state.usage;
  var now = Date.now();
  var view = usageView(u, connected);
  $('u-live').hidden = !view.live;
  $('u-down').hidden = view.live;

  if (!view.live) {
    text('u-reason', view.reason);
    text('u-last', 'last updated ' + (view.updatedAt ? hhmm(view.updatedAt) : 'never'));
    return;
  }

  if (u.fiveHour) {
    setBar('u5-ring', 'u5-pct', u.fiveHour.pct);
    text('u5-reset', resetLabel('fiveHour', u.fiveHour.resetsAt, now, TZ));
  } else {
    setBar('u5-ring', 'u5-pct', 0);
    text('u5-pct', '—');
    text('u5-reset', '');
  }

  if (u.sevenDay) {
    setBar('u7-ring', 'u7-pct', u.sevenDay.pct);
    text('u7-reset', resetLabel('sevenDay', u.sevenDay.resetsAt, now, TZ));
  } else {
    setBar('u7-ring', 'u7-pct', 0);
    text('u7-pct', '—');
    text('u7-reset', '');
  }

  $('um-row').hidden = !u.modelWeekly;
  $('um-track').setAttribute('class', 'track model' + (u.modelWeekly ? '' : ' off'));
  if (u.modelWeekly) {
    text('um-label', u.modelWeekly.label);
    text('um-pct', Math.round(u.modelWeekly.pct) + '%');
    setBar('um-ring', 'um-pct', u.modelWeekly.pct);
    text('um-reset', resetLabel('sevenDay', u.modelWeekly.resetsAt, now, TZ));
  } else {
    $('um-ring').setAttribute('class', 'ring model off');
  }

  // The status-line source only updates while Claude Code runs: say how old it is.
  text('u-updated', u.source === 'statusline' ? 'last updated ' + hhmm(u.updatedAt) : '');
}

// ---- weather -------------------------------------------------------------------
function renderWeather() {
  var w = state.weather;
  var box = $('weather');
  if (!w || w.temp == null) {
    text('w-emoji', '');
    text('w-temp', '—');
    text('w-detail', 'weather offline');
    box.className = 'weather stale';
    return;
  }
  text('w-emoji', w.emoji);
  text('w-temp', w.temp + '°');
  var parts = [];
  if (w.status !== 'ok') parts.push('weather offline');
  parts.push(w.label);
  if (w.rainAt) parts.push('rain at ' + w.rainAt);
  parts.push(w.max + '° / ' + w.min + '°');
  text('w-detail', parts.join(' · '));
  box.className = w.status === 'ok' ? 'weather' : 'weather stale';
}

// ---- music ---------------------------------------------------------------------
function renderMedia() {
  var m = state.media;
  var buttons = document.querySelectorAll('.buttons button');
  var unavailable = !m || m.status === 'unavailable';
  for (var i = 0; i < buttons.length; i++) buttons[i].disabled = unavailable || !connected;

  if (!connected) {
    text('m-title', 'Disconnected from PC');
    text('m-sub', '');
  } else if (unavailable) {
    text('m-title', 'PC media unavailable');
    text('m-sub', '');
  } else if (m.status === 'none') {
    text('m-title', 'Nothing playing');
    text('m-sub', '');
  } else {
    text('m-title', m.title || 'Unknown track');
    text('m-sub', [m.artist, m.app].filter(Boolean).join(' · '));
  }
  $('m-play').className = 'play' + (m && m.status === 'playing' ? ' playing' : '');
}

function onButton(ev) {
  var btn = ev.currentTarget;
  var action = btn.getAttribute('data-action');
  btn.classList.add('pressed');
  setTimeout(function () { btn.classList.remove('pressed'); }, 150);
  fetch('/api/media/' + action + '?key=' + encodeURIComponent(KEY), { method: 'POST' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (m) { if (m) { state.media = m; renderMedia(); } })
    .catch(function () {});
}

// ---- live updates ----------------------------------------------------------------
function renderAll() {
  renderUsage();
  renderWeather();
  renderMedia();
}

function setConnected(value) {
  if (value) lastHeard = Date.now();
  if (connected === value) return;
  connected = value;
  $('offline').hidden = value;
  renderAll();
}

function connect() {
  if (es) es.close();
  lastAttempt = Date.now();
  es = new EventSource('/api/stream?key=' + encodeURIComponent(KEY));
  var source = es;
  es.onerror = function () {
    setConnected(false);
    // Network errors: EventSource retries by itself. HTTP errors (the tunnel's
    // 502 while the app is down) close it for good, so retry ourselves.
    if (source.readyState !== EventSource.CLOSED) return;
    setTimeout(function () { if (source === es) connect(); }, ERROR_RETRY_MS);
  };
  es.addEventListener('ping', function () { setConnected(true); });
  es.onmessage = function (ev) {
    var s = JSON.parse(ev.data);
    state.usage = s.usage;
    state.weather = s.weather;
    state.media = s.media;
    lastHeard = Date.now();
    connected = true;
    $('offline').hidden = true;
    renderAll();
  };
}

// A connection can die silently (PC asleep, Wi-Fi drop) without an error event,
// and then it never comes back by itself, so open a fresh one.
setInterval(function () {
  var now = Date.now();
  if (now - lastHeard <= SILENCE_MS) return;
  setConnected(false);
  if (now - lastAttempt >= RETRY_MS) connect();
}, 5000);

var buttons = document.querySelectorAll('.buttons button');
for (var i = 0; i < buttons.length; i++) buttons[i].addEventListener('click', onButton);

// ---- full screen -----------------------------------------------------------------
var root = document.documentElement;
var requestFs = root.requestFullscreen || root.webkitRequestFullscreen;
var exitFs = document.exitFullscreen || document.webkitExitFullscreen;

function isFullscreen() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
function syncFs() { $('fs').className = 'fs' + (isFullscreen() ? ' on' : ''); }

// Hidden where the browser can't do it (e.g. iPhone Safari).
if (requestFs) {
  $('fs').hidden = false;
  $('fs').addEventListener('click', function () {
    var p = isFullscreen() ? exitFs.call(document) : requestFs.call(root, { navigationUI: 'hide' });
    if (p && p.catch) p.catch(function () {});
  });
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
}

renderClock();
renderAll();
setInterval(renderClock, 1000);
setInterval(renderUsage, 30000); // keeps "resets in 1h 48m" counting down
connect();
