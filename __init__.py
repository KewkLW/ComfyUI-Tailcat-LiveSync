"""
ComfyUI-Tailcat-LiveSync
Standalone zero-account, E2E WireGuard (tailcat) + LAN Live Canvas Sync & AI Remote plugin for ComfyUI.
"""
from . import server_sync  # Registers /live_sync/* routes on PromptServer

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
