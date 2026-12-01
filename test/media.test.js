import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createMedia, friendlyApp } from '../src/media.js';

test('friendlyApp shortens Windows app ids', () => {
  assert.equal(friendlyApp('Spotify.exe'), 'Spotify');
  assert.equal(friendlyApp('SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify'), 'Spotify');
  assert.equal(friendlyApp('Chrome'), 'Chrome');
  assert.equal(friendlyApp('chrome.exe'), 'Chrome');
  assert.equal(friendlyApp('MSEdge'), 'Edge');
  assert.equal(friendlyApp('308046B0AF4A39CB'), 'Firefox');
  assert.equal(friendlyApp('Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'), 'Media Player');
  assert.equal(friendlyApp('foobar2000.exe'), 'foobar2000');
  assert.equal(friendlyApp(''), '');
});

test('raw app id from helper is shown friendly', async () => {
  const children = [];
  const spawnFn = () => {
    const c = new EventEmitter();
    c.stdout = new PassThrough();
    c.stdin = { write(line) { const r = JSON.parse(line); c.stdout.write(JSON.stringify({ id: r.id, ok: true, media: { status: 'playing', title: 't', artist: 'a', app: 'Spotify.exe' } }) + '\n'); } };
    c.kill = () => {};
    children.push(c);
    return c;
  };
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {}, pollMs: 1e8 });
  m.start();
  assert.equal((await m.command('next')).app, 'Spotify');
  m.stop();
});

const PLAYING = { status: 'playing', title: 'Song', artist: 'Band', app: 'Spotify' };

// A fake powershell child: records requests; `reply` answers them.
function fakeSpawner({ autoReply = true } = {}) {
  const children = [];
  const spawnFn = (cmd, args) => {
    const child = new EventEmitter();
    child.cmd = cmd;
    child.args = args;
    child.requests = [];
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = {
      write(line) {
        const req = JSON.parse(line);
        child.requests.push(req);
        if (autoReply) child.reply({ id: req.id, ok: true, media: { ...PLAYING, title: req.cmd } });
        return true;
      },
    };
    child.reply = (obj) => child.stdout.write(JSON.stringify(obj) + '\r\n');
    child.kill = () => {};
    children.push(child);
    return child;
  };
  return { spawnFn, children };
}

const tick = () => new Promise((r) => setImmediate(r));

test('spawns powershell with the windows script path', () => {
  const { spawnFn, children } = fakeSpawner();
  const m = createMedia({ spawnFn, scriptPath: '/x/helper.ps1', toWinPath: () => 'C:\\x\\helper.ps1', command: 'powershell.exe', onUpdate() {} });
  m.start();
  m.stop();
  assert.equal(children[0].cmd, 'powershell.exe');
  assert.deepEqual(children[0].args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\x\\helper.ps1']);
});

test('matches replies by id', async () => {
  const { spawnFn, children } = fakeSpawner({ autoReply: false });
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {}, pollMs: 1e8 });
  m.start();
  const a = m.command('next');
  const b = m.command('volup');
  const [ra, rb] = children[0].requests.filter((r) => r.cmd !== 'state');
  // answer out of order
  children[0].reply({ id: rb.id, ok: true, media: { ...PLAYING, title: 'B' } });
  children[0].reply({ id: ra.id, ok: true, media: { ...PLAYING, title: 'A' } });
  assert.equal((await a).title, 'A');
  assert.equal((await b).title, 'B');
  m.stop();
});

test('reply line with a UTF-8 BOM is still understood', async () => {
  const { spawnFn, children } = fakeSpawner({ autoReply: false });
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {}, pollMs: 1e8 });
  m.start();
  const p = m.command('next');
  const req = children[0].requests.at(-1);
  children[0].stdout.write('﻿' + JSON.stringify({ id: req.id, ok: true, media: { ...PLAYING, title: 'Bài hát' } }) + '\r\n');
  assert.equal((await p).title, 'Bài hát');
  m.stop();
});

test('multi-byte characters split across output chunks are not garbled', async () => {
  const { spawnFn, children } = fakeSpawner({ autoReply: false });
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {}, pollMs: 1e8 });
  m.start();
  const p = m.command('next');
  const req = children[0].requests.at(-1);
  const bytes = Buffer.from(JSON.stringify({ id: req.id, ok: true, media: { ...PLAYING, title: 'Hà Nội' } }) + '\n');
  const cut = bytes.indexOf(Buffer.from('à')) + 1; // split inside the 2-byte "à"
  children[0].stdout.write(bytes.subarray(0, cut));
  children[0].stdout.write(bytes.subarray(cut));
  assert.equal((await p).title, 'Hà Nội');
  m.stop();
});

test('successful reply goes to onUpdate', async () => {
  const { spawnFn } = fakeSpawner();
  const updates = [];
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate: (s) => updates.push(s), pollMs: 1e8 });
  m.start();
  await m.command('playpause');
  m.stop();
  assert.equal(updates.at(-1).title, 'playpause');
});

