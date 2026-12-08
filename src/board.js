// The todo board from DauBap (GET /board on its API). The phone never talks to DauBap: this server polls it,
// pushes the board through the usual stream, and forwards card moves (PATCH /board/:id) with DauBap's token.
// No timestamps in the board state, so the hub only pushes when the board really changed.
const INTERVAL_MS = 30e3;
const DONE_SHOWN = 20;
const STAGES = new Set(['todo', 'doing', 'done', 'dropped']);

function card(c) {
  return {
    id: c.id,
    what: c.what,
    priority: c.priority,
    why: c.why,
    due: c.due,
    source: c.source,
    sourceStatus: c.source_status,
    person: c.person,
  };
}

export function parseBoard(json) {
  return {
    status: 'ok',
    todo: (json.todo || []).map(card),
    doing: (json.doing || []).map(card),
    done: (json.done || []).slice(0, DONE_SHOWN).map(card),
  };
}

// A move from the page: { stage?, priority? }. Returns the body to send to DauBap, or null if invalid.
export function cleanMove(body) {
  if (!body || typeof body !== 'object') return null;
  const out = {};
  if (body.stage !== undefined) {
    if (!STAGES.has(body.stage)) return null;
    out.stage = body.stage;
  }
  if (body.priority !== undefined) {
    if (typeof body.priority !== 'number' || !Number.isFinite(body.priority)) return null;
    out.priority = body.priority;
  }
  return Object.keys(out).length ? out : null;
}

export function createBoard({ config, fetchFn = fetch, onUpdate }) {
  const base = (config.daubapUrl || 'http://127.0.0.1:18787').replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${config.daubapToken}`, 'Content-Type': 'application/json' };
  let last = config.daubapToken
    ? { status: 'unavailable', todo: [], doing: [], done: [] }
    : { status: 'off', todo: [], doing: [], done: [] };
  let timer = null;

  async function pollOnce() {
    if (!config.daubapToken) return last;
    try {
      const res = await fetchFn(`${base}/board`, { headers, signal: AbortSignal.timeout(10e3) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      last = parseBoard(await res.json());
    } catch {
      last = { ...last, status: 'unavailable' };
    }
    onUpdate(last);
    return last;
  }

  async function move(id, body) {
    if (!config.daubapToken) return 503;
    let status;
    try {
      const res = await fetchFn(`${base}/board/${id}`, {
        method: 'PATCH', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10e3),
      });
      status = res.status;
    } catch {
      status = 502;
    }
    await pollOnce(); // the page shows the truth, whether the move worked or not
    return status;
  }

  return {
    start() {
      if (timer || !config.daubapToken) { onUpdate(last); return; }
      pollOnce();
      timer = setInterval(pollOnce, INTERVAL_MS);
    },
    stop() { clearInterval(timer); timer = null; },
    pollOnce,
    move,
  };
}
