"""
Backend HTTP/WS routes + Tailcat WireGuard tunnel manager + SVG QR generator
for ComfyUI-Tailcat-LiveSync.
"""
import atexit
import json
import os
import shutil
import socket
import subprocess
import threading
import time
from aiohttp import web

try:
    import folder_paths
    from server import PromptServer
    HAS_COMFY = True
except Exception:
    HAS_COMFY = False


def _detect_ips():
    """Detect primary LAN IP and optional Tailscale IP (100.x.y.z)."""
    lan_ip = "127.0.0.1"
    ts_ip = ""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        lan_ip = s.getsockname()[0]
        s.close()
    except Exception:
        pass
    try:
        out = subprocess.check_output(["ip", "-4", "-o", "addr", "show"], text=True, timeout=2)
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 4:
                iface = parts[1]
                ip = parts[3].split("/")[0]
                if iface.startswith("tailscale") or ip.startswith("100."):
                    ts_ip = ip
                elif not ip.startswith("127.") and lan_ip == "127.0.0.1":
                    lan_ip = ip
    except Exception:
        pass
    return lan_ip, ts_ip


def _find_tailcat_bin():
    for c in [os.path.expanduser("~/.local/bin/tailcat"), shutil.which("tailcat")]:
        if c and os.path.exists(c):
            return c
    return ""


def _generate_qr_svg(text: str) -> str:
    """Generate crisp inline SVG QR code via qrencode (2ms, zero Python deps)."""
    qr_bin = shutil.which("qrencode")
    if qr_bin:
        try:
            svg = subprocess.check_output(
                [qr_bin, "-t", "SVG", "-m", "2", "--inline", text],
                text=True,
                timeout=3,
            )
            return svg
        except Exception:
            pass
    # Clean fallback SVG if qrencode is not installed
    safe = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 60">'
        f'<rect width="220" height="60" rx="6" fill="#181b26"/>'
        f'<text x="10" y="24" fill="#d6dcf0" font-family="monospace" font-size="10">Install qrencode for QR</text>'
        f'<text x="10" y="42" fill="#88c0ff" font-family="monospace" font-size="9">{safe[:34]}</text>'
        f'</svg>'
    )


class TailcatTunnelManager:
    """Manages an ephemeral WireGuard-encrypted `tailcat serve <port>` process."""

    def __init__(self):
        self._lock = threading.Lock()
        self._proc = None
        self._addr = ""
        self._port = 8188
        self._error = ""
        atexit.register(self.stop)

    def status(self):
        with self._lock:
            running = self._proc is not None and self._proc.poll() is None
            if not running and self._proc is not None:
                self._proc = None
                self._addr = ""
            addr = self._addr if running else ""
            return {
                "installed": bool(_find_tailcat_bin()),
                "running": running,
                "addr": addr,
                "port": self._port,
                "error": self._error,
                "forward_cmd": f"tailcat forward {addr} {self._port}" if addr else "",
                "socks_cmd": f"tailcat socks {addr} curl -s http://server.tailcat:{self._port}/live_sync/status" if addr else "",
                "browse_cmd": f"tailcat forward {addr} {self._port}  # then open http://127.0.0.1:{self._port}/?sync=1" if addr else "",
            }

    def start(self, port: int = 8188, timeout_s: float = 12.0):
        with self._lock:
            if self._proc is not None and self._proc.poll() is None and self._addr:
                return self.status()
            tc_bin = _find_tailcat_bin()
            if not tc_bin:
                self._error = "tailcat binary not found in ~/.local/bin/tailcat or PATH"
                return self.status()

            self._error = ""
            self._addr = ""
            self._port = int(port)
            self._proc = subprocess.Popen(
                [tc_bin, "--key=new", "--json", "serve", str(self._port)],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )

        # Wait up to timeout_s for `{"listenAddr": "..."}` JSON line
        deadline = time.time() + timeout_s
        addr_found = ""
        last_line = ""
        while time.time() < deadline:
            if self._proc.poll() is not None:
                break
            line = self._proc.stdout.readline()
            if not line:
                time.sleep(0.05)
                continue
            s = line.strip()
            if not s:
                continue
            last_line = s
            if s.startswith("{"):
                try:
                    obj = json.loads(s)
                    if obj.get("listenAddr"):
                        addr_found = str(obj["listenAddr"]).strip()
                        break
                except Exception:
                    pass
            elif s.startswith("tc") and len(s) > 20 and " " not in s:
                addr_found = s
                break

        with self._lock:
            if addr_found:
                self._addr = addr_found
                print(f"[Tailcat-LiveSync] WireGuard tunnel LIVE on port {self._port}: {addr_found}", flush=True)
                # Drain remaining stdout asynchronously so pipe never blocks
                threading.Thread(target=self._drain, args=(self._proc,), daemon=True).start()
            else:
                self._error = f"tailcat failed to produce listenAddr ({last_line[:120]})"
                self._stop_locked()
        return self.status()

    def _drain(self, proc):
        try:
            for _ in proc.stdout:
                pass
        except Exception:
            pass

    def _stop_locked(self):
        if self._proc is not None:
            try:
                self._proc.terminate()
                self._proc.wait(timeout=3)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
            self._proc = None
        self._addr = ""

    def stop(self):
        with self._lock:
            self._stop_locked()
        return self.status()


