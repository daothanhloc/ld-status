import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { keyMatches } from './config.js';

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

export function createServer({ config, hub, media, publicDir }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'bad path');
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
        const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
        req.on('close', () => { off(); clearInterval(ping); });
        return;
      }

      const m = /^\/api\/media\/([a-z]+)$/.exec(path);
      if (m) {
        if (req.method !== 'POST') return send(res, 405, 'method not allowed');
        if (!ACTIONS.has(m[1])) return send(res, 400, 'unknown action');
        const state = await media.command(m[1]);
        return send(res, 200, JSON.stringify(state), 'application/json');
      }
      return send(res, 404, 'not found');
    }

    if (req.method !== 'GET') return send(res, 405, 'method not allowed');
    return serveFile(res, publicDir, path);
  });
}
