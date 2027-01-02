/**
 * Verify the standalone MCP Apps resource and browser bridge using synthetic
 * host messages. This proves protocol shape and UI state transitions, not
 * actual ChatGPT client support or any hardware-control capability.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import worker, { normalizeState, seal } from "../worker/index.js";
import { WIDGET_HTML, WIDGET_URI } from "../worker/chat-widget.js";

const owner = "fixture-owner";
const grill = { grill_id: "fixture-grill", name: "Fixture grill" };
const sample = {
    ...grill,
    received_at: "2026-01-01T12:00:00Z",
    connected: true,
    mode: "Manual Cook",
    reported_units: "F",
    grill_f: 225,
    setpoint_f: 225,
    pellets_pct: 50,
    probes: [{ channel: "p0", connected: true, temperature_f: 100, target_f: 145 }],
    reported_settings: { super_smoke: false, keep_warm: false, timer_seconds_remaining: null },
};
const dashboardResult = {
    configured: true,
    grills: [grill],
    selected_grill_id: grill.grill_id,
    samples: [sample],
    note: "Sampled readings only.",
    grill_control: "disabled",
    dashboard_url: "https://example.test/",
    session_control: "enabled",
};

async function request(method, params = {}, authenticated = true, env = {}) {
    return (
        await worker.fetch(
            new Request("https://example.test/mcp", {
                method: "POST",
                headers: authenticated ? { "oai-authenticated-user-id": owner } : {},
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
            }),
            env,
        )
    ).json();
}

test("MCP discovery advertises resources and links only the render tool to the static HTML", async () => {
    const discovery = await request("server/discover");
    assert.ok(discovery.result.capabilities.resources);
    const tools = (await request("tools/list")).result.tools;
    assert.deepEqual(
        tools.filter((t) => t._meta?.ui?.resourceUri).map((t) => t.name),
        ["open_cook_dashboard"],
    );
    const catalog = (await request("resources/list")).result.resources;
    assert.equal(catalog[0].uri, WIDGET_URI);
    assert.equal(catalog[0].mimeType, "text/html;profile=mcp-app");
    const content = (await request("resources/read", { uri: WIDGET_URI }, false)).result
        .contents[0];
    assert.equal(content.text, WIDGET_HTML);
    assert.equal(content._meta.ui.preferredDisplayMode, "pip");
    assert.deepEqual(content._meta.ui.availableDisplayModes, ["inline", "pip", "fullscreen"]);
    assert.doesNotMatch(content.text, /fixture-owner|fixture-grill|AUTH_ENCRYPTION_KEY/);
    const unknown = await request("resources/read", { uri: "ui://unknown" });
    assert.equal(unknown.error.code, -32002);
});

test("Render tool requires owner and returns connect guidance without leaking tokens or reaching upstream", async () => {
    const unauthorized = await request(
        "tools/call",
        { name: "open_cook_dashboard", arguments: {} },
        false,
    );
    assert.equal(unauthorized.result.isError, true);
    const env = {
        DB: {
            prepare() {
                return {
                    bind(id) {
                        assert.equal(id, owner);
                        return { first: async () => null };
                    },
                };
            },
        },
    };
    const r = await request(
        "tools/call",
        { name: "open_cook_dashboard", arguments: {} },
        true,
        env,
    );
    assert.equal(r.result.isError, false);
    assert.deepEqual(r.result.structuredContent.grills, []);
    assert.equal(r.result.structuredContent.configured, false);
    assert.equal(r.result.structuredContent.grill_control, "disabled");
});

test("Render tool opens current account inventory and history without starting a live device read", async (t) => {
    const env = {
        WIFIRE_DASHBOARD_ORIGIN:"https://example.test",
        AUTH_ENCRYPTION_KEY: btoa(
            String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
        ),
    };
    const encrypted = await seal(
        {
            idToken: "fixture-id-token",
            refreshToken: "fixture-refresh",
            expiresAt: Date.now() + 3600000,
        },
        owner,
        env,
    );
    const queries = [];
    env.DB = {
        prepare(sql) {
            return {
                bind(...args) {
                    queries.push({ sql, args });
                    assert.equal(args[0], owner);
                    return {
                        first: async () =>
                            sql.startsWith("SELECT 1") ? { 1: 1 } : { encrypted_auth: encrypted },
                        all: async () => ({ results: [{ payload: JSON.stringify(sample) }] }),
                    };
                },
            };
        },
    };
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url) => {
        calls.push(url);
        assert.match(url, /\/users\/self$/);
        return new Response(
            JSON.stringify({ things: [{ thingName: grill.grill_id, friendlyName: grill.name }] }),
            { status: 200 },
        );
    });
    const r = await request(
        "tools/call",
        { name: "open_cook_dashboard", arguments: {} },
        true,
        env,
    );
    assert.equal(r.result.isError, false);
    assert.deepEqual(r.result.structuredContent.samples, [sample]);
    assert.equal(r.result.structuredContent.selected_grill_id, grill.grill_id);
    assert.equal(r.result.structuredContent.dashboard_url,"https://example.test/");
    assert.equal(calls.length, 1);
    assert.ok(queries.some((q) => q.sql.includes("FROM samples") && q.args[1] === grill.grill_id));
    assert.doesNotMatch(JSON.stringify(r), /fixture-id-token|fixture-refresh/);
});

test("Additional settings are source-informed, read-only, nullable and connection-aware", () => {
    const state = {
        status: { connected: true, units: 1, smoke: 0, cook_timer_end: 5000, time: 4900 },
        settings: { smoke: 1, keepwarm: true },
    };
    assert.deepEqual(normalizeState(state, grill).reported_settings, {
        super_smoke: false,
        keep_warm: true,
        timer_seconds_remaining: 100,
    });
    assert.deepEqual(
        normalizeState({ status: { connected: true, units: 1 } }, grill).reported_settings,
        { super_smoke: null, keep_warm: null, timer_seconds_remaining: null },
    );
    state.status.connected = false;
    assert.equal(normalizeState(state, grill).reported_settings.keep_warm, null);
    state.status.connected = true;
    state.status.smoke = "unknown";
    assert.equal(normalizeState(state, grill).reported_settings.super_smoke, null);
});

class Element {
    constructor() {
        this.childNodes = [];
        this.style = {};
        this.attributes = {};
        this.textContent = "";
        this.value = "";
        this.hidden = false;
        this.disabled = false;
        this.scrollHeight = 400;
        this.className = "";
        this.classList = { toggle: () => {} };
    }
    setAttribute(key, value) { this.attributes[key] = value; }
    append(...items) {
        this.childNodes.push(...items);
    }
    replaceChildren(...items) {
        this.childNodes = items;
    }
}

/**
 * The VM simulates an isolated iframe and trusted parent. Inputs: host options,
 * authorized result and mock tool output. Output: DOM nodes, sent messages and
 * fake timer callbacks for asserting behavior without an actual host.
 */
