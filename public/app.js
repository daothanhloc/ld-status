// Dashboard page. Conservative syntax on purpose: older Android browsers.
import { levelFor, formatClock, resetLabel, usageView, dropPriority, dueLabel, SOURCE_LABELS } from './format.js';

var KEY = new URLSearchParams(location.search).get('key') || '';
// The clock uses the phone's own time and timezone (the phone is in Hanoi).
var TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Ho_Chi_Minh';
var SILENCE_MS = 60000; // server pings every 25 s; no word for 60 s = cut off
var RETRY_MS = 10000; // while cut off, try a new connection this often
var ERROR_RETRY_MS = 3000; // after an HTTP error; short, but no tight loop while it keeps failing
var state = { usage: null, weather: null, media: null, board: null };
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

// ---- todo board ----------------------------------------------------------------------
// The board from DauBap, pushed by the server. Long-press a card, then drag it to another place or column
// (or onto the bottom "remove" zone). The move shows at once; the server then pushes the real board.
var STAGES = ['todo', 'doing', 'done'];
var LONG_PRESS_MS = 280;
var MOVE_SLOP = 10; // px a finger may wander before a press counts as a scroll
var serverBoard = null; // the board as the server last sent it
var drag = null;

function el(tag, cls, value) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (value != null) e.textContent = value;
  return e;
}

function cardEl(c, stage) {
  var e = el('div', 'card' + (c.priority >= 85 ? ' p-high' : c.priority >= 70 ? ' p-mid' : ''));
  e.setAttribute('data-id', c.id);
  e.appendChild(el('div', 'what', c.what));
  var meta = el('div', 'meta');
  var src = c.source === 'hermes' ? 'chat' : c.source;
  meta.appendChild(el('span', 'badge ' + src, SOURCE_LABELS[c.source] || c.source));
  var due = stage === 'done' ? null : dueLabel(c.due, Date.now(), TZ);
  if (due) meta.appendChild(el('span', due.late ? 'due-late' : '', due.text));
  var rest = [c.sourceStatus, c.why || c.person].filter(Boolean).join(' · ');
  if (rest) meta.appendChild(el('span', '', rest));
  e.appendChild(meta);
  return e;
}

function renderBoard() {
  var b = state.board;
  $('view').hidden = !b || b.status === 'off';
  if (!b || b.status === 'off') return;
  if (drag && drag.started) return; // never rebuild under a finger; the drop renders again
  if (drag) endDrag(true); // a press on a card about to be replaced
  STAGES.forEach(function (stage) {
    var box = document.querySelector('[data-cards="' + stage + '"]');
    var cards = b[stage] || [];
    box.textContent = '';
    cards.forEach(function (c) { box.appendChild(cardEl(c, stage)); });
    if (!cards.length) box.appendChild(el('div', 'empty-col', stage === 'done' ? 'Nothing done this week yet' : 'Nothing here'));
    document.querySelector('[data-count="' + stage + '"]').textContent = cards.length ? String(cards.length) : '';
  });
  text('b-note', !connected ? 'offline: showing the last board'
    : b.status !== 'ok' ? 'DauBap unavailable: showing the last board' : 'sorted by priority · hold a card to move it');
}

function findCard(id) {
  for (var i = 0; i < STAGES.length; i++) {
    var list = state.board[STAGES[i]];
    for (var j = 0; j < list.length; j++) if (list[j].id === id) return { stage: STAGES[i], index: j, card: list[j] };
  }
  return null;
}

function zoneAt(x, y) {
  var hit = document.elementFromPoint(x, y);
  return hit && hit.closest ? hit.closest('[data-stage]') : null;
}

function startDrag() {
  var d = drag;
  d.started = true;
  d.card.classList.remove('pressing');
  var r = d.card.getBoundingClientRect();
  d.dx = d.x - r.left;
  d.dy = d.y - r.top;
  d.ghost = d.card.cloneNode(true);
  d.ghost.classList.add('ghost');
  d.ghost.style.width = r.width + 'px';
  document.body.appendChild(d.ghost);
  d.card.classList.add('dragging');
  $('b-drop').hidden = false;
  if (navigator.vibrate) navigator.vibrate(15);
  moveDrag(d.x, d.y);
}

function moveDrag(x, y) {
  var d = drag;
  d.x = x; d.y = y;
  d.ghost.style.left = (x - d.dx) + 'px';
  d.ghost.style.top = (y - d.dy) + 'px';
  var zone = zoneAt(x, y);
  var overs = document.querySelectorAll('.over');
  for (var i = 0; i < overs.length; i++) if (overs[i] !== zone) overs[i].classList.remove('over');
  d.zone = zone;
  if (!zone) return;
  zone.classList.add('over');
  var box = zone.querySelector('.cards');
  if (!box) return; // the remove zone
  // Live preview: put the card where it would land.
  var others = box.querySelectorAll('.card:not(.dragging)');
  var before = null;
  for (var j = 0; j < others.length; j++) {
    var rr = others[j].getBoundingClientRect();
    if (y < rr.top + rr.height / 2) { before = others[j]; break; }
  }
  if (d.card.parentNode !== box || d.card.nextSibling !== before) box.insertBefore(d.card, before);
  var empty = box.querySelector('.empty-col');
  if (empty) empty.remove();
  // Scroll the column while the finger rests near its top or bottom edge.
  var br = box.getBoundingClientRect();
  d.scrollBox = box;
  d.scrollStep = y < br.top + 40 ? -8 : y > br.bottom - 40 ? 8 : 0;
}

