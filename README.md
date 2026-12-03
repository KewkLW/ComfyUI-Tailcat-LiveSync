# ComfyUI-Tailcat-LiveSync

Real-time **Live Canvas Sync**, **QR Code Phone Sharing**, and **Secure End-to-End WireGuard (`tailcat`) Remote Access** for ComfyUI — built for both **multi-device human workflows** and **AI coding agents** driving ComfyUI from anywhere.

> **Why Tailcat? (Security First)**
> Never expose ComfyUI's port `8188` directly to the public internet — ComfyUI has no built-in authentication. **`tailcat`** is included specifically to give you a **secure, end-to-end WireGuard-encrypted connection** across NATs and firewalls with **zero port forwarding, zero exposed home IP, zero third-party accounts, and ephemeral one-time keys** that expire the moment you click **Stop** or close ComfyUI.

---

## Features

- **1-Click `● Live Sync` inside ComfyUI's `Run` dock** — mirrors your active graph across desktop, phone, tablet, and AI agents in real time over ComfyUI's native `/ws` WebSocket.
- **Scannable SVG QR Codes** — instant QR codes for **LAN Wi-Fi**, **Tailscale**, and **Tailcat (E2E WireGuard)**. Scanning `?sync=1` auto-joins and loads the exact active canvas with zero sidebar hunting.
- **`Co-Edit` / `View Only` toggle** — lock a phone or tablet to read-only so you can watch live runs without accidentally dragging wires.
- **Zero-Account WireGuard E2E Tunnel (`tailcat`)** — spin up an ephemeral WireGuard tunnel (`tailcat --key=new serve 8188`) in 1 click. No Tailscale account, no port forwarding, no cloud relay account.
- **First-Class AI Agent HTTP API** — any AI agent (Claude, Codex, Antigravity, local scripts) can toggle Live Sync ON/OFF, start/stop a `tailcat` tunnel, fetch the QR code or share URLs, and push workflows straight to every open screen.

---

## Screenshots

### 1. Run-Dock Pill + LAN Wi-Fi QR Code
Click **`● Live Sync`** right inside ComfyUI's `Run` dock to open the popover and scan the QR code from your phone:

![Live Sync LAN QR](docs/live_sync_lan_qr.png)

### 2. 1-Click `Tailcat (E2E)` WireGuard Tunnel
Switch to **`Tailcat (E2E)`** and click **`Start Tunnel`** to mint an ephemeral WireGuard address (`tc...`) with a QR code and 1-click copyable `tailcat forward` / AI `tailcat socks` commands — the dock pill updates to **`● Live Sync · TC`**:

![Live Sync Tailcat E2E](docs/live_sync_tailcat_e2e.png)

---

## Installation (Zero Manual Setup!)

Install via **ComfyUI Manager** or clone directly into `ComfyUI/custom_nodes`:

```bash
cd /path/to/ComfyUI/custom_nodes
git clone https://github.com/KewkLW/ComfyUI-Tailcat-LiveSync.git
pip install -r ComfyUI-Tailcat-LiveSync/requirements.txt
```

Everything works **out of the box**:
- **QR Codes:** Pure-Python `segno` (from `requirements.txt`, zero system packages needed on Windows, macOS, or Linux).
- **`tailcat` WireGuard Binary:** Automatically downloaded for your OS/arch (`linux_amd64`, `linux_arm64`, `windows_amd64`, `windows_arm64`) by `install.py` — or lazily on your first click of **`Start Tunnel`** — directly into `./bin/`. No Tailscale account, no Go compiler, no manual setup.

Start ComfyUI listening on LAN (`--listen 0.0.0.0`):
```bash
python main.py --listen 0.0.0.0 --port 8188
```
*(Optional env flag: set `COMFY_LIVE_SYNC=0` to start with Live Sync OFF by default; defaults to `1`.)*

---

## User Quickstart

1. Click **`● Live Sync`** inside the top **`Run`** dock.
2. Choose a transport tab:
   - **LAN Wi-Fi:** Scan the QR code with your phone camera on the same Wi-Fi → opens `http://<LAN-IP>:8188/?sync=1` and auto-syncs.
   - **Tailscale:** If your machine is on a tailnet, scan to open `http://<100.x.y.z>:8188/?sync=1`.
   - **Tailcat (E2E):** Click **`Start Tunnel`** for a zero-account WireGuard address (`tc...`). Any remote machine can run `tailcat forward <tc-addr> 8188` and open `http://127.0.0.1:8188/?sync=1`.
