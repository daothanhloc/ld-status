import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { weatherUrl, parseWeather, describeCode, createWeatherPoller } from '../src/weather.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/open-meteo.json', import.meta.url), 'utf8'));
const config = { lat: 21.03, lon: 105.85, tz: 'Asia/Ho_Chi_Minh' };

test('url asks for Hanoi current, daily and hourly rain', () => {
  const u = new URL(weatherUrl(config));
  assert.equal(u.origin + u.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.equal(u.searchParams.get('latitude'), '21.03');
  assert.equal(u.searchParams.get('longitude'), '105.85');
  assert.equal(u.searchParams.get('current'), 'temperature_2m,weather_code');
  assert.equal(u.searchParams.get('daily'), 'temperature_2m_max,temperature_2m_min');
  assert.equal(u.searchParams.get('hourly'), 'precipitation_probability');
  assert.equal(u.searchParams.get('timezone'), 'Asia/Ho_Chi_Minh');
  assert.equal(u.searchParams.get('forecast_days'), '1');
});

test('rounds temp and max/min', () => {
  const w = parseWeather(fixture, '2026-12-01T14:37');
  assert.equal(w.status, 'ok');
  assert.equal(w.temp, 24);
  assert.equal(w.max, 27);
  assert.equal(w.min, 21);
});

test('rainAt is first hour ≥50 after now', () => {
  // 14:00 is 50 but already started; 15:00=40, 17:00=55
  assert.equal(parseWeather(fixture, '2026-12-01T14:37').rainAt, '17:00');
});

test('rainAt counts the current hour only if it has not started', () => {
  assert.equal(parseWeather(fixture, '2026-12-01T14:00').rainAt, '14:00');
});

test('ignores past hours', () => {
  assert.equal(parseWeather(fixture, '2026-12-01T18:10').rainAt, null);
});

test('rainAt null when none ≥50', () => {
  const dry = structuredClone(fixture);
  dry.hourly.precipitation_probability = dry.hourly.precipitation_probability.map(() => 10);
  assert.equal(parseWeather(dry, '2026-12-01T08:00').rainAt, null);
});

test('code 61 → rain label; 3 → overcast', () => {
  assert.equal(describeCode(61).label, 'Rain');
  assert.equal(describeCode(3).label, 'Overcast');
  assert.equal(parseWeather(fixture, '2026-12-01T14:37').label, 'Overcast');
});

test('unknown code fallback', () => {
  assert.deepEqual(describeCode(1234), { emoji: '🌡️', label: '—' });
});

test('poller failure keeps last values, marks unavailable', async () => {
  const results = [{ ok: true, json: async () => fixture }, { ok: false, status: 503 }];
  const updates = [];
  const p = createWeatherPoller({ config, fetchFn: async () => results.shift(), onUpdate: (s) => updates.push(s) });
  await p.pollOnce();
  await p.pollOnce();
  assert.equal(updates[1].status, 'unavailable');
  assert.equal(updates[1].temp, 24);
  assert.equal(updates[1].updatedAt, updates[0].updatedAt);
});

test('poller: no data yet and offline → unavailable without values', async () => {
  const updates = [];
  const p = createWeatherPoller({ config, fetchFn: async () => { throw new Error('offline'); }, onUpdate: (s) => updates.push(s) });
  await p.pollOnce();
  assert.equal(updates[0].status, 'unavailable');
  assert.equal(updates[0].temp, null);
});