test('helper error reply → unavailable for that call', async () => {
  const { spawnFn, children } = fakeSpawner({ autoReply: false });
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {}, pollMs: 1e8 });
  m.start();
  const p = m.command('next');
  const req = children[0].requests.at(-1);
  children[0].reply({ id: req.id, ok: false, error: 'boom' });
  assert.equal((await p).status, 'unavailable');
  m.stop();
});

test('timeout → unavailable after 2 s', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { spawnFn } = fakeSpawner({ autoReply: false });
    const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {} });
    m.start();
    const p = m.command('next');
    mock.timers.tick(2000);
    assert.equal((await p).status, 'unavailable');
    m.stop();
  } finally {
    mock.timers.reset();
  }
});

test('helper exit: reports unavailable and respawns with backoff', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { spawnFn, children } = fakeSpawner({ autoReply: false });
    const updates = [];
    const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate: (s) => updates.push(s), pollMs: 1e8 });
    m.start();
    children[0].emit('exit', 1);
    assert.equal(updates.at(-1).status, 'unavailable');
    mock.timers.tick(999);
    assert.equal(children.length, 1);
    mock.timers.tick(1);
    assert.equal(children.length, 2);
    children[1].emit('exit', 1);
    mock.timers.tick(1999);
    assert.equal(children.length, 2);
    mock.timers.tick(1);
    assert.equal(children.length, 3);
    m.stop();
  } finally {
    mock.timers.reset();
  }
});

test('spawn error (ENOENT): unavailable, no throw, single respawn', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { spawnFn, children } = fakeSpawner({ autoReply: false });
    const updates = [];
    const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate: (s) => updates.push(s), pollMs: 1e8 });
    m.start();
    const p = m.command('next');
    const err = Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' });
    children[0].emit('error', err);
    children[0].emit('close', -2);
    assert.equal((await p).status, 'unavailable');
    assert.equal(updates.at(-1).status, 'unavailable');
    mock.timers.tick(1000);
    assert.equal(children.length, 2);
    m.stop();
  } finally {
    mock.timers.reset();
  }
});

test('command while helper is down returns unavailable immediately', async () => {
  const { spawnFn, children } = fakeSpawner({ autoReply: false });
  const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {}, pollMs: 1e8 });
  m.start();
  children[0].emit('exit', 1);
  assert.equal((await m.command('next')).status, 'unavailable');
  m.stop();
});

test('polls state on the interval', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { spawnFn, children } = fakeSpawner();
    const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {} });
    m.start();
    mock.timers.tick(2000);
    mock.timers.tick(2000);
    await tick();
    assert.ok(children[0].requests.filter((r) => r.cmd === 'state').length >= 3);
    m.stop();
  } finally {
    mock.timers.reset();
  }
});

// ---- review fixes ----
import { powershellCommand } from '../src/media.js';

test('powershellCommand: bare name when on PATH, absolute Windows path otherwise', () => {
  const abs = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
  assert.equal(powershellCommand('/usr/bin:/mnt/c/Windows/System32/WindowsPowerShell/v1.0',
    (p) => p === abs), 'powershell.exe');
  assert.equal(powershellCommand('/usr/local/bin:/usr/bin:/bin', () => false), abs);
  assert.equal(powershellCommand(undefined, () => false), abs);
});

test('3 timeouts in a row: helper is killed, reported unavailable, and respawned', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { spawnFn, children } = fakeSpawner({ autoReply: false });
    let killed = 0;
    const updates = [];
    const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate: (s) => updates.push(s), pollMs: 1e8 });
    m.start();
    children[0].kill = () => { killed++; children[0].emit('exit', null); };
    // helper answers its startup request, then hangs: 3 commands time out
    const first = children[0].requests[0];
    children[0].reply({ id: first.id, ok: true, media: PLAYING });
    await tick();
    m.command('next'); m.command('next'); m.command('next');
    mock.timers.tick(2000);
    await tick();
    assert.equal(killed, 1);
    assert.equal(updates.at(-1).status, 'unavailable');
    mock.timers.tick(1000);
    assert.equal(children.length, 2);
    m.stop();
  } finally {
    mock.timers.reset();
  }
});

test('slow cold start is not mistaken for a hang; no reply within 30 s is', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try {
    const { spawnFn, children } = fakeSpawner({ autoReply: false });
    let killed = 0;
    const m = createMedia({ spawnFn, scriptPath: 'h.ps1', toWinPath: (p) => p, onUpdate() {} });
    m.start();
    children[0].kill = () => { killed++; children[0].emit('exit', null); };
    for (let s = 0; s < 29; s++) mock.timers.tick(1000); // polls time out meanwhile
    await tick();
    assert.equal(killed, 0, 'killed during startup');
    mock.timers.tick(1000);
    await tick();
    assert.equal(killed, 1, 'not killed after 30 s of silence');
    m.stop();
  } finally {
    mock.timers.reset();
  }
});
