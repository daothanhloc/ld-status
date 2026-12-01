# Phone Status Dashboard — Design

Date: 2026-12-01
Status: draft, pending approval

## Intent

Turn a spare Android phone into an always-on desk screen next to the user's
Windows PC. At a glance it shows the time, Hanoi weather, and how much of the
Claude plan limits (5-hour and weekly) are used. It also works as a small
remote for whatever music is playing on the PC.

The user works in WSL on Windows, and all server code runs there.

## Goals

- One full-screen, dark, landscape page on the phone (layout "A", below).
- Claude plan usage: 5-hour and weekly, each with %, bar, and reset time.
- Clock and date (phone's own time).
- Weather for Hanoi: current temp + condition, today's max/min, next rain.
- Music: now-playing title/artist/app, and buttons for previous,
  play/pause, next, volume down, volume up, controlling the Windows PC.
- Runs from WSL with one command; optional autostart.

## Non-goals

- No native Android app. The phone just runs a browser.
- No history or charts of usage over time.
- No access from outside the home network.
- No support for multiple users or multiple PCs.

## Anti-goals (failure even if it "works")

- Showing a stale or guessed usage number as if it were current.
- Anyone else on the Wi-Fi being able to control the PC or see usage.
- Breaking or logging out the user's Claude Code login.
- Laggy music buttons (a tap should act within ~300 ms).

## Constraints

- Server in WSL2 (Linux). Windows media control has to go through
  `powershell.exe` on the Windows side.
- WSL2's default NAT networking hides WSL ports from the LAN.
- Plan-limit data has no public API (see Usage source).
- Plain-HTTP LAN pages can't use the Screen Wake Lock API (it needs a secure
  context), so keeping the screen on is done on the phone side.

## Approaches considered

1. **Web dashboard served from WSL** — Node server + one static page; phone
   opens it in a browser. *Chosen by the user.* Fastest to build and change,
   nothing to install on the phone.
2. Native Android app — real kiosk behaviour, but a build/install cycle for
   little gain; a kiosk browser gives most of it.
3. Home Assistant dashboard — powerful, but heavy setup for one screen.

## Screen (layout A, chosen by the user)

Landscape, dark theme:

```
┌───────────────────────────┬──────────────────────┐
│ 14:37                     │ CLAUDE · 5-HOUR  62% │
│ Tue, 1 Dec                │ ████████░░░░░        │
│ ☁️ 24°  Hanoi             │ resets in 1h 48m     │
│ rain at 17:00 · 27°/21°   │ WEEKLY           35% │
│                           │ ████░░░░░░░░         │
│                           │ resets Fri 09:00     │
├───────────────────────────┴──────────────────────┤
│ Blinding Lights            ⏮   ⏯   ⏭   🔉  🔊   │
│ The Weeknd · Spotify                              │
└───────────────────────────────────────────────────┘
```

Behaviour (agreed defaults):

- Clock ticks every second from the phone's clock.
- 5-hour bar colour: normal < 75%, amber 75–89%, red ≥ 90%. Weekly bar
  uses the same thresholds.
- Reset time: relative for 5-hour ("in 1h 48m"), weekday + time for weekly
  ("Fri 09:00"), in the Asia/Ho_Chi_Minh timezone.
- If usage can't be fetched: panel says "usage unavailable" and
  "last updated HH:MM". The last good numbers are dimmed or hidden, never
  shown as live.
- Nothing playing: music bar shows "Nothing playing", and the buttons stay
  usable (play/pause can resume the last player).
- The connection to the server drops: a small "offline" marker; the page
  reconnects on its own.

## How it works

### Components

```
Android phone (browser, kiosk)
        │  HTTP + SSE over Wi-Fi, ?key=SECRET
        ▼
Node server in WSL  ──► Open-Meteo (weather)
   │                ──► Anthropic usage endpoint (plan limits)
   │ stdin/stdout JSON lines
   ▼
powershell.exe media helper (Windows side, long-running)
   └─► Windows media session API + volume keys
```

- **Server**: Node 22+, no web framework needed. Serves the static page,
  an SSE stream of state, and POST endpoints for music actions.
- **Page**: plain HTML/CSS/JS, no build step.
- **Media helper**: a single PowerShell script started once by the server
  and kept running. The server sends it commands and reads replies as JSON
  lines. A new `powershell.exe` per tap/poll is too slow, which is why it
  runs as one long-lived process. If it exits, the server restarts it.

### API

- `GET /?key=…` — the page.
- `GET /api/stream?key=…` — SSE. Sends a full state snapshot on connect and
  whenever any part changes: `{ usage, weather, media, serverTime }`.
- `POST /api/media/{prev|playpause|next|voldown|volup}?key=…` — runs the
  action and returns updated media state.
- Every request without the right key → 403.

### Usage source

