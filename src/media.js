// Talks to windows/media-helper.ps1, a long-running powershell.exe process,
// over JSON lines. One process for the server's lifetime keeps taps fast.
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';

const UNAVAILABLE = Object.freeze({ status: 'unavailable', title: '', artist: '', app: '' });
const MAX_BACKOFF_MS = 30e3;

const KNOWN_APPS = [
  [/spotify/i, 'Spotify'],
  [/msedge/i, 'Edge'],
  [/chrome/i, 'Chrome'],
  [/firefox|^308046B0AF4A39CB$/i, 'Firefox'],
  [/zunemusic/i, 'Media Player'],
  [/vlc/i, 'VLC'],
];

// SourceAppUserModelId → short name for the music bar.
export function friendlyApp(id) {
  if (!id) return '';
  const hit = KNOWN_APPS.find(([re]) => re.test(id));
  if (hit) return hit[1];
  return id.split('!').pop().replace(/\.exe$/i, '');
}

function wslToWindowsPath(p) {
  try {
    return execFileSync('wslpath', ['-w', p], { encoding: 'utf8' }).trim();
  } catch {
    return p;
  }
}

export function createMedia({
  spawnFn = spawn,
  scriptPath,
  onUpdate,
  toWinPath = wslToWindowsPath,
  pollMs = 2000,
  timeoutMs = 2000,
}) {
  let child = null;
  let nextId = 1;
  const pending = new Map(); // id -> {resolve, timer}
  let backoffMs = 1000;
  let respawnTimer = null;
  let pollTimer = null;
  let running = false;

  function settle(id, state) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(state);
  }

  function onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.ok && msg.media) {
      backoffMs = 1000;
      const media = { ...msg.media, app: friendlyApp(msg.media.app) };
      onUpdate(media);
      settle(msg.id, media);
    } else {
      settle(msg.id, UNAVAILABLE);
    }
  }

  function onDown(proc) {
    if (child !== proc) return; // already handled (error + close both fire)
    child = null;
    for (const id of [...pending.keys()]) settle(id, UNAVAILABLE);
    onUpdate(UNAVAILABLE);
    if (!running) return;
    respawnTimer = setTimeout(launch, backoffMs);
    backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  }

  function launch() {
    respawnTimer = null;
    const proc = spawnFn('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', toWinPath(scriptPath)],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    child = proc;
    let buf = '';
    proc.stdout.setEncoding('utf8'); // decodes characters split across chunks
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
    });
    proc.stderr?.on('data', () => {}); // drain; PowerShell warnings are not fatal
    proc.stdin.on?.('error', () => {});
    proc.on('error', () => onDown(proc));
    proc.on('exit', () => onDown(proc));
    proc.on('close', () => onDown(proc));
    send('state');
  }

  function send(cmd) {
    if (!child) return Promise.resolve(UNAVAILABLE);
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(id, UNAVAILABLE), timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        child.stdin.write(JSON.stringify({ id, cmd }) + '\n');
      } catch {
        settle(id, UNAVAILABLE);
      }
    });
  }

  return {
    start() {
      if (running) return;
      running = true;
      launch();
      pollTimer = setInterval(() => { send('state'); }, pollMs);
      pollTimer.unref?.(); // the HTTP server keeps the process alive, not this
    },
    stop() {
      running = false;
      clearInterval(pollTimer);
      clearTimeout(respawnTimer);
      const proc = child;
      child = null;
      for (const id of [...pending.keys()]) settle(id, UNAVAILABLE);
      proc?.kill();
    },
    command: (action) => send(action),
  };
}
