# Phone Status Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Node server in WSL that serves a full-screen dark landscape page to an Android phone. The page shows the clock, Hanoi weather, and Claude plan limits (5-hour and weekly), and controls music on the Windows PC.

**Architecture:** The Node server polls three sources: the Anthropic usage endpoint (falling back to a status-line file), Open-Meteo, and a long-running `powershell.exe` media helper. It merges them in a state hub and pushes snapshots to the page over SSE. The page is plain HTML/JS with no build step; pure formatting logic lives in one ES module shared by the page and the tests.

**Tech Stack:** Node 22+ (ESM, built-in `fetch`, `node:test`), `qrcode-terminal`, PowerShell 5.1 (Windows side), plain HTML/CSS/JS.

**Spec:** `docs/superpowers/specs/2026-12-01-phone-status-dashboard-design.md`

## Global Constraints

- Node ≥ 22, `"type": "module"`. Only runtime dependency: `qrcode-terminal`.
- Port 8787 by default. `/` and all `/api/*` routes require `?key=<secret>`; a wrong or missing key → HTTP 403. Static assets (JS/CSS, which hold no data) don't need the key.
- Never refresh, rewrite or otherwise touch the Claude OAuth token; only read `~/.claude/.credentials.json`.
- Usage poll every 60 s, back off to 300 s after 3 consecutive failures. Weather every 15 min. Media state every 2 s.
- Bar levels: `ok` < 75, `warn` 75–89, `crit` ≥ 90 (percent).
- Timezone for display: `Asia/Ho_Chi_Minh`. Hanoi: lat 21.03, lon 105.85.
- "Rain at HH:00": first upcoming hour today with precipitation probability ≥ 50%.
- Stale or failed usage is never shown as live: UI shows "usage unavailable" + "last updated HH:MM".
- Page JS/CSS stays conservative (ES2019-level syntax inside the browser, no CSS nesting) for older phones.
- The work is written on macOS but runs in WSL on Windows. Steps marked **[ON WSL]** must be run by the user on their PC.

## Review Focus

1. **Credentials file missing, unreadable or malformed JSON:** usage shows `unavailable` with reason "not logged in"; the server doesn't crash. (Task 4 test `missing credentials`.)
2. **`resets_at` null or already in the past:** the label shows "resetting…", never a negative or "NaN" duration. (Task 2 test `past reset`.)
3. **`powershell.exe` missing or the helper crashes:** media shows `unavailable`; the server keeps serving; the helper restarts with backoff. (Task 7 test `helper exit`.)
4. **Server restarts while the phone is connected:** the page reconnects by itself and gets a full snapshot on connect. (Task 6 test `snapshot on connect`; Task 8 manual check.)
5. **Utilization outside 0–100, or missing:** clamped to 0–100; a missing window is `null` and that row is hidden. (Task 4 test `clamps utilization`.)

---

### Task 1: Scaffold + probe the usage endpoint **[checkpoint with user]**

**Files:**
- Create: `package.json`, `.gitignore`, `scripts/probe-usage.js`

**Interfaces:**
- Produces: `npm test` (runs `node --test test/`), `npm start` (runs `node src/main.js`), `npm run probe`.

- [ ] **Step 1:** `git init`. Create `package.json` (`name: ld-status`, `type: module`, `engines.node: ">=22"`, scripts above, dependency `qrcode-terminal`). `.gitignore`: `node_modules/`, `config.json`, `.superpowers/`, `usage-statusline.json`.
- [ ] **Step 2:** Write `scripts/probe-usage.js`. It reads `~/.claude/.credentials.json`, takes `claudeAiOauth.accessToken` and `expiresAt`, then calls `GET https://api.anthropic.com/api/oauth/usage` with headers `Authorization: Bearer <token>`, `anthropic-beta: oauth-2025-04-20`, `Content-Type: application/json`. It prints the HTTP status and the response JSON with any token-like strings redacted, and prints whether the token is expired. It never prints the token.
- [ ] **Step 3:** `npm install`, commit (`chore: scaffold and usage probe`).
- [ ] **Step 4 [ON WSL]:** Ask the user to copy the repo into WSL and run `npm install && npm run probe`, then paste the output.
- [ ] **Step 5:** Record the result in a short note at the top of `src/usage.js` (Task 4). Compare the actual field names with what Task 4 assumes (`five_hour`, `seven_day`, `seven_day_<model>`, each `{utilization, resets_at}`). If they differ, adjust Task 4's test fixtures before writing them. If the request fails (non-2xx, not because of an expired token), mark **Task 10 as required** and the API source as disabled by default. If both fail later, stop and ask the user (spec).