function endDrag(cancelled) {
  var d = drag;
  drag = null;
  clearTimeout(d.timer);
  d.card.classList.remove('pressing');
  if (!d.started) return;
  d.ghost.remove();
  $('b-drop').hidden = true;
  var overs = document.querySelectorAll('.over');
  for (var i = 0; i < overs.length; i++) overs[i].classList.remove('over');
  var zone = cancelled ? null : d.zone;
  var target = zone && zone.getAttribute('data-stage');
  var from = findCard(d.id);
  if (!target || !from) { renderBoard(); return; }
  var move = { stage: target };
  if (target === 'dropped' || target === 'done') {
    if (target === from.stage) { renderBoard(); return; }
  } else {
    // Neighbours in the column, in the order shown, without the moved card.
    var ids = [];
    var nodes = zone.querySelectorAll('.card');
    for (var k = 0; k < nodes.length; k++) ids.push(Number(nodes[k].getAttribute('data-id')));
    var at = ids.indexOf(d.id);
    var list = state.board[target].filter(function (c) { return c.id !== d.id; });
    var byId = function (id) { for (var m = 0; m < list.length; m++) if (list[m].id === id) return list[m]; return null; };
    var above = at > 0 ? byId(ids[at - 1]) : null;
    var below = at < ids.length - 1 ? byId(ids[at + 1]) : null;
    var oldAbove = from.index > 0 ? state.board[from.stage][from.index - 1].id : null;
    if (target === from.stage && (above ? above.id : null) === oldAbove) {
      renderBoard(); // dropped where it was
      return;
    }
    var priority = dropPriority(above, below);
    if (priority != null) move.priority = priority;
  }
  applyMove(from, target, move);
}

function applyMove(from, target, move) {
  var b = state.board;
  var next = { status: b.status, todo: b.todo.slice(), doing: b.doing.slice(), done: b.done.slice() };
  next[from.stage].splice(from.index, 1);
  var c = Object.assign({}, from.card, move.priority != null ? { priority: move.priority } : {});
  if (target === 'done') next.done.unshift(c);
  else if (target !== 'dropped') {
    next[target].push(c);
    next[target].sort(function (x, y) { return y.priority - x.priority; });
  }
  state.board = next;
  renderBoard();
  fetch('/api/board/' + from.card.id + '?key=' + encodeURIComponent(KEY), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(move),
  })
    .then(function (r) { if (!r.ok) throw new Error('move failed'); })
    .catch(function () { state.board = serverBoard; renderBoard(); });
}

function onCardDown(ev) {
  var card = ev.target.closest && ev.target.closest('.card');
  if (!card || drag || !connected || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
  drag = { id: Number(card.getAttribute('data-id')), card: card, x: ev.clientX, y: ev.clientY,
    x0: ev.clientX, y0: ev.clientY, started: false, scrollStep: 0 };
  card.classList.add('pressing');
  drag.timer = setTimeout(startDrag, LONG_PRESS_MS);
}

document.addEventListener('pointermove', function (ev) {
  if (!drag) return;
  if (drag.started) { moveDrag(ev.clientX, ev.clientY); return; }
  if (Math.abs(ev.clientX - drag.x0) > MOVE_SLOP || Math.abs(ev.clientY - drag.y0) > MOVE_SLOP) endDrag(true); // a scroll
});
document.addEventListener('pointerup', function () { if (drag) endDrag(false); });
document.addEventListener('pointercancel', function () { if (drag) endDrag(!drag.started); });
// While dragging, the finger must not scroll the page or the column.
document.addEventListener('touchmove', function (ev) { if (drag && drag.started) ev.preventDefault(); }, { passive: false });
$('board-view').addEventListener('pointerdown', onCardDown);
$('board-view').addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
setInterval(function () {
  if (drag && drag.started && drag.scrollStep) { drag.scrollBox.scrollTop += drag.scrollStep; moveDrag(drag.x, drag.y); }
}, 16);

// ---- status / board switch ---------------------------------------------------------
var VIEW_KEY = 'ld-status:view';
function showView(view) {
  var board = view === 'board' && state.board && state.board.status !== 'off';
  $('status-view').hidden = board;
  $('board-view').hidden = !board;
  $('view').className = 'fs' + (board ? ' on' : '');
  $('view').setAttribute('aria-label', board ? 'Show status' : 'Show todo board');
  try { localStorage.setItem(VIEW_KEY, board ? 'board' : 'status'); } catch (e) { /* private mode */ }
}
function savedView() { try { return localStorage.getItem(VIEW_KEY); } catch (e) { return null; } }
$('view').addEventListener('click', function () { showView($('board-view').hidden ? 'board' : 'status'); });

// ---- live updates ----------------------------------------------------------------
function renderAll() {
  renderUsage();
  renderWeather();
  renderMedia();
  renderBoard();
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
    var firstBoard = !state.board;
    serverBoard = s.board;
    state.board = s.board;
    lastHeard = Date.now();
    connected = true;
    $('offline').hidden = true;
    renderAll();
    if (firstBoard && state.board && savedView() === 'board') showView('board');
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
