import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseUsageResponse, readToken, createUsagePoller } from '../src/usage.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/usage-ok.json', import.meta.url), 'utf8'));
const NOW = Date.UTC(2026, 11, 1, 7, 0);

function credFile(oauth) {
  const p = join(mkdtempSync(join(tmpdir(), 'ld-usage-')), '.credentials.json');
  writeFileSync(p, typeof oauth === 'string' ? oauth : JSON.stringify({ claudeAiOauth: oauth }));
  return p;
}

const jsonResponse = (status, body) => ({ ok: status < 300, status, json: async () => body });

test('parses fixture', () => {
  const u = parseUsageResponse(fixture);
  assert.equal(u.fiveHour.pct, 62);
  assert.equal(u.fiveHour.resetsAt, Date.UTC(2026, 11, 1, 8, 48));
  assert.equal(u.sevenDay.pct, 35);
  assert.equal(typeof u.sevenDay.resetsAt, 'number');
});

test('clamps utilization and handles missing windows', () => {
  assert.equal(parseUsageResponse({ five_hour: { utilization: 130, resets_at: null } }).fiveHour.pct, 100);
  assert.equal(parseUsageResponse({ five_hour: { utilization: -5, resets_at: null } }).fiveHour.pct, 0);
  const u = parseUsageResponse({ five_hour: { utilization: 10, resets_at: null } });
  assert.equal(u.fiveHour.resetsAt, null);
  assert.equal(u.sevenDay, null);
  assert.equal(u.modelWeekly, null);
  assert.equal(parseUsageResponse({ five_hour: { resets_at: null } }).fiveHour, null);
});

test('model weekly', () => {
  assert.equal(parseUsageResponse(fixture).modelWeekly.label, 'Sonnet weekly');
  assert.equal(parseUsageResponse(fixture).modelWeekly.pct, 48);
  const opus = parseUsageResponse({ seven_day_opus: { utilization: 40, resets_at: null } });
  assert.equal(opus.modelWeekly.label, 'Opus weekly');
  // non-model keys are not model limits
  assert.equal(parseUsageResponse({ seven_day_oauth_apps: { utilization: 5, resets_at: null } }).modelWeekly, null);
});

test('missing credentials', () => {
  assert.deepEqual(readToken('/nonexistent/.credentials.json', NOW), { error: 'not logged in' });
  assert.deepEqual(readToken(credFile('{not json'), NOW), { error: 'not logged in' });
  assert.deepEqual(readToken(credFile({}), NOW), { error: 'not logged in' });
});

test('expired token', () => {
  assert.deepEqual(readToken(credFile({ accessToken: 't', expiresAt: NOW - 1 }), NOW),
    { error: 'login expired — open Claude Code' });
  assert.deepEqual(readToken(credFile({ accessToken: 't', expiresAt: NOW + 60e3 }), NOW), { token: 't' });
});

test('poll sends bearer token and returns ok state', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  let seen;
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async (url, opts) => { seen = { url, opts }; return jsonResponse(200, fixture); },
    now: () => NOW,
    onUpdate: () => {},
  });
  const s = await poller.pollOnce();
  assert.equal(seen.url, 'https://api.anthropic.com/api/oauth/usage');
  assert.equal(seen.opts.headers.Authorization, 'Bearer tok');
  assert.equal(seen.opts.headers['anthropic-beta'], 'oauth-2025-04-20');
  assert.equal(s.status, 'ok');
  assert.equal(s.source, 'api');
  assert.equal(s.updatedAt, NOW);
  assert.equal(s.fiveHour.pct, 62);
});

test('poll failure keeps last good, marks unavailable', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  const responses = [jsonResponse(200, fixture), jsonResponse(500, {})];
  let t = NOW;
  const updates = [];
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => responses.shift(),
    now: () => t,
    onUpdate: (s) => updates.push(s),
  });
  await poller.pollOnce();
  t += 60e3;
  const s = await poller.pollOnce();
  assert.equal(s.status, 'unavailable');
  assert.equal(s.updatedAt, NOW);
  assert.equal(s.fiveHour.pct, 62);
  assert.match(s.reason, /500/);
  assert.equal(updates.length, 2);
});

test('fetch throwing (offline) is unavailable, not a crash', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => { throw new TypeError('fetch failed'); },
    now: () => NOW,
    onUpdate: () => {},
  });
  const s = await poller.pollOnce();
  assert.equal(s.status, 'unavailable');
  assert.equal(s.updatedAt, null);
});

test('expired login reported as reason without calling the API', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW - 1 });
  let called = false;
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => { called = true; return jsonResponse(200, fixture); },
    now: () => NOW,
    onUpdate: () => {},
  });
  const s = await poller.pollOnce();
  assert.equal(called, false);
  assert.equal(s.status, 'unavailable');
  assert.equal(s.reason, 'login expired — open Claude Code');
});

test('backs off to 900s after 3 failures and back to 300s on success', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  const responses = [500, 500, 500, 200].map((s) => jsonResponse(s, fixture));
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => responses.shift(),
    now: () => NOW,
    onUpdate: () => {},
  });
  const delays = [];
  for (let i = 0; i < 4; i++) { await poller.pollOnce(); delays.push(poller.nextDelayMs()); }
  assert.deepEqual(delays, [300e3, 300e3, 900e3, 300e3]);
});

test('never writes credentials', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  const before = { content: readFileSync(credentialsPath, 'utf8'), mtime: statSync(credentialsPath).mtimeMs };
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => jsonResponse(401, {}),
    now: () => NOW,
    onUpdate: () => {},
  });
  await poller.pollOnce();
  await poller.pollOnce();
  assert.equal(readFileSync(credentialsPath, 'utf8'), before.content);
  assert.equal(statSync(credentialsPath).mtimeMs, before.mtime);
});

test('200 reply with no recognised windows is an error, not ok', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => jsonResponse(200, { something_else: 1 }),
    now: () => NOW,
    onUpdate: () => {},
  });
  const s = await poller.pollOnce();
  assert.equal(s.status, 'unavailable');
  assert.equal(s.reason, 'unexpected response');
});

test('expired login: rechecks every minute without backing off, then one API call when valid', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW - 1 });
  let calls = 0;
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => { calls++; return jsonResponse(200, fixture); },
    now: () => NOW,
    onUpdate: () => {},
  });
  const delays = [];
  for (let i = 0; i < 5; i++) { await poller.pollOnce(); delays.push(poller.nextDelayMs()); }
  assert.deepEqual(delays, [60e3, 60e3, 60e3, 60e3, 60e3]);
  assert.equal(calls, 0);

  writeFileSync(credentialsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: NOW + 3600e3 } }));
  const s = await poller.pollOnce();
  assert.equal(s.status, 'ok');
  assert.equal(calls, 1);
  assert.equal(poller.nextDelayMs(), 300e3);
});

test('expired login does not reset backoff earned from API errors', async () => {
  const credentialsPath = credFile({ accessToken: 'tok', expiresAt: NOW + 3600e3 });
  const poller = createUsagePoller({
    config: { credentialsPath },
    fetchFn: async () => jsonResponse(429, {}),
    now: () => NOW,
    onUpdate: () => {},
  });
  for (let i = 0; i < 3; i++) await poller.pollOnce();
  assert.equal(poller.nextDelayMs(), 900e3);
  writeFileSync(credentialsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: NOW - 1 } }));
  await poller.pollOnce();
  assert.equal(poller.nextDelayMs(), 60e3);
  writeFileSync(credentialsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: NOW + 3600e3 } }));
  await poller.pollOnce();
  assert.equal(poller.nextDelayMs(), 900e3);
});
