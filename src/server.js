import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { keyMatches } from './config.js';
import { cleanMove } from './board.js';

const ACTIONS = new Set(['prev', 'playpause', 'next', 'voldown', 'volup']);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const PING_MS = 25e3;
const MAX_BODY = 4096;

function send(res, status, body = '', type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

async function serveFile(res, publicDir, relPath) {
  const root = normalize(publicDir + sep);
  const full = normalize(join(root, relPath));
  if (!full.startsWith(root)) return send(res, 404, 'not found');
  try {
    const body = await readFile(full);
    send(res, 200, body, TYPES[extname(full)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'not found');
  }
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

export function createServer({ config, hub, media, board, publicDir, pingMs = PING_MS }) {
  return http.createServer(async (req, res) => {
    // Nothing a client sends may take the process down.
    try {
      await handle(req, res);
    } catch {
      if (!res.headersSent) send(res, 500, 'error');
      else res.end();
    }
  });

  async function handle(req, res) {
    let url;
    let path;
    try {
      url = new URL(req.url, 'http://local');
      path = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'bad request');
    }
    const authed = keyMatches(url.searchParams.get('key'), config.key);

    if (path === '/' || path === '/index.html') {
      if (!authed) return send(res, 403, 'forbidden');
      return serveFile(res, publicDir, 'index.html');
    }

    if (path.startsWith('/api/')) {
      if (!authed) return send(res, 403, 'forbidden');

      if (path === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        });
        const push = () => res.write(`data: ${JSON.stringify(hub.snapshot())}\n\n`);
        push();
        const off = hub.subscribe(push);
        // A named event (not a comment) so the page can tell the link is alive.
        const ping = setInterval(() => res.write(`event: ping\ndata: ${Date.now()}\n\n`), pingMs);
        req.on('close', () => { off(); clearInterval(ping); });
        return;
      }

      const m = /^\/api\/media\/([a-z]+)$/.exec(path);
      if (m) {
        if (req.method !== 'POST') return send(res, 405, 'method not allowed');
        if (!ACTIONS.has(m[1])) return send(res, 400, 'unknown action');
        let state = await media.command(m[1]);
        // A single slow reply isn't proof the helper is down; the helper
        // reports that itself (via the hub). Answer with the last known state.
        if (state.status === 'unavailable' && hub.snapshot().media) state = hub.snapshot().media;
        return send(res, 200, JSON.stringify(state), 'application/json');
      }
      const b = /^\/api\/board\/(\d+)$/.exec(path);
      if (b && board) {
        if (req.method !== 'POST') return send(res, 405, 'method not allowed');
        const move = cleanMove(await readJson(req));
        if (!move) return send(res, 400, 'bad move');
        const status = await board.move(Number(b[1]), move);
        return send(res, status >= 200 && status < 300 ? 200 : 502, JSON.stringify({ status }), 'application/json');
      }
      return send(res, 404, 'not found');
    }

    if (req.method !== 'GET') return send(res, 405, 'method not allowed');
    return serveFile(res, publicDir, path);
  }
}