_TUNNEL = TailcatTunnelManager()
_STATE = {
    "enabled": os.environ.get("COMFY_LIVE_SYNC", "1") != "0",
    "ai_connected": False,
    "workflow": None,
    "version": 0,
    "port": 8188,
}


def _default_workflow_file():
    if not HAS_COMFY:
        return ""
    wf_dir = os.path.join(folder_paths.get_user_directory(), "default", "workflows")
    # Prefer FLUX3_3D_Flight_Studio.json if present, else most recent workflow JSON
    preferred = os.path.join(wf_dir, "FLUX3_3D_Flight_Studio.json")
    if os.path.exists(preferred):
        return preferred
    if os.path.isdir(wf_dir):
        cands = [os.path.join(wf_dir, f) for f in os.listdir(wf_dir) if f.endswith(".json")]
        if cands:
            return max(cands, key=os.path.getmtime)
    return ""


def _build_status_payload(request=None):
    port = _STATE["port"]
    if request is not None and request.url and request.url.port:
        port = int(request.url.port)
        _STATE["port"] = port
    lan_ip, ts_ip = _detect_ips()
    tc = _TUNNEL.status()
    clients = len(getattr(PromptServer.instance, "sockets", {})) if HAS_COMFY else 0
    return {
        "ok": True,
        "enabled": _STATE["enabled"],
        "ai_connected": _STATE["ai_connected"],
        "version": _STATE["version"],
        "connected_clients": clients,
        "urls": {
            "lan": f"http://{lan_ip}:{port}/?sync=1",
            "tailscale": f"http://{ts_ip}:{port}/?sync=1" if ts_ip else "",
        },
        "tailcat": tc,
    }


if HAS_COMFY and getattr(PromptServer, "instance", None) is not None:
    routes = PromptServer.instance.routes

    @routes.get("/live_sync/status")
    async def live_sync_status(request):
        return web.json_response(_build_status_payload(request))

    @routes.post("/live_sync/toggle")
    async def live_sync_toggle(request):
        try:
            body = await request.json()
            if "enabled" in body:
                _STATE["enabled"] = bool(body["enabled"])
            else:
                _STATE["enabled"] = not _STATE["enabled"]
            if "ai_connected" in body:
                _STATE["ai_connected"] = bool(body["ai_connected"])
            payload = _build_status_payload(request)
            PromptServer.instance.send_sync("live_sync.state", payload)
            return web.json_response(payload)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.get("/live_sync/canvas")
    async def live_sync_get_canvas(request):
        wf = _STATE["workflow"]
        if wf is None:
            fp = _default_workflow_file()
            if fp and os.path.exists(fp):
                try:
                    with open(fp, "r") as f:
                        wf = json.load(f)
                    _STATE["workflow"] = wf
                    _STATE["version"] = max(1, _STATE["version"])
                except Exception:
                    wf = None
        return web.json_response({
            "ok": wf is not None,
            "enabled": _STATE["enabled"],
            "ai_connected": _STATE["ai_connected"],
            "workflow": wf,
            "version": _STATE["version"],
        })

    @routes.post("/live_sync/canvas")
    async def live_sync_post_canvas(request):
        try:
            body = await request.json()
            if not _STATE["enabled"]:
                return web.json_response({"ok": True, "enabled": False, "version": _STATE["version"]})
            wf = body.get("workflow")
            if not wf:
                return web.json_response({"ok": False, "error": "missing workflow"}, status=400)
            if body.get("from_ai"):
                _STATE["ai_connected"] = True
            _STATE["workflow"] = wf
            _STATE["version"] += 1
            PromptServer.instance.send_sync(
                "live_sync.canvas_update",
                {
                    "workflow": wf,
                    "version": _STATE["version"],
                    "client_id": body.get("client_id", ""),
                    "from_ai": bool(body.get("from_ai", False)),
                },
            )
            return web.json_response({"ok": True, "enabled": True, "version": _STATE["version"]})
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)

    @routes.post("/live_sync/tailcat/start")
    async def live_sync_tailcat_start(request):
        port = _STATE["port"]
        if request.url and request.url.port:
            port = int(request.url.port)
        _TUNNEL.start(port=port)
        payload = _build_status_payload(request)
        PromptServer.instance.send_sync("live_sync.state", payload)
        return web.json_response(payload)

    @routes.post("/live_sync/tailcat/stop")
    async def live_sync_tailcat_stop(request):
        _TUNNEL.stop()
        payload = _build_status_payload(request)
        PromptServer.instance.send_sync("live_sync.state", payload)
        return web.json_response(payload)

    @routes.get("/live_sync/qr")
    async def live_sync_qr(request):
        target = request.query.get("target", "lan")
        st = _build_status_payload(request)
        if target == "tailcat" and st["tailcat"]["addr"]:
            text = st["tailcat"]["addr"]
        elif target == "tailscale" and st["urls"]["tailscale"]:
            text = st["urls"]["tailscale"]
        else:
            text = st["urls"]["lan"]
        svg = _generate_qr_svg(text)
        return web.Response(text=svg, content_type="image/svg+xml")