### Task 2: Shared formatting module

**Files:**
- Create: `public/format.js`
- Test: `test/format.test.js`

**Interfaces:**
- Produces (named exports, ES module usable in browser and Node):
  - `levelFor(pct: number) -> 'ok'|'warn'|'crit'`
  - `formatRelative(resetsAtMs: number|null, nowMs: number) -> string` (e.g. `"in 1h 48m"`, `"in 12m"`, `"resetting…"`)
  - `formatWeekly(resetsAtMs: number|null, tz: string) -> string` (e.g. `"Fri 09:00"`, or `"resetting…"` when null)
  - `formatClock(ms: number, tz: string) -> {time: "14:37", date: "Tue, 1 Dec"}`

- [ ] **Step 1: Write failing tests**

```js
test('levels', () => {
  assert.equal(levelFor(74.9), 'ok'); assert.equal(levelFor(75), 'warn');
  assert.equal(levelFor(89.9), 'warn'); assert.equal(levelFor(90), 'crit');
});
test('relative', () => {
  const now = Date.UTC(2026, 11, 1, 7, 0);
  assert.equal(formatRelative(now + (108 * 60e3), now), 'in 1h 48m');
  assert.equal(formatRelative(now + (12 * 60e3), now), 'in 12m');
});
test('past reset', () => {
  const now = Date.UTC(2026, 11, 1, 7, 0);
  assert.equal(formatRelative(now - 1000, now), 'resetting…');
  assert.equal(formatRelative(null, now), 'resetting…');
});
test('weekly', () => {
  // 2026-12-04 02:00 UTC = Fri 09:00 in Hanoi
  assert.equal(formatWeekly(Date.UTC(2026, 11, 4, 2, 0), 'Asia/Ho_Chi_Minh'), 'Fri 09:00');
});
test('clock', () => {
  assert.deepEqual(formatClock(Date.UTC(2026, 11, 1, 7, 37), 'Asia/Ho_Chi_Minh'), { time: '14:37', date: 'Tue, 1 Dec' });
});
```

- [ ] **Step 2:** `npm test` → FAIL (module not found).
- [ ] **Step 3:** Implement with `Intl.DateTimeFormat('en-GB', {timeZone, ...})`, 24-hour time.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: shared formatting helpers`.

### Task 3: Config + key check

**Files:**
- Create: `src/config.js`
- Test: `test/config.test.js`

**Interfaces:**
- Produces:
  - `loadConfig(path: string) -> Config`, where `Config = {port, key, city, lat, lon, tz, credentialsPath, statuslineFile}`. If the file is missing, it writes one with `key = randomBytes(24).toString('hex')` and these defaults: port 8787, city "Hanoi", lat 21.03, lon 105.85, tz "Asia/Ho_Chi_Minh", credentialsPath `~/.claude/.credentials.json`, statuslineFile `<repo>/usage-statusline.json`. Values in an existing file override the defaults.
  - `keyMatches(given: string|null, key: string) -> boolean`. Uses constant-time comparison; returns false for null, empty, or different-length input.

- [ ] **Step 1: Failing tests** (use a temp dir): `creates file with 48-hex key`, `second load returns same key`, `existing file overrides port`, `keyMatches true for exact`, `keyMatches false for null/""/prefix/wrong case`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement (`crypto.timingSafeEqual`).
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: config with generated access key`.

### Task 4: Usage source

**Files:**
- Create: `src/usage.js`
- Test: `test/usage.test.js`, `test/fixtures/usage-ok.json` (from the Task 1 probe, redacted)

**Interfaces:**
- Produces:
  - `UsageState = {status: 'ok'|'unavailable', fiveHour: Window|null, sevenDay: Window|null, modelWeekly: (Window & {label: string})|null, source: 'api'|'statusline', updatedAt: number|null, reason: string|null}`, where `Window = {pct: number, resetsAt: number|null}` (ms epoch).
  - `parseUsageResponse(json: object) -> {fiveHour, sevenDay, modelWeekly}`. `modelWeekly` comes from the first non-null `seven_day_<model>` key, with label `"Opus weekly"` / `"Sonnet weekly"` (capitalized model name + " weekly").
  - `readToken(path: string, nowMs: number) -> {token: string}|{error: 'not logged in'|'login expired — open Claude Code'}`.
  - `createUsagePoller({config, fetchFn = fetch, now = Date.now, onUpdate: (UsageState) => void}) -> {start(), stop(), pollOnce(): Promise<UsageState>}`. Tries the API first; if the API is disabled or fails, it reads `config.statuslineFile` (Task 10 format) if present. On failure it keeps the last good windows but sets `status: 'unavailable'`. Interval: 60 s, or 300 s after 3 consecutive failures; resets to 60 s on success.

