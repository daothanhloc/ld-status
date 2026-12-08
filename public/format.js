// Pure display helpers shared by the page (browser) and the tests (Node).
// Keep syntax conservative: this runs on older phone browsers.

export function levelFor(pct) {
  if (pct >= 90) return 'crit';
  if (pct >= 75) return 'warn';
  return 'ok';
}

export function formatRelative(resetsAtMs, nowMs) {
  if (resetsAtMs == null || resetsAtMs <= nowMs) return 'resetting…';
  var mins = Math.ceil((resetsAtMs - nowMs) / 60000);
  var h = Math.floor(mins / 60);
  var m = mins % 60;
  if (h >= 24) return 'in ' + Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
  return h > 0 ? 'in ' + h + 'h ' + m + 'm' : 'in ' + m + 'm';
}

function parts(ms, tz, opts) {
  var out = {};
  new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: tz }, opts))
    .formatToParts(new Date(ms))
    .forEach(function (p) { out[p.type] = p.value; });
  return out;
}

function hhmm(p) {
  // Some engines render midnight as "24" with hour12:false.
  var hour = p.hour === '24' ? '00' : p.hour;
  return hour + ':' + p.minute;
}

export function formatWeekly(resetsAtMs, tz) {
  if (resetsAtMs == null) return 'resetting…';
  var p = parts(resetsAtMs, tz, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  return p.weekday + ' ' + hhmm(p);
}

export function formatClock(ms, tz) {
  var p = parts(ms, tz, {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return { time: hhmm(p), date: p.weekday + ', ' + p.day + ' ' + p.month };
}

// Text under a usage bar. kind: 'fiveHour' | 'sevenDay'.
export function resetLabel(kind, resetsAtMs, nowMs, tz) {
  if (resetsAtMs == null) return kind === 'fiveHour' ? 'no active window' : '';
  if (resetsAtMs <= nowMs) return 'resetting…';
  return kind === 'fiveHour'
    ? 'resets ' + formatRelative(resetsAtMs, nowMs)
    : 'resets ' + formatRelative(resetsAtMs, nowMs) + ' · ' + formatWeekly(resetsAtMs, tz);
}

// Whether the usage numbers may be shown as live. Stale numbers never are:
// not after a failed poll, and not while the page is cut off from the PC.
export function usageView(usage, connected) {
  if (!usage || (usage.status !== 'ok' && (!usage.reason || usage.reason === 'starting'))) {
    return { live: false, reason: 'waiting for data…', updatedAt: usage ? usage.updatedAt : null };
  }
  if (usage.status !== 'ok') return { live: false, reason: usage.reason, updatedAt: usage.updatedAt };
  if (!connected) return { live: false, reason: 'disconnected from PC', updatedAt: usage.updatedAt };
  return { live: true };
}

// ---- todo board ----

// Priority for a card dropped between `above` (higher) and `below` (lower) cards; either may be missing.
// null when the column is empty: the card keeps its priority.
export function dropPriority(above, below) {
  if (above && below) return (above.priority + below.priority) / 2;
  if (below) return below.priority + 1;
  if (above) return above.priority - 1;
  return null;
}

// "overdue", "today", "tomorrow" or "10/12" for a due time (ISO string), in the phone's time zone.
export function dueLabel(dueIso, nowMs, tz) {
  if (!dueIso) return null;
  var due = Date.parse(dueIso);
  if (isNaN(due)) return null;
  if (due < nowMs) return { text: 'overdue', late: true };
  var day = function (ms) { var p = parts(ms, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }); return p.year + p.month + p.day; };
  if (day(due) === day(nowMs)) return { text: 'today', late: false };
  if (day(due) === day(nowMs + 864e5)) return { text: 'tomorrow', late: false };
  var p = parts(due, tz, { day: 'numeric', month: 'numeric' });
  return { text: p.day + '/' + p.month, late: false };
}

export var SOURCE_LABELS = { jira: 'Jira', slack: 'Slack', gmail: 'Mail', chat: 'Chat', hermes: 'Chat' };
