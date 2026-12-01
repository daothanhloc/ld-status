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
