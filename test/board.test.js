import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMove, createBoard, parseBoard } from '../src/board.js';
import { dropPriority, dueLabel } from '../public/format.js';

const raw = {
  todo: [{ id: 1, what: 'Fix prod', priority: 90, why: 'hạn hôm nay', due: null, source: 'jira', source_status: 'In Dev', person: null, url: 'x', extra: 1 }],
  doing: [],
  done: Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, what: `d${i}`, priority: 50, source: 'chat' })),
};

test('board keeps what the page needs, a bounded done column, and no timestamps', () => {
  const b = parseBoard(raw);
  assert.deepEqual(b.todo[0], { id: 1, what: 'Fix prod', priority: 90, why: 'hạn hôm nay', due: null, source: 'jira', sourceStatus: 'In Dev', person: null });
  assert.equal(b.done.length, 20);
  assert.deepEqual(parseBoard(raw), b); // same input, same state: the hub pushes nothing
});

test('moves from the page are validated', () => {
  assert.deepEqual(cleanMove({ stage: 'doing', priority: 72.5 }), { stage: 'doing', priority: 72.5 });
  assert.deepEqual(cleanMove({ stage: 'dropped' }), { stage: 'dropped' });
  assert.equal(cleanMove({ stage: 'later' }), null);
  assert.equal(cleanMove({ priority: 'top' }), null);
  assert.equal(cleanMove({ priority: Infinity }), null);
  assert.equal(cleanMove({}), null);
  assert.equal(cleanMove(null), null);
});

test('polls DauBap with its token and forwards moves', async () => {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', auth: opts.headers.Authorization, body: opts.body });
    return { ok: true, status: 200, json: async () => raw };
  };
  const updates = [];
  const board = createBoard({ config: { daubapUrl: 'http://d/', daubapToken: 't' }, fetchFn, onUpdate: (s) => updates.push(s) });
  await board.pollOnce();
  assert.equal(updates.at(-1).status, 'ok');
  assert.equal(await board.move(1, { stage: 'done' }), 200);
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.auth]), [
    ['GET', 'http://d/board', 'Bearer t'], ['PATCH', 'http://d/board/1', 'Bearer t'], ['GET', 'http://d/board', 'Bearer t'],
  ]);
  assert.equal(calls[1].body, '{"stage":"done"}');
});

test('DauBap down keeps the last board; no token means the board is off', async () => {
  let up = true;
  const fetchFn = async () => { if (!up) throw new Error('down'); return { ok: true, status: 200, json: async () => raw }; };
  const updates = [];
  const board = createBoard({ config: { daubapToken: 't' }, fetchFn, onUpdate: (s) => updates.push(s) });
  await board.pollOnce();
  up = false;
  await board.pollOnce();
  assert.equal(updates.at(-1).status, 'unavailable');
  assert.equal(updates.at(-1).todo[0].what, 'Fix prod');
  const off = [];
  createBoard({ config: {}, fetchFn, onUpdate: (s) => off.push(s) }).start();
  assert.equal(off[0].status, 'off');
});

test('drop priority sits between neighbours', () => {
  assert.equal(dropPriority({ priority: 80 }, { priority: 60 }), 70);
  assert.equal(dropPriority(null, { priority: 90 }), 91);
  assert.equal(dropPriority({ priority: 10 }, null), 9);
  assert.equal(dropPriority(null, null), null);
});

test('due labels', () => {
  const TZ = 'Asia/Ho_Chi_Minh';
  const now = Date.UTC(2026, 11, 8, 3, 0); // 10:00 local
  assert.deepEqual(dueLabel('2026-12-08T02:00:00Z', now, TZ), { text: 'overdue', late: true });
  assert.deepEqual(dueLabel('2026-12-08T10:00:00+07:00', now, TZ), { text: 'today', late: false });
  assert.deepEqual(dueLabel('2026-12-09T17:00:00+07:00', now, TZ), { text: 'tomorrow', late: false });
  assert.deepEqual(dueLabel('2026-12-20T17:00:00+07:00', now, TZ), { text: '20/12', late: false });
  assert.equal(dueLabel(null, now, TZ), null);
});
