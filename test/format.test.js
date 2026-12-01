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