async function fixture({ modes = ["inline", "pip", "fullscreen"], actualMode = "pip" } = {}) {
    const nodes = new Map(),
        handlers = {},
        documentEvents = {},
        messages = [],
        intervals = new Map();
    let intervalId = 0,
        fail = false;
    const document = {
        hidden: false,
        body: new Element(),
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, new Element());
            return nodes.get(id);
        },
        createElement() {
            return new Element();
        },
        createElementNS(namespace, tag) {
            const e = new Element(); e.tagName = tag; return e;
        },
        addEventListener(name, fn) {
            documentEvents[name] = fn;
        },
    };
    const deliver = (message) =>
        handlers.message({ source: parent, data: { jsonrpc: "2.0", ...message } });
    const parent = {
        postMessage(message) {
            messages.push(message);
            switch (message.method) {
                case "ui/initialize":
                    queueMicrotask(() =>
                        deliver({
                            id: message.id,
                            result: {
                                protocolVersion: "2026-01-26",
                                hostContext: {
                                    displayMode: "inline",
                                    availableDisplayModes: modes,
                                },
                            },
                        }),
                    );
                    break;
                case "ui/notifications/initialized":
                    queueMicrotask(() =>
                        deliver({
                            method: "ui/notifications/tool-result",
                            params: { structuredContent: dashboardResult, isError: false },
                        }),
                    );
                    break;
                case "ui/request-display-mode":
                    queueMicrotask(() => deliver({ id: message.id, result: { mode: actualMode } }));
                    break;
                case "tools/call": {
                    const name = message.params.name;
                    const data =
                        name === "get_live_snapshot"
                            ? { ...sample, grill_f: 230 }
                            : { samples: [sample] };
                    queueMicrotask(() =>
                        deliver({
                            id: message.id,
                            result: fail
                                ? {
                                      isError: true,
                                      content: [{ type: "text", text: "No fresh reading." }],
                                  }
                                : {
                                      isError: false,
                                      content: [{ type: "text", text: JSON.stringify(data) }],
                                  },
                        }),
                    );
                    break;
                }
                default:
                    break;
            }
        },
    };
    const window = {
        parent,
        addEventListener(name, fn) {
            handlers[name] = fn;
        },
    };
    const js = WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/)[1];
    await runInNewContext(js, {
        window,
        document,
        URL,
        setTimeout,
        clearTimeout,
        Date,
        setInterval(fn) {
            const id = ++intervalId;
            intervals.set(id, fn);
            return id;
        },
        clearInterval(id) {
            intervals.delete(id);
        },
    });
    // Host notifications can be asynchronous; flush the microtask queue.
    await Promise.resolve();
    return {
        document,
        messages,
        intervals,
        documentEvents,
        handlers,
        fail: () => {
            fail = true;
        },
        deliver,
    };
}