Claude Code's `/usage` gets plan limits from an Anthropic OAuth endpoint
(as of writing, `GET https://api.anthropic.com/api/oauth/usage` with
`Authorization: Bearer <accessToken>` and header
`anthropic-beta: oauth-2025-04-20`). The response includes `five_hour` and
`seven_day` objects with a utilization percentage and a `resets_at`
timestamp. **This is undocumented. The first build step is to confirm the
exact request and response on the user's machine.**

- Token: read `~/.claude/.credentials.json` inside WSL on every poll (Claude
  Code may have refreshed it).
- The dashboard **never refreshes or rewrites the token itself**. Refreshing
  would rotate the refresh token and could log Claude Code out (anti-goal).
- If the token is expired or the call fails → "usage unavailable" state,
  with a short reason (e.g. "login expired — open Claude Code"). Expected
  after several idle hours without Claude Code; accepted by the user.
- Poll every 60 s; back off to 5 min after repeated failures.
- If the response also has a model-specific weekly limit (e.g. Opus or
  Sonnet), show it as a small third line under the weekly bar. *(Builder's
  call, recorded.)*

**Plan limits are required (user decision).** Shipping without the usage
panel is not acceptable.

**Fallback if the endpoint doesn't work when tested:** use Claude Code's
status line. If Claude Code passes plan-limit data to a status-line script
(confirm this during the same test), add a tiny status-line script to the
user's Claude Code settings. It writes those numbers to a local file, and
the server reads that file. If the user already has a status line, wrap it
so their existing output is kept. In this mode the numbers only update while
Claude Code is in use, so the panel shows "last updated HH:MM". If neither
source works, stop and ask the user before going further.

### Weather source

Open-Meteo forecast API, no key. Hanoi: lat 21.03, lon 105.85, timezone
`Asia/Ho_Chi_Minh`. Request current temperature + weather code, today's
max/min, and hourly precipitation probability. Show "rain at HH:00" for the
first upcoming hour today with ≥ 50% chance; otherwise omit. Map weather
codes to an emoji + short label. Poll every 15 min.

### Music

- Now playing: Windows `GlobalSystemMediaTransportControlsSessionManager`
  (current session): title, artist, source app, playing/paused. Poll about
  every 2 s via the helper.
- prev / play-pause / next: through the current media session. If there's
  no session, send the matching media key instead.
- Volume up/down: send the Windows volume keys (one step per tap).

### Security

- Server listens on the LAN, port 8787 (configurable).
- On first run, generate a random secret, save it in a local config file
  (git-ignored), and print the full URL with `?key=`. Also print it as a QR
  code in the terminal so the phone can scan it.
- No HTTPS. Traffic stays on the home LAN.

### Networking (WSL → phone)

The user is an admin on a personal (not work-managed) PC, so the
`.wslconfig` change, firewall rules and PowerShell media API are all
available.

Primary: WSL mirrored networking. Add `networkingMode=mirrored` under
`[wsl2]` in `%UserProfile%\.wslconfig`, run `wsl --shutdown`, and allow
inbound TCP 8787 in the Windows/Hyper-V firewall. Fallback (older Windows):
`netsh interface portproxy` to the WSL IP plus a firewall rule. The README
documents both, with exact commands.

### Phone setup (README)

- Main: Fully Kiosk Browser (free) pointed at the URL, with keep screen on
  and start on boot enabled. *(Builder's call: on plain HTTP, Chrome's
  "Add to Home screen" usually keeps the browser bars visible.)*
- Fallback: Chrome tab + Android "Stay awake" developer option while
  charging.
- Phone age is unknown, so keep the page JS/CSS conservative (no
  bleeding-edge features).

### Running

The dashboard only needs to run **while WSL is running** (user decision).
It doesn't need to start at Windows boot or keep WSL awake.

- `npm start` in WSL starts everything.
- README steps to start it automatically with WSL (systemd user service).
  Calling `powershell.exe` from a systemd-started process breaks on some
  setups. Check this on the user's machine; if it breaks, start the server
  from the shell profile instead (with a guard so it only runs once).

## Calls made by Claude (not explicitly chosen by the user)

- Node 22+, no framework, plain HTML/JS page, SSE for updates.
- One long-running PowerShell helper rather than one process per action.
- Never refresh the Claude token ourselves.
- Port 8787, secret key in the URL, QR code printed in the terminal.
- Fully Kiosk as the main phone setup.
- Model-specific weekly line when present.

## Testing

- Unit tests for the pure logic: usage response parsing and the
  unavailable/expired states, threshold colour, reset-time formatting,
  weather code mapping and "next rain" choice, key check.
- The media helper and the real usage endpoint are checked by hand on the
  user's machine (they need Windows and a real login).

## Left to the builder

- File layout, test framework, SSE vs. short-poll details, exact styling
  beyond layout A and the dark theme.
- Weather emoji mapping and label wording.
- QR code library choice.
