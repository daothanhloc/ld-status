# ld-status

Turns an Android phone into a desk screen for your Windows PC:

- clock and date
- Hanoi weather (Open-Meteo, no key)
- Claude plan limits: 5-hour and weekly (plus a model-specific weekly line if your plan has one)
- music remote for the PC: previous, play/pause, next, volume − / +
- a todo board (Kanban) from DauBap, one tap away

The server runs in **WSL**. The phone just opens a web page on your home Wi-Fi.

## 1. Install (in WSL)

Needs Node 22+ (`node --version`). Claude Code must be logged in **inside WSL**
(the usage panel reads `~/.claude/.credentials.json`).

```bash
cd ~
git clone <this repo> ld-status      # or copy the folder, WITHOUT config.json
cd ld-status
npm install
npm test                             # should end with "# fail 0"
```

## 2. Check the two Windows-dependent parts

**Plan limits.** This reads the endpoint Claude Code's `/usage` uses. It isn't
a public API, so check it once:

```bash
npm run probe
```

You want `HTTP 200` and a JSON body with `five_hour` and `seven_day`. The
token is never printed. If you get something else, see "Usage panel" below.

**Music control.** Start something playing (Spotify, YouTube in a browser…), then:

```bash
node --input-type=module -e '
const { createMedia } = await import("./src/media.js");
let ready = false;
const m = createMedia({ scriptPath: "windows/media-helper.ps1", onUpdate: (s) => { ready = ready || s.status !== "unavailable"; } });
const t0 = Date.now();
m.start();
while (!ready && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 250));
console.log(ready ? `helper ready after ${Date.now() - t0} ms` : "helper did NOT start within 30 s");
for (const cmd of ["state", "playpause", "volup"]) {
  const t = Date.now();
  console.log(cmd.padEnd(9), await m.command(cmd), Date.now() - t, "ms");
}
m.stop(); process.exit(0);
'
```

You should see:
- "helper ready after … ms" (a few seconds the first time is normal);
- the track title (play a Vietnamese song once and check the accents come through);
- the music pauses, and the volume goes up one step;
- each action well under 1000 ms.

"did NOT start" or `status: "unavailable"` means PowerShell couldn't start
or failed (see Troubleshooting).

## 3. Let the phone reach WSL (once, Windows side)

WSL2 normally hides its ports from your home network. Switch it to
**mirrored** networking (Windows 11 22H2 or later).

1. In Windows, edit `%UserProfile%\.wslconfig` (create it if missing):

   ```ini
   [wsl2]
   networkingMode=mirrored
   ```

2. In **PowerShell as Administrator**:

   ```powershell
   wsl --shutdown
   # allow the phone in through the WSL (Hyper-V) firewall and the Windows firewall
   New-NetFirewallHyperVRule -Name ld-status -DisplayName "ld-status" -Direction Inbound `
     -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 8787
   New-NetFirewallRule -DisplayName "ld-status" -Direction Inbound -Protocol TCP `
     -LocalPort 8787 -Action Allow -Profile Private
   ```

   Your Wi-Fi network must be set to **Private** in Windows for the second rule to apply.

<details>
<summary>Older Windows without mirrored mode: port proxy instead</summary>

In WSL, `hostname -I` gives the WSL IP. Then in admin PowerShell:

```powershell
netsh interface portproxy add v4tov4 listenport=8787 listenaddress=0.0.0.0 connectport=8787 connectaddress=<WSL IP>
New-NetFirewallRule -DisplayName "ld-status" -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow -Profile Private
```

The WSL IP changes when WSL restarts, so re-run the `netsh` line with the new
IP after a restart. Open the phone on `http://<Windows PC's LAN IP>:8787/?key=…`.
</details>

## 4. Run it

```bash
npm start
```

It prints the phone URL and a QR code. The URL contains a secret key
(generated once and saved in `config.json`), so nobody else on the Wi-Fi can
use it. Keep that URL private. To change the key, delete `config.json` and restart.

The QR code uses the address that looks most like your home network
(`192.168.x` first). If your PC has several network adapters (VPN, Hyper-V,
VirtualBox…), the other addresses are listed under the QR code; if the phone
can't open the URL, try those. If the **only** address is a `172.x` one,
mirrored mode probably isn't on (see step 3).

## 5. Set up the phone

**Main: Fully Kiosk Browser** (free on the Play Store)

1. Settings → Web Content → **Start URL**: the URL from `npm start` (or scan the QR).
2. Settings → Device Management → **Keep screen on**: on.
3. Settings → Device Management → **Launch on boot**: on.
4. Settings → Device Management → **Screen orientation**: Landscape.
5. Keep the phone on its charger.