3. Tap **`View Only`** on mobile devices if you just want to monitor without accidentally moving nodes.

---

## AI Agent Control Guide (Turn ON/OFF, Start Tailcat, Send URL to User)

Any AI agent can drive **ComfyUI-Tailcat-LiveSync** over plain HTTP (locally, over LAN/Tailscale, or remotely through `tailcat socks`).

### 1. Check Status & Get Ready-to-Send URLs
```bash
curl -s http://127.0.0.1:8188/live_sync/status | jq .
```
Example response:
```json
{
  "ok": true,
  "enabled": true,
  "ai_connected": false,
  "version": 3,
  "connected_clients": 2,
  "urls": {
    "lan": "http://192.168.1.44:8188/?sync=1",
    "tailscale": "http://100.117.118.65:8188/?sync=1"
  },
  "tailcat": {
    "installed": true,
    "running": false,
    "addr": "",
    "forward_cmd": "",
    "socks_cmd": ""
  }
}
```

### 2. Turn Live Sync ON (with AI Badge) or OFF
```bash
# Turn ON and light up the "● Live Sync · AI" badge on all connected screens:
curl -s -X POST http://127.0.0.1:8188/live_sync/toggle \
  -H "Content-Type: application/json" \
  -d '{"enabled": true, "ai_connected": true}'

# Turn OFF:
curl -s -X POST http://127.0.0.1:8188/live_sync/toggle \
  -H "Content-Type: application/json" \
  -d '{"enabled": false, "ai_connected": false}'
```

### 3. Start / Stop an Ephemeral `tailcat` WireGuard Tunnel & Grab Commands
```bash
# Start tunnel (returns live WireGuard address + ready-to-copy forward/socks commands):
curl -s -X POST http://127.0.0.1:8188/live_sync/tailcat/start | jq .tailcat

# Stop tunnel when finished:
curl -s -X POST http://127.0.0.1:8188/live_sync/tailcat/stop
```

### 4. Push a Workflow JSON Live to Every Connected Device
```bash
curl -s -X POST http://127.0.0.1:8188/live_sync/canvas \
  -H "Content-Type: application/json" \
  -d "{\"from_ai\": true, \"workflow\": $(cat my_workflow.json)}"
```

### 5. Fetch a Crisp SVG QR Code (to display or send to the user)
```bash
# target = lan | tailscale | tailcat
curl -s "http://127.0.0.1:8188/live_sync/qr?target=lan" -o comfy_qr.svg
```

### 6. Remote AI Agent Access From Anywhere via `tailcat`
Once `tailcat` is started on the ComfyUI host, any remote AI agent with `tailcat` installed can query or control ComfyUI with zero port forwarding:
```bash
tailcat socks <tc-addr> curl -s http://server.tailcat:8188/live_sync/status
```

---

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/live_sync/status` | Sync state, connected tab count, LAN/Tailscale URLs, and Tailcat tunnel info |
| `POST` | `/live_sync/toggle` | Toggle `enabled` and/or `ai_connected` across all connected clients |
| `GET` | `/live_sync/canvas` | Fetch current shared workflow JSON + version |
| `POST` | `/live_sync/canvas` | Mirror workflow JSON to all connected tabs (`from_ai: true` optional) |
| `POST` | `/live_sync/tailcat/start` | Spawn ephemeral `tailcat --key=new serve <port>` WireGuard tunnel |
| `POST` | `/live_sync/tailcat/stop` | Stop the active `tailcat` tunnel |
| `GET` | `/live_sync/qr?target=lan\|tailscale\|tailcat` | Inline SVG QR code for the selected target |

---

## Security Notes

- `tailcat` uses ephemeral WireGuard keys (`--key=new`) by default — stopping the tunnel or restarting ComfyUI invalidates the address immediately.
- Treat a `tailcat` address (`tc...`) like a secret bearer token: anyone with that string can reach port `8188` while the tunnel is active.

## License

MIT
