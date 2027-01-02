/**
 * Self-contained MCP Apps resource for the in-conversation WiFIRE dashboard.
 * Implements the documented MCP Apps UI JSON-RPC bridge over postMessage.
 * The iframe never fetches Traeger, stores tokens or changes a physical setting.
 * All data comes through authenticated server tools invoked by the host.
 */
import { fieldHelp, HELP_CSS } from "./dashboard-help.js";
import { ANALYTICS_SCRIPT } from "./cook-analytics.js";

export const WIDGET_URI = "ui://wifire/cook-dashboard-v1.html";

export const WIDGET_META = {
    ui: {
        prefersBorder: true,
        availableDisplayModes: ["inline", "pip", "fullscreen"],
        preferredDisplayMode: "pip",
        csp: { connectDomains: [], resourceDomains: [] },
    },
};

// This HTML is static. Personalized history arrives only via tool results.
export const WIDGET_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WiFIRE cook dashboard</title>
<style>
    :root { color-scheme: light dark; font: 14px system-ui, sans-serif; color: #252522; background: transparent; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 10px; }
    h2 { margin: 0; font-size: 1.1rem; }
    h3 { margin: 12px 0 5px; font-size: .95rem; }
    .top { display:flex; justify-content:space-between; gap:10px; align-items:baseline; flex-wrap:wrap; }
    .badge { font-size: .78rem; color: #a84320; font-weight: 700; }
    .muted { color: #655f56; font-size: 12px; line-height:1.4; }
    .controls { display:flex; gap:6px; flex-wrap:wrap; margin:8px 0; }
    button, select { font:inherit; padding:7px 10px; border-radius:7px; border:1px solid #c9c1b5; background:#fff; color:#252522; }
    button.primary { background:#a84320; color:white; border-color:#a84320; }
    button:disabled { opacity:.5; }
    .metrics { display:grid; grid-template-columns:repeat(auto-fit,minmax(100px,1fr)); gap:6px; }
    .metric { border:1px solid #ddd4c6; background:#faf8f3; border-radius:9px; padding:9px; }
    .metric span { display:block; font-size:11px; color:#655f56; }
    .metric strong { display:block; font-size:1.4rem; margin-top:3px; overflow-wrap:anywhere; }
    .metric small { color:#655f56; }
    .history { overflow-x:auto; }
    table { border-collapse:collapse; width:100%; min-width:380px; font-size:12px; }
    th,td { border-bottom:1px solid #ddd4c6; text-align:left; vertical-align:top; padding:5px; }
    :focus-visible { outline:2px solid #a84320; outline-offset:2px; }
    [hidden] { display:none !important; }
    body.pip { padding:6px; }
    body.pip .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); }
    body.pip .metric strong { font-size:1.15rem; }
    body.pip details { display:none; }
    body.pip .badge, body.pip #caveat { font-size:10px; }
    @media(prefers-color-scheme:dark) {
        :root { color:#f0ede6; }
        .muted,.metric span,.metric small { color:#c6c2b9; }
        .metric { background:#252522; border-color:#514d45; }
        button,select { background:#252522; color:#f0ede6; border-color:#575149; }
        .badge { color:#ffa986; }
        th,td { border-color:#514d45; }
    }
${HELP_CSS}
</style>
</head>
<body>
    <div class="top"><h2>WiFIRE cook monitor</h2><span class="badge">MONITOR / PROPOSALS</span></div>
    <p id="state" class="muted" role="status" aria-live="polite">Connecting to the chat host…</p>
    <p><a id="dashboard-link" target="_blank" rel="noopener noreferrer" hidden>Open private cook controls</a></p>
    <div id="connected" hidden>
        <label for="grill">Grill</label>${fieldHelp("grill")} <select id="grill"></select>
        <div class="controls">
            <button id="pin">Keep visible (PiP)</button>
            <button id="inline" hidden>Back inline</button>
            <button id="refresh" class="primary">Read live</button>
            <button id="history">Refresh log</button>
            <button id="auto">Auto-refresh log: off</button>
        </div>
        <p id="mode-note" class="muted"></p>
        <p id="time" class="muted">No sample yet.</p>
        <div class="metrics">
            <div class="metric"><span>Grill</span><strong id="chamber">—</strong></div>
            <div class="metric"><span>Setpoint</span><strong id="target">—</strong></div>
            <div class="metric"><span>Pellets</span><strong id="pellets">—</strong></div>
            <div class="metric"><span>Mode</span><strong id="mode">—</strong></div>
        </div>
        <h3>Probes / reported settings</h3>
        <div id="probes" class="metrics"></div>
        <div class="metrics"><div class="metric"><span>Super Smoke</span><strong id="smoke-indicator">Unknown</strong></div><div class="metric"><span>Keep Warm</span><strong id="warm-indicator">Unknown</strong></div></div>
        <p id="settings" class="muted"></p>
        <details>
            <summary>Supervised adjustment proposal</summary>
            <p class="muted">Prepare one exact change here, then use the private dashboard to review and authorize it onsite. No command is sent by this widget.</p>
            <label for="control-model">Confirmed native model (optional)</label>${fieldHelp("model")}<select id="control-model"><option value="">Use account model</option><option value="Ironwood XL">Ironwood XL</option></select>
            <label for="control-probe">Confirmed probe channel (Keep Warm ON only)</label>${fieldHelp("probe")}<input id="control-probe" />
            <label for="control-kind">Setting</label>${fieldHelp("kind")}<select id="control-kind"><option value="temperature">Temperature</option><option value="super_smoke">Super Smoke</option><option value="keep_warm">Keep Warm</option><option value="shutdown">Start normal shutdown cycle</option></select>
            <label for="control-temp">Setpoint °F / resume °F for Keep Warm off</label>${fieldHelp("temp")}<input id="control-temp" type="number" min="165" max="500" step="5" value="225" />
            <label for="control-switch">Switch state</label>${fieldHelp("toggle")}<select id="control-switch"><option value="true">On</option><option value="false">Off</option></select>
            <button id="control-prepare">Prepare proposal</button><button id="control-status">Check proposal status</button>
            <p id="control-info" class="muted">Owner approval takes place on the private dashboard.</p>
            <p id="control-error" class="action-error" role="alert"></p>
            <p><a id="approval-link" target="_blank" rel="noopener noreferrer" hidden>Review and authorize exact proposal</a></p>
        </details>
        <h3>Temperature history &amp; finish forecast</h3>
        <label for="history-end">History ending (local time)</label>${fieldHelp("historyEnd")}
        <input id="history-end" type="datetime-local" />
        <label for="history-hours">Lookback hours (1–168)</label>${fieldHelp("historyHours")}
        <input id="history-hours" type="number" min="1" max="168" value="24" />
        <label for="cook-window">Inferred cook window</label>${fieldHelp("cookWindow")} <select id="cook-window"></select>
        <label for="forecast-target">Forecast target °F (display only)</label>${fieldHelp("forecast")}
        <input id="forecast-target" type="number" min="32" max="300" placeholder="Reported target" />
        <div id="cook-analytics"></div>
                <details><summary>Compare recorded cook windows</summary><div id="cook-comparison" class="history"></div></details>
        <p class="muted">Set optional coarse outdoor weather capture on the private webpage. Weather is recorded with samples.</p>
        <details open>
            <summary>Recent cook log</summary>
            <div class="history"><table><thead><tr><th>Receipt time</th><th>Grill</th><th>Probes</th></tr></thead><tbody id="rows"></tbody></table></div>
        </details>
    </div>
    <p id="caveat" class="muted">Sampled temperatures, not a continuous safety monitor. Keep Traeger alarms and physical supervision active.</p>
<script>
    // ------------------ HOST BRIDGE ------------------
    // MCP Apps uses a distinct UI protocol inside the sandboxed iframe.
    // Only the actual parent frame may deliver messages. No credentials,
    // owner identity or signed URLs are sent through this bridge.
    const parentHost = window.parent;
    const byId = (id) => document.getElementById(id);
    const pending = new Map();
    let nextId = 1;
    let initialized = false, hostContext = {}, initialResult = null;
    let busy = false, autoTimer = null, autoUntil = 0;
    let currentGrills = [], activeGrill = "", latestSamples = [], cookGroups = [], mostRecentActive = false;
    ${ANALYTICS_SCRIPT}
    /** Render selected recorded cook and display-only forecast target. */
    function drawAnalytics() {
        const raw = byId("forecast-target").value;
        const n = raw === "" ? null : Number(raw);
        renderCookAnalytics(byId("cook-analytics"),cookGroups[Number(byId("cook-window").value)]??[],
            Number.isFinite(n)&&n>=32&&n<=300?n:null,
            !byId("history-end").value && Number(byId("cook-window").value)===cookGroups.length-1 && mostRecentActive);
    }
    /** Select inferred windows without mixing unrelated cook samples. */
    function updateAnalytics(samples) {
        const old=cookGroups[Number(byId("cook-window").value)]?.[0]?.received_at;
        cookGroups=cookWindows(samples);
        mostRecentActive=["Manual Cook","Custom Cook"].includes(samples.at(-1)?.mode);
        renderCookComparison(byId("cook-comparison"),cookGroups);
        const picker=byId("cook-window");picker.replaceChildren();
        for(let i=0;i<cookGroups.length;i++){
            const g=cookGroups[i],option=el("option",when(g[0].received_at)+" – "+when(g.at(-1).received_at));
            option.value=String(i);picker.append(option);
        }
        const prior=cookGroups.findIndex(g=>g[0]?.received_at===old);
        picker.value=String(prior>=0?prior:Math.max(0,cookGroups.length-1));
        drawAnalytics();
    }

    /** Send a JSON-RPC request to the parent and resolve its matching result. */
    function rpc(method, params) {
        if (parentHost === window) return Promise.reject(new Error("Open this widget in a compatible chat host."));
        return new Promise((resolve, reject) => {
            const id = nextId++;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error("Chat host did not respond. Try again."));
            }, 35000);
            pending.set(id, { resolve, reject, timer });
            parentHost.postMessage({ jsonrpc:"2.0", id, method, params }, "*");
        });
    }

    /** Send a protocol notification to the host; no response is expected. */
    function notify(method, params = {}) {
        parentHost.postMessage({ jsonrpc:"2.0", method, params }, "*");
    }

    /** Decode the host tool result. Legacy data tools return one JSON text block. */
    function decode(result) {
        if (!result || result.isError) {
            throw new Error(result?.content?.[0]?.text || "Server tool did not return a successful result.");
        }
        if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
        try { return JSON.parse(result.content[0].text); }
        catch { throw new Error("The server returned no readable telemetry."); }
    }

    /** Call only the fixed tool list; no free-form endpoint, method, owner or command. */
    async function serverTool(name, args = {}) {
        if (!initialized) throw new Error("Chat host connection is not ready.");
        if (!["get_cook_history","get_live_snapshot","list_grills","connection_status","get_grill_adjustment","prepare_grill_adjustment"].includes(name)) {
            throw new Error("Unsupported dashboard operation.");
        }
        return decode(await rpc("tools/call", { name, arguments: args }));
    }

    /** Apply host-advertised display modes. A host may return inline or fullscreen instead of PiP. */
    function applyHostContext(context) {
        hostContext = { ...hostContext, ...context };
        const mode = hostContext.displayMode || "inline";
        document.body.classList.toggle("pip", mode === "pip");
        byId("inline").hidden = mode === "inline";
        const offered = hostContext.availableDisplayModes;
        byId("pin").disabled = Array.isArray(offered) && !offered.includes("pip");
        if (Array.isArray(offered) && !offered.includes("pip")) {
            byId("mode-note").textContent = "This chat host does not offer floating PiP. Inline dashboard remains available.";
        } else {
            byId("mode-note").textContent = mode === "pip" ? "Floating while this host keeps the view open." : "";
        }
        sizeChanged();
    }

    /** Request a display mode after a user click and honor the actual returned mode. */
    async function display(mode) {
        try {
            const result = await rpc("ui/request-display-mode", { mode });
            applyHostContext({ displayMode: result.mode || "inline" });
            if (result.mode !== mode) byId("mode-note").textContent = "Host chose " + (result.mode || "inline") + " instead of " + mode + ".";
        } catch {
            byId("mode-note").textContent = "This host could not change display mode; the inline view still works.";
        }
    }

    /**
     * Persist only nonsecret presentation state within the current widget.
     * Authoritative samples and account selection remain server scoped.
     */
    function persistSelection() {
        if (window.openai?.setWidgetState) {
            try { window.openai.setWidgetState({ selectedGrill: activeGrill }); } catch {}
        }
    }

    /** Report inline height after render; do not prescribe the host's PiP size. */
    function sizeChanged() {
        if (initialized && (hostContext.displayMode || "inline") === "inline") {
            notify("ui/notifications/size-changed", { height: document.body.scrollHeight });
        }
    }

    // ------------------ RENDER AUTHORIZED TELEMETRY ------------------
    const f = (value) => Number.isFinite(value) ? value + "°F" : "—";
    const pct = (value) => Number.isFinite(value) ? value + "%" : "—";
    const when = (value) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "Unknown receipt time";
    const yesNo = (value) => value === true ? "On" : value === false ? "Off" : "Unknown";

    /** Construct a safe element; device values are always inserted as text. */
    function el(tag, text, css) {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (css) node.className = css;
        return node;
    }

    /** Render only an explicit snapshot, and label it with source and receipt time. */
    function draw(sample, label) {
        byId("time").textContent = sample ? label + " · " + when(sample.received_at) + " · " + (sample.connected ? "reported connected" : "reported disconnected") : "No stored sample yet.";
        byId("chamber").textContent = f(sample?.grill_f);
        byId("target").textContent = f(sample?.setpoint_f);
        byId("pellets").textContent = pct(sample?.pellets_pct);
        byId("mode").textContent = sample?.mode ?? "—";
        const probes = byId("probes");
        probes.replaceChildren();
        for (const probe of sample?.probes ?? []) {
            const card = el("div", undefined, "metric");
            card.append(el("span", "Probe " + probe.channel),
                el("strong", f(probe.temperature_f)),
                el("small", "Target " + f(probe.target_f) + " · " + (probe.connected ? "Connected" : "Disconnected")));
            probes.append(card);
        }
        if (!probes.childNodes.length) probes.append(el("p", "No probe reported.", "muted"));
        const settings = sample?.reported_settings;
        byId("smoke-indicator").textContent=yesNo(settings?.super_smoke);
        byId("warm-indicator").textContent=yesNo(settings?.keep_warm);
        byId("settings").textContent = settings
            ? "Super Smoke: " + yesNo(settings.super_smoke) + " · Keep Warm: " + yesNo(settings.keep_warm) + " · Timer: " + (Number.isFinite(settings.timer_seconds_remaining) ? settings.timer_seconds_remaining + " seconds remaining" : "Unknown")
            : "Additional settings not reported in this sample.";
        sizeChanged();
    }

    /** Draw the recent recorded rows newest-first, without filling gaps. */
    function drawHistory(samples) {
        latestSamples = Array.isArray(samples) ? samples : [];
        updateAnalytics(latestSamples);
        const tbody = byId("rows");
        tbody.replaceChildren();
        for (const sample of latestSamples.slice(-10).reverse()) {
            const row = el("tr");
            row.append(el("td", when(sample.received_at)), el("td", f(sample.grill_f)),
                el("td", (sample.probes ?? []).map(p => p.channel + ": " + f(p.temperature_f)).join(" · ") || "—"));
            tbody.append(row);
        }
        sizeChanged();
    }

    /** Expose server-supplied private navigation; a click never executes a grill command. */
    function showLink(id, url) {
        const link=byId(id);
        // Reject non-HTTPS, credentials, and unexpected paths before exposing it.
        try {
            const parsed=new URL(url);
            if(parsed.protocol!=="https:"||parsed.username||parsed.password||parsed.pathname!=="/"||parsed.search)throw Error("Invalid dashboard URL");
            link.setAttribute("href",parsed.href);link.hidden=false;
        }catch{link.hidden=true;link.setAttribute("href","");}
    }

    /** Render the tool result from this invocation. Restore only a valid selection. */
    function openDashboard(data) {
        showLink("dashboard-link",data.dashboard_url);
        byId("connected").hidden = !data.configured;
        if (!data.configured) {
            byId("state").textContent = "Connection not configured. Connect your Traeger account on your private WiFIRE setup page, then invoke this dashboard again.";
            sizeChanged();
            return;
        }
        currentGrills = Array.isArray(data.grills) ? data.grills : [];
        const select = byId("grill");
        select.replaceChildren();
        if (currentGrills.length !== 1) {
            const placeholder = el("option", currentGrills.length ? "Select grill" : "No grill listed");
            placeholder.value = "";
            select.append(placeholder);
        }
        for (const grill of currentGrills) {
            const option = el("option", grill.name);
            option.value = grill.grill_id;
            select.append(option);
        }
        const remembered = window.openai?.widgetState?.selectedGrill;
        const chosen = [remembered, data.selected_grill_id].find(id => currentGrills.some(g => g.grill_id === id));
        activeGrill = chosen ?? (currentGrills.length === 1 ? currentGrills[0].grill_id : "");
        select.value = activeGrill;
        drawHistory(activeGrill === data.selected_grill_id ? data.samples : []);
        draw(latestSamples.at(-1), "Most recent recorded sample");
        byId("state").textContent = "Account connected · " + (activeGrill ? "recent stored log; refresh log for the selected historical window or read live." : "select a grill.");
        if (activeGrill && activeGrill !== data.selected_grill_id) void safeRun(readHistory, "Reading selected grill log…");
    }

    /** Serialize browser actions; preserve prior readings and label failures as stale. */
    async function safeRun(action, label, control = false) {
        const alert=byId("control-error");
        if (busy) {
            if(control)alert.textContent="Another request is running. Wait for its result, then check proposal status.";
            return;
        }
        if(control)alert.textContent="";
        busy = true;
        byId("state").textContent = label;
        for (const id of ["refresh","history","grill"]) byId(id).disabled = true;
        try { await action(); }
        catch (error) {
            byId("state").textContent = error.message || "Read failed. Check connection and refresh status.";
            if(control)alert.textContent=byId("state").textContent;
        }
        finally {
            busy = false;
            for (const id of ["refresh","history","grill"]) byId(id).disabled = false;
            sizeChanged();
        }
    }

    /** Read existing recorded telemetry only; safe for an open-view log refresh. */
    async function readHistory() {
        if (!activeGrill) return;
        const end=byId("history-end").value;
        const hours=Number(byId("history-hours").value)||24;
        const data = await serverTool("get_cook_history", { grill_id:activeGrill, hours, ...(end?{end_at:new Date(end).toISOString()}:{}) });
        drawHistory(data.samples ?? []);
        draw(latestSamples.at(-1), "Most recent recorded sample");
        byId("state").textContent = "Recorded history refreshed. This is not a new device sample.";
    }

    /** A deliberate user tap requests the next device observation and stores it if connected. */
    async function readLive() {
        if (!activeGrill) throw new Error("Select a grill first.");
        try {
            const data = await serverTool("get_live_snapshot", { grill_id:activeGrill });
            draw(data, "Newly received telemetry");
            if (data.connected && !byId("history-end").value) drawHistory([...latestSamples,data].slice(-600));
            byId("state").textContent = data.connected ? "Received and recorded a new WiFIRE sample." : "Grill reported disconnected; no sample recorded.";
        } catch (error) {
            byId("time").textContent = "Live read failed. Displayed readings, if any, are NOT current.";
            mostRecentActive = false; drawAnalytics();
            throw error;
        }
    }

    /** Explicitly enable one-minute stored-log refresh for at most 30 minutes while visible. */
    function stopAuto() {
        if (autoTimer !== null) clearInterval(autoTimer);
        autoTimer = null;
        byId("auto").textContent = "Auto-refresh log: off";
    }
    function toggleAuto() {
        if (autoTimer !== null) return stopAuto();
        autoUntil = Date.now() + 30 * 60000;
        byId("auto").textContent = "Auto-refresh log: on (30 min)";
        autoTimer = setInterval(() => {
            if (Date.now() >= autoUntil || document.hidden || !activeGrill) return stopAuto();
            void safeRun(async () => {
                try { await readHistory(); }
                catch (error) { stopAuto(); throw error; }
            }, "Refreshing recorded log…");
        }, 60000);
    }

    // ------------------ USER INPUTS AND HOST LIFECYCLE ------------------
    byId("cook-window").onchange=drawAnalytics;
    byId("forecast-target").onchange=drawAnalytics;
    byId("history-end").onchange=()=>safeRun(readHistory,"Reading historical cook window…");
    byId("history-hours").onchange=()=>safeRun(readHistory,"Reading historical cook window…");
    /** Prepare only; this iframe has no browser approval or apply path. */
    async function controlPreview(prepare) {
        if(!activeGrill)throw Error("Select a grill from your connected account first.");
        const args={grill_id:activeGrill};
        if(prepare){
            args.kind=byId("control-kind").value;
            args.value=args.kind==="shutdown"?true:args.kind==="temperature"?Number(byId("control-temp").value):byId("control-switch").value==="true";
            if(args.kind==="keep_warm"&&args.value===true){
                args.probe_channel=byId("control-probe").value.trim();
                if(!args.probe_channel)throw Error("Enter the exact connected probe channel shown in the probe cards.");
            }
            if(args.kind==="temperature"&&!byId("control-temp").value)
                throw Error("Enter the setpoint (165–500°F in 5°F steps).");
            if(byId("control-model").value)args.confirmed_model=byId("control-model").value;
            // Keep Warm OFF infers the resume temperature from server history.
        }
        const r=await serverTool(prepare?"prepare_grill_adjustment":"get_grill_adjustment",args);
        showLink("approval-link",r.approval_url);
        byId("control-info").textContent=(r.enabled?"Trial enabled":"Trial disabled")+" · "+(r.plan?r.plan.status+": "+r.plan.requested.kind+" → "+r.plan.requested.value:r.note??"No pending proposal.")+" Review on your private dashboard.";
        if(!r.enabled)byId("control-error").textContent="Trial runtime disabled. Ask the integration owner to enable a specific onsite trial; preparing a proposal alone cannot authorize a physical write.";
    }
    byId("control-temp").disabled=byId("control-kind").value!=="temperature"; byId("control-switch").disabled=byId("control-kind").value==="temperature"||byId("control-kind").value==="shutdown"; byId("control-probe").disabled=byId("control-kind").value!=="keep_warm"||byId("control-switch").value!=="true";
    byId("control-kind").onchange=()=>{byId("control-temp").disabled=byId("control-kind").value!=="temperature"; byId("control-switch").disabled=byId("control-kind").value==="temperature"||byId("control-kind").value==="shutdown"; byId("control-probe").disabled=byId("control-kind").value!=="keep_warm"||byId("control-switch").value!=="true";};
    byId("control-switch").onchange=byId("control-kind").onchange;
    byId("control-prepare").onclick=()=>safeRun(()=>controlPreview(true),"Preparing exact proposal without a write…",true);
    byId("control-status").onclick=()=>safeRun(()=>controlPreview(false),"Reading proposal status…",true);
    byId("pin").onclick = () => display("pip");
    byId("inline").onclick = () => display("inline");
    byId("refresh").onclick = () => safeRun(readLive,"Waiting for fresh WiFIRE telemetry…");
    byId("history").onclick = () => safeRun(readHistory,"Reading stored observations…");
    byId("auto").onclick = toggleAuto;
    byId("grill").onchange = () => {
        activeGrill = byId("grill").value;
        persistSelection();
        drawHistory([]); draw(null,"");
        void safeRun(readHistory,"Reading selected grill log…");
    };
    document.addEventListener("visibilitychange", () => { if (document.hidden) stopAuto(); });
    window.addEventListener("pagehide", stopAuto);
    window.addEventListener("message", event => {
        if (event.source !== parentHost || event.data?.jsonrpc !== "2.0") return;
        const message = event.data;
        if (message.id !== undefined && pending.has(message.id)) {
            const p = pending.get(message.id);
            clearTimeout(p.timer);
            pending.delete(message.id);
            if (message.error) p.reject(new Error("Chat host rejected the request."));
            else p.resolve(message.result);
            return;
        }
        if (message.method === "ui/notifications/tool-result") {
            initialResult = message.params;
            if (initialized) {
                try { openDashboard(decode(initialResult)); }
                catch (error) { byId("state").textContent = error.message; }
            }
        }
        if (message.method === "ui/notifications/host-context-changed") applyHostContext(message.params ?? {});
        if (message.method === "ui/resource-teardown") {
            stopAuto();
            if (message.id !== undefined) parentHost.postMessage({jsonrpc:"2.0",id:message.id,result:{}}, "*");
        }
    });

    // Host owns display and lifecycle. The preference for PiP is a hint; a
    // user can select "Keep visible" if it is available, or stay inline.
    rpc("ui/initialize", { appInfo:{ name:"WiFIRE Cook Monitor",version:"0.1.0" },
        appCapabilities:{ availableDisplayModes:["inline","pip","fullscreen"] },
        protocolVersion:"2026-01-26" }).then(result => {
            initialized = true;
            notify("ui/notifications/initialized");
            applyHostContext(result.hostContext ?? {});
            if (initialResult) openDashboard(decode(initialResult));
            else if (window.openai?.toolOutput?.grills) openDashboard(window.openai.toolOutput);
            else byId("state").textContent = "Waiting for the dashboard tool result…";
        }).catch(error => { byId("state").textContent = error.message; });
</script>
</body>
</html>`;