**Fallback: Chrome.** Open the URL in Chrome. Then Settings → About phone →
tap Build number 7 times → Developer options → **Stay awake** (screen stays on
while charging). Chrome's address bar will stay visible.

## 6. Start automatically with WSL (optional)

The dashboard runs while WSL runs. To start it with WSL:

1. Enable systemd in WSL: in `/etc/wsl.conf` add

   ```ini
   [boot]
   systemd=true
   ```

   then `wsl --shutdown` from Windows and reopen WSL.

2. Check `which node`. If it isn't `/usr/bin/node` (for example, you use nvm),
   edit `ExecStart` in `systemd/ld-status.service` to that path.

3. Install the service:

   ```bash
   mkdir -p ~/.config/systemd/user
   cp systemd/ld-status.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now ld-status
   journalctl --user -u ld-status -f      # see the URL / logs
   ```

**If the music bar says "PC media unavailable" under systemd** but works with
`npm start`, the Windows interop isn't available to systemd services on your
setup. Disable the service and use your shell profile instead:

```bash
systemctl --user disable --now ld-status
echo 'pgrep -f "node src/main.js" >/dev/null || (cd ~/ld-status && nohup npm start >/tmp/ld-status.log 2>&1 &)' >> ~/.bashrc
```

That starts it the first time you open a WSL terminal.

## 7. Public access (Cloudflare Tunnel in Docker, optional)

Lets the phone open the dashboard from anywhere over HTTPS, at a fixed address on a domain you have on Cloudflare.
The app stays in WSL (step 6), because containers can't start Windows PowerShell for the music controls.
Only the tunnel runs in Docker (Docker Desktop with WSL integration).

1. Once, create the tunnel and its address (use your own domain):

   ```bash
   cloudflared tunnel login                     # pick the domain in the browser
   cloudflared tunnel create ld-status          # prints the tunnel ID
   cloudflared tunnel route dns ld-status status.example.com
   echo "TUNNEL_ID=<the tunnel ID>" > .env
   ```

2. Start it (it restarts by itself whenever Docker Desktop runs):

   ```bash
   docker compose up -d
   docker compose logs -f tunnel                # want "Registered tunnel connection"
   ```

3. On the phone, open `https://status.example.com/?key=<key from config.json>`.

Anyone with that URL can use the dashboard, and Cloudflare sees the URL including the key.
If it leaks, delete `config.json` and restart the app to get a new key.
Don't use a `trycloudflare.com` quick tunnel: it doesn't pass the live updates (Server-Sent Events) the page needs.

## Todo board (DauBap)

The list button next to full screen switches to a Kanban board (To do, Doing, Done) of everything DauBap knows you still owe, highest priority first.
Hold a card, then drag it to a new place or column, or onto the red zone to remove it; the change goes to DauBap (never back to Jira or Slack).
This server reads the board from DauBap every 30 seconds; the phone never sees DauBap's token.
Add to `config.json`:

```json
"daubapUrl": "http://127.0.0.1:18787",
"daubapToken": "<DAUBAP_API_TOKEN from DauBap's .env>"
```

Without `daubapToken` the button stays hidden.

## Usage panel

- Usage refreshes every 5 minutes (every 15 minutes after repeated errors), because the endpoint rate-limits frequent calls.
- **"login expired — open Claude Code"**: the login token only refreshes while
  Claude Code is in use. After hours without it (e.g. overnight), open Claude
  Code once and the panel comes back within a minute. The dashboard never
  refreshes the token itself, because that could log Claude Code out.
- If `npm run probe` doesn't return `HTTP 200` with `five_hour`/`seven_day`,
  the endpoint has changed. The fallback is reading the numbers Claude Code passes
  to a status-line script (not built yet; it only gets built if the probe fails).

## Troubleshooting

| Symptom | Check |
|---|---|
| Phone can't open the page | Same Wi-Fi? Step 3 done? Try `curl http://localhost:8787/` in WSL (should say `forbidden`) |
| `forbidden` on the phone | The URL lost its `?key=…`; re-scan the QR |
| Red "offline" tag | The server stopped; the page reconnects by itself when it's back |
| "PC media unavailable" | Run the music check in step 2; `powershell.exe` must work from WSL (`powershell.exe -c 'echo ok'`) |
| Usage "HTTP 4xx/5xx" | `npm run probe` |
| Weather "offline" | No internet from WSL, or Open-Meteo down; it retries every 15 min |

## Development

```bash
npm test        # unit tests (Node's built-in runner)
```

Layout: `src/` server side (`main.js` wiring, `server.js` HTTP + SSE,
`usage.js`, `weather.js`, `media.js`, `state.js`, `config.js`), `public/` the
page (`format.js` is shared with the tests), `windows/media-helper.ps1` the
Windows media bridge.
