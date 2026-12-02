// Claude plan limits (5-hour and weekly).
//
// Source: the undocumented endpoint Claude Code's /usage uses. The response
// shape below (five_hour / seven_day / seven_day_<model>, each
// {utilization 0-100, resets_at ISO}) is ASSUMED until `npm run probe` is run
// on the user's WSL machine — see the plan, Task 1 step 5.
//
// The login token is only ever read. Refreshing it would rotate the refresh
// token and could log Claude Code out.
import { readFileSync } from 'node:fs';

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const NORMAL_MS = 300e3; // the endpoint is undocumented and rate-limits (429) quickly
const BACKOFF_MS = 900e3;
const BACKOFF_AFTER = 3;
// A missing or expired login is read from a local file, not the API, so it is
// rechecked often and never backs off: the panel returns soon after Claude Code refreshes it.
const LOCAL_RETRY_MS = 60e3;
const MODEL_KEY = /^seven_day_(opus|sonnet|haiku|fable)$/;

function toWindow(raw) {
  if (!raw || typeof raw.utilization !== 'number' || Number.isNaN(raw.utilization)) return null;
  const pct = Math.min(100, Math.max(0, raw.utilization));
  const t = raw.resets_at ? Date.parse(raw.resets_at) : NaN;
  return { pct, resetsAt: Number.isNaN(t) ? null : t };
}

export function parseUsageResponse(json) {
  let modelWeekly = null;
  for (const [key, raw] of Object.entries(json || {})) {
    const m = MODEL_KEY.exec(key);
    const w = m && toWindow(raw);
    if (w) {
      modelWeekly = { ...w, label: m[1][0].toUpperCase() + m[1].slice(1) + ' weekly' };
      break;
    }
  }
  return {
    fiveHour: toWindow(json?.five_hour),
    sevenDay: toWindow(json?.seven_day),
    modelWeekly,
  };
}

export function readToken(path, nowMs) {
  let oauth;
  try {
    oauth = JSON.parse(readFileSync(path, 'utf8')).claudeAiOauth;
  } catch {
    return { error: 'not logged in' };
  }
  if (!oauth || !oauth.accessToken) return { error: 'not logged in' };
  if (oauth.expiresAt && Number(oauth.expiresAt) <= nowMs) {
    return { error: 'login expired — open Claude Code' };
  }
  return { token: oauth.accessToken };
}

export function createUsagePoller({
  config,
  fetchFn = fetch,
  now = Date.now,
  onUpdate,
  readStatusline = () => null, // replaced when the status-line fallback (Task 10) is enabled
}) {
  let last = { status: 'unavailable', fiveHour: null, sevenDay: null, modelWeekly: null,
    source: 'api', updatedAt: null, reason: 'starting' };
  let failures = 0; // API failures in a row; local token errors leave it alone
  let localError = false;
  let timer = null;

  async function fromApi() {
    const tok = readToken(config.credentialsPath, now());
    if (tok.error) return { error: tok.error, local: true };
    let res;
    try {
      res = await fetchFn(USAGE_URL, {
        headers: {
          Authorization: `Bearer ${tok.token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(15e3),
      });
    } catch {
      return { error: 'offline' };
    }
    if (!res.ok) return { error: res.status === 401 ? 'login expired — open Claude Code' : `HTTP ${res.status}` };
    let data;
    try {
      data = parseUsageResponse(await res.json());
    } catch {
      return { error: 'bad response' };
    }
    // Shape not recognised (the endpoint is undocumented and may change).
    if (!data.fiveHour && !data.sevenDay) return { error: 'unexpected response' };
    return { data };
  }

  async function pollOnce() {
    const api = await fromApi();
    let next;
    if (api.data) {
      next = { status: 'ok', ...api.data, source: 'api', updatedAt: now(), reason: null };
    } else {
      const sl = readStatusline(config.statuslineFile, now());
      next = sl && sl.status === 'ok' ? sl : { ...last, status: 'unavailable', reason: api.error };
    }
    localError = next.status !== 'ok' && !!api.local;
    if (next.status === 'ok') failures = 0;
    else if (!localError) failures++;
    last = next;
    onUpdate(next);
    return next;
  }

  function nextDelayMs() {
    if (localError) return LOCAL_RETRY_MS;
    return failures >= BACKOFF_AFTER ? BACKOFF_MS : NORMAL_MS;
  }

  let running = false;
  async function loop() {
    await pollOnce().catch(() => {});
    if (running) timer = setTimeout(loop, nextDelayMs());
  }

  return {
    start() { if (!running) { running = true; loop(); } },
    stop() { running = false; clearTimeout(timer); timer = null; },
    pollOnce,
    nextDelayMs,
  };
}