- [ ] **Step 1: Failing tests**
  - `parses fixture`: `fiveHour.pct` and `sevenDay.pct` match the fixture; `resetsAt` is a number.
  - `clamps utilization`: `{five_hour:{utilization:130,resets_at:null}}` → `pct 100`; `-5` → `0`; missing `seven_day` → `sevenDay === null`.
  - `model weekly`: `seven_day_opus:{utilization:40,...}` → `modelWeekly.label === 'Opus weekly'`.
  - `missing credentials`: nonexistent path → `{error:'not logged in'}`; malformed JSON → same.
  - `expired token`: `expiresAt` < now → `{error:'login expired — open Claude Code'}`.
  - `poll failure keeps last good, marks unavailable`: fake `fetchFn` returns ok, then 500 → second state `status:'unavailable'`, `updatedAt` unchanged from the first poll.
  - `never writes credentials`: after polls, the credentials file's mtime and content are unchanged.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement. Same request as the Task 1 probe.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: Claude plan usage poller`.

### Task 5: Weather

**Files:**
- Create: `src/weather.js`
- Test: `test/weather.test.js`, `test/fixtures/open-meteo.json` (hand-made, about 24 hourly entries)

**Interfaces:**
- Produces:
  - `WeatherState = {status:'ok'|'unavailable', temp: number, label: string, emoji: string, max: number, min: number, rainAt: string|null, updatedAt: number}` (`rainAt` like `"17:00"`)
  - `weatherUrl(config) -> string` with `current=temperature_2m,weather_code`, `daily=temperature_2m_max,temperature_2m_min`, `hourly=precipitation_probability`, `timezone=Asia/Ho_Chi_Minh`, `forecast_days=1`.
  - `parseWeather(json, nowLocalIso: string) -> WeatherState`
  - `describeCode(code: number) -> {emoji, label}` (WMO codes; unknown → `{emoji:'🌡️', label:'—'}`)
  - `createWeatherPoller({config, fetchFn, onUpdate}) -> {start(), stop()}` (every 15 min; on failure keeps last values with `status:'unavailable'`)
- [ ] **Step 1: Failing tests:** `rounds temp`; `rainAt first hour ≥50 after now` (fixture: 15:00=40, 17:00=55, 18:00=80; now 14:37 → `"17:00"`); `rainAt null when none ≥50`; `ignores past hours` (now 18:10 → `null` when only 17:00 was ≥50); `code 61 → rain label`; `unknown code fallback`.
- [ ] **Step 2:** FAIL → **Step 3:** implement → **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: Open-Meteo weather`.

### Task 6: State hub + HTTP server + SSE

**Files:**
- Create: `src/state.js`, `src/server.js`
- Test: `test/server.test.js`

**Interfaces:**
- Consumes: `keyMatches` (Task 3); `UsageState`, `WeatherState`, `MediaState` shapes.
- Produces:
  - `createStateHub() -> {set(part: 'usage'|'weather'|'media', value), snapshot(): {usage, weather, media, serverTime}, subscribe(fn): unsubscribe}`. `set` notifies subscribers only when the value changes (JSON comparison).
  - `createServer({config, hub, media: {command(action): Promise<MediaState>}, publicDir}) -> http.Server` (not listening). Routes:
    - `GET /` → `public/index.html`; `GET /<file>` → static files from `publicDir` (no path traversal). The key is needed for `/` and the API routes only; static assets don't need it (they hold no data).
    - `GET /api/stream?key=` → `text/event-stream`. Sends `data: <snapshot JSON>` immediately, then on each change; `: ping` comment every 25 s.
    - `POST /api/media/:action?key=` with action in `prev|playpause|next|voldown|volup` → 200 + MediaState JSON; unknown action → 400.
    - Missing or wrong key → 403.
- [ ] **Step 1: Failing tests** (listen on port 0, use `fetch`):
  - `403 without key` for `/`, `/api/stream`, `/api/media/next`.
  - `snapshot on connect`: SSE first event parses to an object with keys `usage, weather, media, serverTime`.
  - `pushes on change`: `hub.set('weather', {...})` → the next SSE event contains it.
  - `no push when unchanged`.
  - `media action calls command`: fake media records `'next'`; response is the fake MediaState.
  - `400 on unknown action`.
  - `no path traversal`: `GET /../package.json` → 404.
- [ ] **Step 2:** FAIL → **Step 3:** implement with `node:http` → **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: http server with SSE state stream`.

