"""
Auto-installer run by ComfyUI Manager on plugin install.
Pre-downloads the official `tailscale/tailcat` binary for the current OS/arch
into `./bin/` so Tailcat (E2E WireGuard) works out of the box with zero manual setup.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from server_sync import ensure_tailcat_binary


def main():
    path = ensure_tailcat_binary()
    if path:
        print(f"[ComfyUI-Tailcat-LiveSync] tailcat ready at: {path}", flush=True)
    else:
        print("[ComfyUI-Tailcat-LiveSync] tailcat will be auto-fetched on first Start Tunnel click.", flush=True)


if __name__ == "__main__":
    main()
