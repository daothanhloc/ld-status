import { test } from 'node:test';
import assert from 'node:assert/strict';
import { levelFor, formatRelative, formatWeekly, formatClock } from '../public/format.js';

const TZ = 'Asia/Ho_Chi_Minh';

test('levels', () => {
  assert.equal(levelFor(74.9), 'ok');
  assert.equal(levelFor(75), 'warn');
  assert.equal(levelFor(89.9), 'warn');
  assert.equal(levelFor(90), 'crit');
});

test('relative', () => {
  const now = Date.UTC(2026, 11, 1, 7, 0);
  assert.equal(formatRelative(now + 108 * 60e3, now), 'in 1h 48m');
  assert.equal(formatRelative(now + 12 * 60e3, now), 'in 12m');
  assert.equal(formatRelative(now + 30e3, now), 'in 1m');
  assert.equal(formatRelative(now + 24 * 3600e3, now), 'in 1d 0h');
  assert.equal(formatRelative(now + (67 * 60 + 30) * 60e3, now), 'in 2d 19h');
});

test('past reset', () => {
  const now = Date.UTC(2026, 11, 1, 7, 0);
  assert.equal(formatRelative(now - 1000, now), 'resetting…');
  assert.equal(formatRelative(null, now), 'resetting…');
});

test('weekly', () => {
  // 2026-12-04 02:00 UTC = Fri 09:00 in Hanoi
  assert.equal(formatWeekly(Date.UTC(2026, 11, 4, 2, 0), TZ), 'Fri 09:00');
  assert.equal(formatWeekly(null, TZ), 'resetting…');
});

test('clock', () => {
  assert.deepEqual(formatClock(Date.UTC(2026, 11, 1, 7, 37), TZ), { time: '14:37', date: 'Tue, 1 Dec' });
  // midnight renders as 00, not 24
  assert.equal(formatClock(Date.UTC(2026, 11, 1, 17, 5), TZ).time, '00:05');
});

// ---- review fixes ----
import { resetLabel, usageView } from '../public/format.js';

test('resetLabel five-hour', () => {
  const now = Date.UTC(2026, 11, 1, 7, 0);
  assert.equal(resetLabel('fiveHour', now + 108 * 60e3, now, TZ), 'resets in 1h 48m');
  assert.equal(resetLabel('fiveHour', now - 1, now, TZ), 'resetting…');
  assert.equal(resetLabel('fiveHour', null, now, TZ), 'no active window');
});

test('resetLabel weekly, including a reset already in the past', () => {
  const now = Date.UTC(2026, 11, 1, 7, 0);
  assert.equal(resetLabel('sevenDay', Date.UTC(2026, 11, 4, 2, 0), now, TZ), 'resets in 2d 19h · Fri 09:00');
  assert.equal(resetLabel('sevenDay', now - 60e3, now, TZ), 'resetting…');
  assert.equal(resetLabel('sevenDay', null, now, TZ), '');
});

test('usageView: live only when ok and connected', () => {
  const ok = { status: 'ok', fiveHour: { pct: 1, resetsAt: null }, sevenDay: null, updatedAt: 1000, reason: null };
  assert.deepEqual(usageView(ok, true), { live: true });
  assert.deepEqual(usageView(ok, false), { live: false, reason: 'disconnected from PC', updatedAt: 1000 });
  assert.deepEqual(usageView({ ...ok, status: 'unavailable', reason: 'HTTP 500' }, true),
    { live: false, reason: 'HTTP 500', updatedAt: 1000 });
  assert.deepEqual(usageView(null, true), { live: false, reason: 'waiting for data…', updatedAt: null });
  assert.deepEqual(usageView({ ...ok, status: 'unavailable', reason: 'starting', updatedAt: null }, true),
    { live: false, reason: 'waiting for data…', updatedAt: null });
});