### Task 7: Windows media helper

**Files:**
- Create: `windows/media-helper.ps1`, `src/media.js`
- Test: `test/media.test.js`

**Interfaces:**
- Produces:
  - Helper protocol (JSON lines). Request on stdin: `{"id":N,"cmd":"state"|"prev"|"playpause"|"next"|"voldown"|"volup"}`. Reply on stdout: `{"id":N,"ok":true,"media":{"status":"playing"|"paused"|"none","title":"","artist":"","app":""}}` or `{"id":N,"ok":false,"error":"..."}`.
  - `MediaState = {status:'playing'|'paused'|'none'|'unavailable', title, artist, app}`
  - `createMedia({spawnFn = child_process.spawn, scriptPath, onUpdate}) -> {start(), stop(), command(action): Promise<MediaState>}`. Spawns `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <wslpath -w scriptPath>` once and polls `state` every 2 s. Each request times out after 2 s → `unavailable`. On exit or spawn error it calls `onUpdate({status:'unavailable',...})` and respawns after 1 s, 2 s, 4 s … up to 30 s.
- PowerShell helper: load WinRT `Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager` (PowerShell 5.1 + an `AsTask` await helper). `state` reads the current session's `TryGetMediaPropertiesAsync` + `GetPlaybackInfo`. `prev/playpause/next` use `TrySkipPrevious/TryTogglePlayPause/TrySkipNext`; when there's no session they send media keys `0xB1/0xB3/0xB0` via `keybd_event`. `voldown/volup` send `0xAE/0xAF`. After an action, reply with the fresh state. Read stdin line by line; write output with `[Console]::Out.WriteLine` + flush.
- `app` field: shorten `SourceAppUserModelId` to a friendly name (`Spotify.exe`/`SpotifyAB…` → "Spotify", `chrome`/`msedge` → "Chrome"/"Edge", otherwise the id without its `.exe` suffix).
- [ ] **Step 1: Failing tests** (fake `spawnFn` returning an EventEmitter with fake stdin/stdout streams):
  - `matches replies by id`: two concurrent commands each resolve with their own reply.
  - `timeout → unavailable` after 2 s (use `mock.timers`).
  - `helper exit`: child emits `exit` → `onUpdate` gets `status:'unavailable'`, and `spawnFn` is called again after 1 s.
  - `spawn error (ENOENT)`: same as exit, no throw.
- [ ] **Step 2:** FAIL → **Step 3:** implement `src/media.js` + `windows/media-helper.ps1` → **Step 4:** PASS.
- [ ] **Step 5 [ON WSL]:** User runs `node -e` one-liner (provided in README "Troubleshooting") that starts the helper and sends `state`, `playpause`, `volup` while Spotify or YouTube is playing. Expected: correct title; playback toggles; volume goes up one step; each action under ~300 ms after warm-up.
- [ ] **Step 6:** Commit `feat: Windows media control helper`.

### Task 8: Dashboard page (layout A)

**Files:**
- Create: `public/index.html`, `public/style.css`, `public/app.js`
- (Uses `public/format.js` from Task 2.)

**Interfaces:**
- Consumes: SSE snapshot `{usage, weather, media, serverTime}`; `POST /api/media/:action`; `levelFor`, `formatRelative`, `formatWeekly`, `formatClock`.

Layout A per spec: a 2-column top row (clock/date/weather left; 5-hour + weekly right, plus a model-weekly line when present) and a full-width music bar at the bottom with ⏮ ⏯ ⏭ 🔉 🔊. Dark background `#0b0d12`, tiles `#151922`. Bar level colours: ok = accent, warn amber, crit red. The key is taken from `location.search` and added to every API call.

- [ ] **Step 1:** Build the page. States to render:
  - usage `unavailable` → "usage unavailable" + reason + "last updated HH:MM" (or "never"); bars hidden.
  - weather `unavailable` → last values dimmed + "weather offline".
  - media `none` → "Nothing playing", buttons enabled; `unavailable` → "PC media unavailable", buttons disabled.
  - SSE disconnected → small "offline" dot top-right. `EventSource` reconnects by itself.
  - Clock uses the phone's clock via `formatClock(Date.now(), tz)` every second. 5-hour "in Xh Ym" text re-renders every 30 s without new data.
  - Button tap: give visual feedback right away, POST, then apply the returned state.
