import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStateHub } from '../src/state.js';
import { createServer } from '../src/server.js';

const KEY = 'k'.repeat(48);
const publicDir = mkdtempSync(join(tmpdir(), 'ld-public-'));
writeFileSync(join(publicDir, 'index.html'), '<!doctype html><title>t</title>');
writeFileSync(join(publicDir, 'app.js'), 'console.log(1)');

const calls = [];
const fakeMedia = {
  async command(action) { calls.push(action); return { status: 'playing', title: 'T', artist: 'A', app: 'Spotify' }; },
};

const moves = [];
const fakeBoard = { async move(id, body) { moves.push([id, body]); return id === 404 ? 404 : 200; } };

const hub = createStateHub();
const server = createServer({ config: { key: KEY }, hub, media: fakeMedia, board: fakeBoard, publicDir });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });

// Reads SSE events from a stream as parsed JSON, one per call.
async function sse(path) {
  const ctrl = new AbortController();
  const res = await fetch(base + path, { signal: ctrl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  return {
    res,
    close: () => ctrl.abort(),
    async next(timeoutMs = 500) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const i = buf.indexOf('\n\n');
        if (i >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (line) return JSON.parse(line.slice(6));
          continue;
        }
        const left = deadline - Date.now();
        if (left <= 0) return null;
        const r = await Promise.race([reader.read(), new Promise((res2) => setTimeout(() => res2('timeout'), left))]);
        if (r === 'timeout' || r.done) return null;
        buf += dec.decode(r.value, { stream: true });
      }
    },
  };
}

test('hub snapshot has all parts and serverTime', () => {
  const s = createStateHub().snapshot();
  assert.deepEqual(Object.keys(s).sort(), ['board', 'media', 'serverTime', 'usage', 'weather']);
});

test('hub notifies only on change', () => {
  const h = createStateHub();
  let n = 0;
  const off = h.subscribe(() => n++);
  h.set('weather', { temp: 1 });
  h.set('weather', { temp: 1 });
  h.set('weather', { temp: 2 });
  off();
  h.set('weather', { temp: 3 });
  assert.equal(n, 2);
});

test('403 without key', async () => {
  for (const [method, path] of [['GET', '/'], ['GET', '/api/stream'], ['POST', '/api/media/next'],
    ['GET', '/?key=wrong'], ['POST', '/api/media/next?key=' + KEY.toUpperCase()]]) {
    const res = await fetch(base + path, { method });
    assert.equal(res.status, 403, `${method} ${path}`);
  }
  assert.equal(calls.length, 0);
});

test('page served with key', async () => {
  const res = await fetch(`${base}/?key=${KEY}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
});

test('static assets served without key', async () => {
  const res = await fetch(`${base}/app.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
});

test('no path traversal', async () => {
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json']) {
    const res = await fetch(base + p);
    assert.equal(res.status, 404, p);
  }
});

test('snapshot on connect', async () => {
  const s = await sse(`/api/stream?key=${KEY}`);
  assert.match(s.res.headers.get('content-type'), /text\/event-stream/);
  const first = await s.next();
  s.close();
  assert.deepEqual(Object.keys(first).sort(), ['board', 'media', 'serverTime', 'usage', 'weather']);
});

test('pushes on change, not when unchanged', async () => {
  const s = await sse(`/api/stream?key=${KEY}`);
  await s.next();
  hub.set('weather', { status: 'ok', temp: 25 });
  const ev = await s.next();
  assert.equal(ev.weather.temp, 25);
  hub.set('weather', { status: 'ok', temp: 25 });
  assert.equal(await s.next(200), null);
  s.close();
});

test('media action calls command and returns state', async () => {
  const res = await fetch(`${base}/api/media/next?key=${KEY}`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'playing', title: 'T', artist: 'A', app: 'Spotify' });
  assert.equal(calls.at(-1), 'next');
});

test('400 on unknown action, 405 on GET', async () => {
  assert.equal((await fetch(`${base}/api/media/shutdown?key=${KEY}`, { method: 'POST' })).status, 400);
  assert.equal((await fetch(`${base}/api/media/next?key=${KEY}`)).status, 405);
});

// ---- review fixes ----
import net from 'node:net';

function rawRequest(port, text) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(text));
    let data = '';
    sock.on('data', (d) => { data += d; });
    sock.on('end', () => resolve(data));
    sock.on('error', () => resolve(data));
    setTimeout(() => { sock.destroy(); resolve(data); }, 500);
  });
}

test('malformed request target → 400 and the server stays up', async () => {
  const reply = await rawRequest(server.address().port, 'GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
  assert.match(reply, /^HTTP\/1\.1 400/);
  const res = await fetch(`${base}/?key=${KEY}`);
  assert.equal(res.status, 200);
});

test('unavailable command result falls back to the last known media state', async () => {
  const h = createStateHub();
  h.set('media', { status: 'playing', title: 'Known', artist: '', app: '' });
  const s = createServer({
    config: { key: KEY }, hub: h, publicDir,
    media: { command: async () => ({ status: 'unavailable', title: '', artist: '', app: '' }) },
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${s.address().port}/api/media/next?key=${KEY}`, { method: 'POST' });
    assert.equal((await res.json()).title, 'Known');
  } finally { s.close(); }
});

test('stream sends named ping events the page can see', async () => {
  const s = createServer({ config: { key: KEY }, hub: createStateHub(), media: fakeMedia, publicDir, pingMs: 30 });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const ctrl = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${s.address().port}/api/stream?key=${KEY}`, { signal: ctrl.signal });
    const reader = res.body.getReader();
    let text = '';
    const deadline = Date.now() + 1000;
    while (!text.includes('event: ping') && Date.now() < deadline) {
      text += new TextDecoder().decode((await reader.read()).value);
    }
    assert.match(text, /event: ping\ndata: \d+\n\n/);
  } finally { ctrl.abort(); s.closeAllConnections(); s.close(); }
});

test('board moves need the key, a valid body, and report DauBap failures', async () => {
  const post = (path, body) => fetch(base + path, { method: 'POST', body });
  assert.equal((await post('/api/board/7', '{"stage":"done"}')).status, 403);
  const ok = await post(`/api/board/7?key=${KEY}`, '{"stage":"doing","priority":71}');
  assert.equal(ok.status, 200);
  assert.deepEqual(moves.at(-1), [7, { stage: 'doing', priority: 71 }]);
  assert.equal((await post(`/api/board/7?key=${KEY}`, '{"stage":"nope"}')).status, 400);
  assert.equal((await post(`/api/board/7?key=${KEY}`, 'not json')).status, 400);
  assert.equal((await post(`/api/board/7?key=${KEY}`, 'x'.repeat(5000))).status, 400);
  assert.equal((await post(`/api/board/404?key=${KEY}`, '{"stage":"done"}')).status, 502);
  assert.equal((await fetch(`${base}/api/board/7?key=${KEY}`)).status, 405);
});
