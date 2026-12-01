import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, keyMatches } from '../src/config.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'ld-status-'));

test('creates file with 48-hex key and Hanoi defaults', () => {
  const p = join(tmp(), 'config.json');
  const c = loadConfig(p);
  assert.match(c.key, /^[0-9a-f]{48}$/);
  assert.equal(c.port, 8787);
  assert.equal(c.city, 'Hanoi');
  assert.equal(c.lat, 21.03);
  assert.equal(c.lon, 105.85);
  assert.equal(c.tz, 'Asia/Ho_Chi_Minh');
  assert.match(c.credentialsPath, /\.claude\/\.credentials\.json$/);
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).key, c.key);
});

test('second load returns same key', () => {
  const p = join(tmp(), 'config.json');
  assert.equal(loadConfig(p).key, loadConfig(p).key);
});

test('existing file overrides port and keeps defaults for the rest', () => {
  const p = join(tmp(), 'config.json');
  writeFileSync(p, JSON.stringify({ key: 'a'.repeat(48), port: 9000 }));
  const c = loadConfig(p);
  assert.equal(c.port, 9000);
  assert.equal(c.key, 'a'.repeat(48));
  assert.equal(c.city, 'Hanoi');
});

test('keyMatches true for exact', () => {
  assert.equal(keyMatches('abc123', 'abc123'), true);
});

test('keyMatches false for null, empty, prefix, wrong case', () => {
  for (const given of [null, undefined, '', 'abc', 'ABC123', 'abc1234']) {
    assert.equal(keyMatches(given, 'abc123'), false, String(given));
  }
});