- [ ] **Step 2:** Manual check on the Mac: `npm start` with a stubbed environment (the media helper fails → shows "PC media unavailable"; usage shows "not logged in"). Open in Chrome DevTools at 800×360 landscape. Expected: layout A, no scrollbars, all text readable. Kill and restart the server → the offline dot appears, then clears within ~5 s.
- [ ] **Step 3:** Commit `feat: dashboard page`.

### Task 9: Main wiring, QR code, README

**Files:**
- Create: `src/main.js`, `README.md`, `systemd/ld-status.service`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1:** `src/main.js`: `loadConfig('./config.json')`, create the hub, the pollers (usage → `hub.set('usage')`, etc.) and media, then `createServer(...).listen(port, '0.0.0.0')`. Print `http://<LAN IP>:<port>/?key=<key>` (first non-internal IPv4) plus `qrcode-terminal` small QR. Handle `SIGTERM`/`SIGINT`: stop the pollers and media helper, close the server.
- [ ] **Step 2:** `README.md` sections, with exact commands:
  - Quick start (`npm install`, `npm start`, scan QR).
  - Networking: `.wslconfig` `[wsl2]` `networkingMode=mirrored` → `wsl --shutdown`; firewall (admin PowerShell): `New-NetFirewallHyperVRule -Name ld-status -DisplayName "ld-status" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 8787` and `New-NetFirewallRule -DisplayName ld-status -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow`. Fallback: `netsh interface portproxy add v4tov4 listenport=8787 connectport=8787 connectaddress=<wsl ip>` (note: the WSL IP changes after a restart).
  - Phone: Fully Kiosk (Start URL, Keep screen on, Start on boot, landscape lock); fallback Chrome + "Stay awake".
  - Autostart with WSL: needs `systemd=true` under `[boot]` in `/etc/wsl.conf`; then `cp systemd/ld-status.service ~/.config/systemd/user/ && systemctl --user enable --now ld-status`. If the media helper reports unavailable under systemd but works with `npm start`, use the shell-profile fallback: add a guarded line to `~/.bashrc` (`pgrep -f "node src/main.js" >/dev/null || (cd ~/ld-status && nohup npm start >/tmp/ld-status.log 2>&1 &)`).
  - Usage panel notes: "login expired — open Claude Code" after idle hours is expected; the status-line fallback (if enabled).
  - Troubleshooting: the media-helper one-liner from Task 7 Step 5; `npm run probe`.
- [ ] **Step 3 [ON WSL]:** End-to-end: `npm start`, scan the QR on the phone, check all four areas show live data and the music buttons work. Restart the server → the phone recovers by itself.
- [ ] **Step 4:** Commit `feat: entrypoint, QR and setup guide`.

### Task 10: Status-line usage fallback (required only if the Task 1 probe failed)

**Files:**
- Create: `statusline/ld-status-statusline.sh`
- Modify: `src/usage.js` (statusline reader), `test/usage.test.js`, `README.md`

**Interfaces:**
- Produces: the file `config.statuslineFile` = `{"capturedAt": <ms>, "raw": <the rate-limit part of Claude Code's status-line input>}`. `readStatuslineFile(path, nowMs) -> UsageState` with `source:'statusline'`, `updatedAt = capturedAt`, `status:'ok'`. The UI still shows "last updated".

- [ ] **Step 1 [ON WSL]:** Capture a real sample. Temporarily set a status line that does `cat > /tmp/sl.json`, use Claude Code once, and paste the file (redacted). Find the rate-limit fields. If there are none, **stop and ask the user** (spec: neither source works).
- [ ] **Step 2: Failing tests:** `reads statusline sample` (fixture from Step 1 → pct/resetsAt correct), `missing statusline file → unavailable "no data yet"`, `poller uses statusline when API fails`.
- [ ] **Step 3:** Implement the reader. Write `ld-status-statusline.sh`: read stdin, write `{capturedAt, raw}` to the file atomically (temp file + `mv`). If the env var `LD_STATUS_WRAP` names the user's previous status-line command, pipe stdin to it and print its output; otherwise print nothing.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** README: how to set `statusLine` in `~/.claude/settings.json` to this script, keeping the existing status line through `LD_STATUS_WRAP`. Claude does **not** edit the user's settings without asking.
- [ ] **Step 6:** Commit `feat: status-line usage fallback`.
