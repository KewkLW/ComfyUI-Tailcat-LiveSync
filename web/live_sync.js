import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

/**
 * ComfyUI-Tailcat-LiveSync Frontend
 * - Mounts a `● Live Sync` pill directly inside ComfyUI's Run dock
 * - Clicking opens a popover with:
 *     * Live Sync ON/OFF + local View-Only lock
 *     * LAN Wi-Fi / Tailscale / Tailcat (E2E WireGuard) tabs
 *     * Live SVG QR code + 1-click Copy URL / Copy `tailcat` command
 *     * 1-click Start/Stop ephemeral Tailcat WireGuard tunnel
 * - Auto-joins when opened with `?sync=1`
 */
app.registerExtension({
    name: "ComfyUI.Tailcat.LiveSync",
    async setup() {
        const params = new URLSearchParams(window.location.search);
        const autoSyncFromUrl = params.get("sync") === "1";

        let state = {
            enabled: true,
            ai_connected: false,
            connected_clients: 1,
            urls: { lan: "", tailscale: "" },
            tailcat: { installed: false, running: false, addr: "", forward_cmd: "", socks_cmd: "", error: "" },
        };
        let viewOnly = false;
        let activeTab = "lan"; // "lan" | "tailscale" | "tailcat"
        let applyingRemote = false;
        let lastVersion = 0;
        let pushTimer = null;
        let popoverOpen = false;

        // --- Toast helper ---
        const showToast = (msg) => {
            const t = document.createElement("div");
            t.textContent = msg;
            t.style.cssText = [
                "position:fixed",
                "bottom:20px",
                "left:50%",
                "transform:translateX(-50%)",
                "background:rgba(20, 128, 78, 0.95)",
                "color:#ecfff5",
                "padding:8px 16px",
                "border-radius:999px",
                "font-family:system-ui,-apple-system,sans-serif",
                "font-size:12px",
                "font-weight:600",
                "box-shadow:0 6px 20px rgba(0,0,0,0.45)",
                "z-index:10002",
            ].join(";");
            document.body.appendChild(t);
            setTimeout(() => t.remove(), 2600);
        };

        // --- Run-dock pill button ---
        const btn = document.createElement("button");
        btn.title = "Live Canvas Sync & Tailcat WireGuard Share";
        const baseBtnCss = [
            "display:inline-flex",
            "align-items:center",
            "gap:6px",
            "height:30px",
            "padding:0 10px",
            "border-radius:8px",
            "font-family:system-ui,-apple-system,sans-serif",
            "font-size:12px",
            "font-weight:600",
            "cursor:pointer",
            "border:1px solid rgba(255,255,255,0.14)",
            "transition:all 0.15s ease",
            "white-space:nowrap",
            "margin-left:4px",
        ];

        const renderPill = () => {
            const dot = state.enabled ? "●" : "○";
            const badges = [];
            if (state.tailcat?.running) badges.push("TC");
            if (state.ai_connected) badges.push("AI");
            if (viewOnly) badges.push("VIEW");
            const suffix = badges.length ? ` · ${badges.join("+")}` : "";
            btn.textContent = `${dot} Live Sync${suffix}`;
            btn.style.background = state.enabled ? "rgba(22, 130, 82, 0.90)" : "rgba(42, 46, 60, 0.88)";
            btn.style.color = state.enabled ? "#ecfff5" : "#9aa2bc";
        };

        // --- Popover card ---
        const pop = document.createElement("div");
        pop.style.cssText = [
            "position:fixed",
            "display:none",
            "width:320px",
            "background:#141722",
            "color:#e6eaf7",
            "border:1px solid #2e3347",
            "border-radius:12px",
            "padding:14px",
            "box-shadow:0 14px 36px rgba(0,0,0,0.65)",
            "font-family:system-ui,-apple-system,sans-serif",
            "font-size:12px",
            "z-index:10001",
            "box-sizing:border-box",
        ].join(";");
        pop.addEventListener("click", (e) => e.stopPropagation());
        document.body.appendChild(pop);

        const mkSmallBtn = (text, bg = "#23283a", color = "#e6eaf7") => {
            const b = document.createElement("button");
            b.textContent = text;
            b.style.cssText = [
                `background:${bg}`,
                `color:${color}`,
                "border:1px solid rgba(255,255,255,0.14)",
                "border-radius:7px",
                "padding:5px 10px",
                "cursor:pointer",
                "font-size:11px",
                "font-weight:600",
            ].join(";");
            return b;
        };

        const copyText = async (txt, label = "Copied!") => {
            try {
                await navigator.clipboard.writeText(txt);
                showToast(label);
            } catch (_) {
                prompt("Copy:", txt);
            }
        };

        const renderPopover = () => {
            pop.innerHTML = "";

            // Header row
            const hdr = document.createElement("div");
            hdr.style.cssText = "display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;";
            const title = document.createElement("div");
            title.innerHTML = `<div style="font-weight:700;font-size:13px;">Live Canvas Sync</div>` +
                `<div style="font-size:11px;color:#8f98b8;">${state.connected_clients || 1} tab(s) connected${state.ai_connected ? " · AI active" : ""}</div>`;
            hdr.appendChild(title);

            const toggleRow = document.createElement("div");
            toggleRow.style.cssText = "display:flex;gap:6px;";
            const btnMaster = mkSmallBtn(
                state.enabled ? "Sync: ON" : "Sync: OFF",
                state.enabled ? "#168252" : "#2c3044",
                state.enabled ? "#ecfff5" : "#9aa2bc"
            );
            btnMaster.onclick = async () => {
                await api.fetchApi("/live_sync/toggle", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ enabled: !state.enabled }),
                });
                await refreshStatus();
                if (state.enabled) await pullCanvas();
            };

            const btnView = mkSmallBtn(
                viewOnly ? "View Only" : "Co-Edit",
                viewOnly ? "#6b4f1d" : "#23283a",
                viewOnly ? "#ffe7b3" : "#d0d6ea"
            );
            btnView.onclick = () => {
                viewOnly = !viewOnly;
                if (app.canvas) app.canvas.read_only = viewOnly;
                renderPill();
                renderPopover();
            };
            toggleRow.appendChild(btnMaster);
            toggleRow.appendChild(btnView);
            hdr.appendChild(toggleRow);
            pop.appendChild(hdr);

            // Tabs: LAN | Tailscale | Tailcat (WireGuard)
            const tabs = document.createElement("div");
            tabs.style.cssText = "display:flex;gap:4px;margin-bottom:10px;background:#0e1018;padding:3px;border-radius:8px;";
            const tabDefs = [
                ["lan", "LAN Wi-Fi"],
                ["tailscale", "Tailscale"],
                ["tailcat", "Tailcat (E2E)"],
            ];
            for (const [key, label] of tabDefs) {
                const tb = document.createElement("button");
                tb.textContent = label;
                const active = activeTab === key;
                tb.style.cssText = [
                    "flex:1",
                    "padding:5px 4px",
                    "border-radius:6px",
                    "border:none",
                    "cursor:pointer",
                    "font-size:11px",
                    "font-weight:600",
                    active ? "background:#2a314a;color:#ffffff;" : "background:transparent;color:#858eab;",
                ].join(";");
                tb.onclick = () => {
                    activeTab = key;
                    renderPopover();
                };
                tabs.appendChild(tb);
            }
            pop.appendChild(tabs);

            // Body per tab
            const body = document.createElement("div");
            body.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:8px;";

            if (activeTab === "tailcat") {
                const tc = state.tailcat || {};
                const tcCtrl = document.createElement("div");
                tcCtrl.style.cssText = "display:flex;width:100%;justify-content:space-between;align-items:center;gap:8px;";
                const tcInfo = document.createElement("div");
                tcInfo.style.cssText = "font-size:11px;color:#9aa3c2;";
                tcInfo.textContent = tc.running
                    ? "WireGuard E2E tunnel LIVE (zero accounts)"
                    : (tc.installed ? "Start an ephemeral WireGuard tunnel for remote devices / AI" : "Install tailcat to enable remote WireGuard");
                tcCtrl.appendChild(tcInfo);

                const tcBtn = mkSmallBtn(
                    tc.running ? "Stop" : "Start Tunnel",
                    tc.running ? "#962d38" : "#1f6feb",
                    "#ffffff"
                );
                tcBtn.onclick = async () => {
                    tcBtn.disabled = true;
                    tcBtn.textContent = tc.running ? "Stopping..." : "Starting...";
                    await api.fetchApi(tc.running ? "/live_sync/tailcat/stop" : "/live_sync/tailcat/start", { method: "POST" });
                    await refreshStatus();
                };
                tcCtrl.appendChild(tcBtn);
                body.appendChild(tcCtrl);

                if (tc.error) {
                    const err = document.createElement("div");
                    err.style.cssText = "width:100%;font-size:11px;color:#ff8a93;background:#2a1519;padding:6px 8px;border-radius:6px;";
                    err.textContent = tc.error;
                    body.appendChild(err);
                }

                if (tc.running && tc.addr) {
                    const qrWrap = document.createElement("div");
                    qrWrap.style.cssText = "background:#ffffff;padding:8px;border-radius:10px;width:168px;height:168px;display:flex;align-items:center;justify-content:center;";
                    const img = document.createElement("img");
                    img.src = `/live_sync/qr?target=tailcat&t=${Date.now()}`;
                    img.style.cssText = "width:100%;height:100%;display:block;";
                    qrWrap.appendChild(img);
                    body.appendChild(qrWrap);

                    const addrBox = document.createElement("div");
                    addrBox.style.cssText = "width:100%;background:#0e1018;border:1px solid #262b3d;border-radius:6px;padding:6px 8px;font-family:monospace;font-size:10px;word-break:break-all;color:#8bd5ff;";
                    addrBox.textContent = tc.addr;
                    body.appendChild(addrBox);

                    const acts = document.createElement("div");
                    acts.style.cssText = "display:flex;gap:6px;width:100%;";
                    const b1 = mkSmallBtn("Copy Forward Cmd", "#23283a");
                    b1.style.flex = "1";
                    b1.onclick = () => copyText(tc.forward_cmd, "Copied `tailcat forward` command!");
                    const b2 = mkSmallBtn("Copy AI Socks Cmd", "#23283a");
                    b2.style.flex = "1";
                    b2.onclick = () => copyText(tc.socks_cmd, "Copied AI `tailcat socks` command!");
                    acts.appendChild(b1);
                    acts.appendChild(b2);
                    body.appendChild(acts);
                }
            } else {
                const url = activeTab === "tailscale" ? state.urls?.tailscale : state.urls?.lan;
                if (!url) {
                    const msg = document.createElement("div");
                    msg.style.cssText = "font-size:11px;color:#8f98b8;padding:18px 0;";
                    msg.textContent = "Tailscale IP not detected on this host. Use LAN Wi-Fi or Tailcat (E2E).";
                    body.appendChild(msg);
                } else {
                    const qrWrap = document.createElement("div");
                    qrWrap.style.cssText = "background:#ffffff;padding:8px;border-radius:10px;width:168px;height:168px;display:flex;align-items:center;justify-content:center;";
                    const img = document.createElement("img");
                    img.src = `/live_sync/qr?target=${activeTab}&t=${Date.now()}`;
                    img.style.cssText = "width:100%;height:100%;display:block;";
                    qrWrap.appendChild(img);
                    body.appendChild(qrWrap);

                    const hint = document.createElement("div");
                    hint.style.cssText = "font-size:11px;color:#9aa3c2;text-align:center;";
                    hint.textContent = "Scan with phone camera — opens & mirrors this canvas live.";
                    body.appendChild(hint);

                    const urlRow = document.createElement("div");
                    urlRow.style.cssText = "display:flex;gap:6px;width:100%;align-items:center;";
                    const uTxt = document.createElement("div");
                    uTxt.style.cssText = "flex:1;background:#0e1018;border:1px solid #262b3d;border-radius:6px;padding:6px 8px;font-family:monospace;font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#a8e6cf;";
                    uTxt.textContent = url;
                    const cpBtn = mkSmallBtn("Copy", "#1f6feb", "#ffffff");
                    cpBtn.onclick = () => copyText(url, "Copied Live Sync link!");
                    urlRow.appendChild(uTxt);
                    urlRow.appendChild(cpBtn);
                    body.appendChild(urlRow);
                }
            }
            pop.appendChild(body);
        };

        const positionPopover = () => {
            const rect = btn.getBoundingClientRect();
            const left = Math.max(12, Math.min(window.innerWidth - 332, rect.right - 320));
            const top = Math.min(window.innerHeight - 360, rect.bottom + 8);
            pop.style.left = `${left}px`;
            pop.style.top = `${top}px`;
        };

        btn.onclick = async (e) => {
            e.stopPropagation();
            popoverOpen = !popoverOpen;
            if (popoverOpen) {
                await refreshStatus();
                positionPopover();
                pop.style.display = "block";
            } else {
                pop.style.display = "none";
            }
        };

        document.addEventListener("click", (e) => {
            if (popoverOpen && !pop.contains(e.target) && e.target !== btn) {
                popoverOpen = false;
                pop.style.display = "none";
            }
        });

        // --- Mount directly into ComfyUI's Run pill dock ---
        const mountIntoRunDock = () => {
            if (btn.isConnected && btn.parentElement !== document.body) return true;
            const runBtn =
                document.querySelector('[data-testid="queue-button"]') ||
                Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === "Run");
            const runDock = runBtn
                ? (runBtn.closest(".actionbar-container .p-panel-content") ||
                   runBtn.closest(".actionbar-container") ||
                   runBtn.parentElement?.parentElement)
                : null;
            const targets = [
                runDock,
                document.querySelector(".actionbar-container .p-panel-content"),
                document.querySelector(".actionbar-container"),
                app.menu?.actionsGroup?.element,
                app.menu?.settingsGroup?.element,
            ].filter(Boolean);
            if (targets.length > 0) {
                btn.style.cssText = baseBtnCss.join(";");
                renderPill();
                targets[0].appendChild(btn);
                return true;
            }
            return false;
        };

        if (!mountIntoRunDock()) {
            btn.style.cssText = [...baseBtnCss, "position:fixed", "right:260px", "top:8px", "z-index:9999"].join(";");
            renderPill();
            document.body.appendChild(btn);
            const retry = setInterval(() => {
                if (mountIntoRunDock()) clearInterval(retry);
            }, 400);
            setTimeout(() => clearInterval(retry), 10000);
        }

        // --- Live Sync Graph Mirroring ---
        const applyGraph = async (graphData, version, toastMsg = null) => {
            if (!state.enabled || !graphData || !graphData.nodes || graphData.nodes.length === 0) return;
            if (version && version <= lastVersion) return;
            applyingRemote = true;
            try {
                lastVersion = version || (lastVersion + 1);
                await app.loadGraphData(graphData, false, false);
                if (app.canvas) {
                    app.canvas.read_only = viewOnly;
                    app.canvas.setDirty(true, true);
                }
                if (toastMsg) showToast(toastMsg);
            } catch (err) {
                console.warn("[Tailcat-LiveSync] loadGraphData failed:", err);
            } finally {
                setTimeout(() => { applyingRemote = false; }, 450);
            }
        };

        const refreshStatus = async () => {
            try {
                const resp = await api.fetchApi("/live_sync/status");
                const json = await resp.json();
                if (json && json.ok) {
                    state = json;
                    renderPill();
                    if (popoverOpen) renderPopover();
                }
            } catch (_) {}
        };

        const pullCanvas = async (showJoinToast = false) => {
            try {
                const resp = await api.fetchApi("/live_sync/canvas");
                const json = await resp.json();
                if (typeof json.enabled === "boolean") state.enabled = json.enabled;
                if (typeof json.ai_connected === "boolean") state.ai_connected = json.ai_connected;
                renderPill();
                if ((state.enabled || autoSyncFromUrl) && json && json.ok && json.workflow) {
                    await applyGraph(json.workflow, json.version, showJoinToast ? "Connected to Live Canvas" : null);
                }
            } catch (_) {}
        };

        const pushCanvas = async () => {
            if (!state.enabled || viewOnly || applyingRemote || !app.graph) return;
            try {
                const serialized = app.graph.serialize();
                if (!serialized || !serialized.nodes || serialized.nodes.length === 0) return;
                const resp = await api.fetchApi("/live_sync/canvas", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ workflow: serialized, client_id: api.clientId }),
                });
                const json = await resp.json();
                if (json && json.version) lastVersion = json.version;
            } catch (_) {}
        };

        const schedulePush = () => {
            if (!state.enabled || viewOnly || applyingRemote) return;
            if (pushTimer) clearTimeout(pushTimer);
            pushTimer = setTimeout(pushCanvas, 850);
        };

        // Initial load
        setTimeout(async () => {
            await refreshStatus();
            await pullCanvas(autoSyncFromUrl);
        }, 700);

        // WebSocket live listeners
        api.addEventListener("live_sync.canvas_update", async (ev) => {
            const d = ev.detail || {};
            if (!state.enabled || (d.client_id && d.client_id === api.clientId)) return;
            if (d.from_ai) {
                state.ai_connected = true;
                renderPill();
            }
            if (d.workflow) await applyGraph(d.workflow, d.version);
        });

        api.addEventListener("live_sync.state", async (ev) => {
            const d = ev.detail || {};
            if (d.ok) {
                const wasOff = !state.enabled;
                state = d;
                renderPill();
                if (popoverOpen) renderPopover();
                if (wasOff && state.enabled) await pullCanvas(false);
            }
        });

        // Hook local graph edits
        const hookGraph = () => {
            if (!app.graph || app.graph._tailcat_sync_hooked) return;
            app.graph._tailcat_sync_hooked = true;
            const orig = app.graph.onAfterChange;
            app.graph.onAfterChange = function () {
                if (orig) orig.apply(this, arguments);
                schedulePush();
            };
        };
        setInterval(hookGraph, 1500);
    },
});
