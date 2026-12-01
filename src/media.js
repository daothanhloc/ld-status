// Talks to windows/media-helper.ps1, a long-running powershell.exe process,
// over JSON lines. One process for the server's lifetime keeps taps fast.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const UNAVAILABLE = Object.freeze({ status: 'unavailable', title: '', artist: '', app: '' });
const MAX_BACKOFF_MS = 30e3;
const MAX_TIMEOUTS = 3; // in a row, after it has answered once → hung; restart it
const STARTUP_MS = 30e3; // a cold PowerShell start is slow; no answer by then → restart
const WINDOWS_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';

// systemd services don't get WSL's /mnt/c/... PATH entries, so fall back to
// the absolute path of Windows PowerShell.
export function powershellCommand(pathEnv = process.env.PATH, exists = existsSync) {
  const onPath = (pathEnv || '').split(delimiter).some((dir) => dir && exists(join(dir, 'powershell.exe')));
  return onPath ? 'powershell.exe' : WINDOWS_POWERSHELL;
}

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
  command = powershellCommand(),
  pollMs = 2000,
  timeoutMs = 2000,
}) {
  let child = null;
  let timeoutsInARow = 0;
  let ready = false; // the current helper has answered at least once
  let startupTimer = null;

  function restart(proc) {
    proc.kill(); // its exit runs onDown(): report unavailable + respawn
    onDown(proc); // in case the exit event never comes
  }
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
    timeoutsInARow = 0;
    ready = true;
    clearTimeout(startupTimer);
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
    clearTimeout(startupTimer);
    for (const id of [...pending.keys()]) settle(id, UNAVAILABLE);
    onUpdate(UNAVAILABLE);
    if (!running) return;
    respawnTimer = setTimeout(launch, backoffMs);
    backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  }

  function launch() {
    respawnTimer = null;
    timeoutsInARow = 0;
    ready = false;
    const proc = spawnFn(command,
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
    startupTimer = setTimeout(() => { if (child === proc && !ready) restart(proc); }, STARTUP_MS);
    send('state');
  }

  function send(cmd) {
    if (!child) return Promise.resolve(UNAVAILABLE);
    const id = nextId++;
    return new Promise((resolve) => {
      const proc = child;
      const timer = setTimeout(() => {
        settle(id, UNAVAILABLE);
        if (child !== proc || !ready) return; // startup has its own deadline
        timeoutsInARow++;
        if (timeoutsInARow >= MAX_TIMEOUTS) restart(proc);
      }, timeoutMs);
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
      clearTimeout(startupTimer);
      const proc = child;
      child = null;
      for (const id of [...pending.keys()]) settle(id, UNAVAILABLE);
      proc?.kill();
    },
    command: (action) => send(action),
  };
}