test("Chat widget renders server history, requests PiP only through host, and live refresh invokes existing tool", async () => {
    const { document, messages } = await fixture();
    const node = (id) => document.getElementById(id);
    assert.equal(node("connected").hidden, false);
    assert.equal(node("chamber").textContent, "225°F");
    assert.equal(node("cook-analytics").childNodes[0].tagName, "svg");
    assert.match(node("time").textContent, /Most recent recorded/);
    assert.equal(
        messages.some((m) => m.method === "tools/call"),
        false,
    );
    await node("pin").onclick();
    assert.ok(
        messages.some((m) => m.method === "ui/request-display-mode" && m.params.mode === "pip"),
    );
    await node("refresh").onclick();
    assert.equal(node("chamber").textContent, "230°F");
    assert.ok(
        messages.some((m) => m.method === "tools/call" && m.params.name === "get_live_snapshot"),
    );
});

test("Host can deny PiP or choose fullscreen; user retains inline dashboard", async () => {
    const { document, messages } = await fixture({
        modes: ["inline", "fullscreen"],
        actualMode: "fullscreen",
    });
    const node = (id) => document.getElementById(id);
    assert.equal(node("pin").disabled, true);
    assert.match(node("mode-note").textContent, /does not offer/);
    assert.equal(
        messages.some((m) => m.method === "ui/request-display-mode"),
        false,
    );
    const other = await fixture({ actualMode: "fullscreen" });
    await other.document.getElementById("pin").onclick();
    assert.match(
        other.document.getElementById("mode-note").textContent,
        /fullscreen instead of pip/,
    );
});

test("Auto log updates use history only; hidden view stops poll and never touches physical grill", async () => {
    const { document, messages, intervals, documentEvents } = await fixture();
    const node = (id) => document.getElementById(id);
    node("auto").onclick();
    assert.equal(intervals.size, 1);
    await [...intervals.values()][0]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
        messages.some((m) => m.method === "tools/call" && m.params.name === "get_cook_history"),
    );
    assert.equal(
        messages.some((m) => m.method === "tools/call" && m.params.name === "get_live_snapshot"),
        false,
    );
    document.hidden = true;
    documentEvents.visibilitychange();
    assert.equal(intervals.size, 0);
});

test("Different-frame messages are ignored and failed live read marks prior value not current", async () => {
    const { document, handlers, fail } = await fixture();
    const node = (id) => document.getElementById(id);
    handlers.message({
        source: {},
        data: {
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: { structuredContent: { configured: false } },
        },
    });
    assert.equal(node("connected").hidden, false);
    fail();
    await node("refresh").onclick();
    assert.equal(node("chamber").textContent, "225°F");
    assert.match(node("time").textContent, /NOT current/);
});


test("CookIQ widget presents a direct private dashboard link without calling control tools",async()=>{
    const {document,messages}=await fixture();
    const link=document.getElementById("dashboard-link");
    assert.equal(link.hidden,false);
    assert.equal(link.attributes.href,"https://example.test/");
    assert.ok(!messages.some(m=>m.method==="tools/call"&&m.params.name.includes("adjustment")));
});
