/**
 * Dashboard regression: server routes and browser view, with synthetic
 * inventory and readings only. No real Traeger traffic or physical commands.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import worker from "../worker/index.js";

const ownerHeaders = {
    "oai-authenticated-user-id": "fixture-owner",
    origin: "https://example.test",
};
const request = (path, body = {}, headers = ownerHeaders) =>
    new Request("https://example.test" + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    });
const sample = {
    grill_id: "fixture-grill",
    name: "Fixture grill",
    received_at: "2026-01-01T12:00:00Z",
    connected: true,
    mode: "Manual Cook",
    reported_units: "F",
    grill_f: 225,
    setpoint_f: 225,
    pellets_pct: 55,
    probes: [{ channel: "p0", connected: true, temperature_f: 100, target_f: 145 }],
    reported_settings: {super_smoke:true,keep_warm:false},
};

test("Every dashboard action requires authenticated same-origin identity before DB access", async () => {
    const env = {
        get DB() {
            throw Error("Unauthorized browser must not access database");
        },
    };
    for (const path of ["/grills", "/snapshot", "/history", "/weather-config", "/supervised-control", "/cook-session"]) {
        assert.equal((await worker.fetch(request(path, {}, {}), env)).status, 401);
        assert.equal(
            (
                await worker.fetch(
                    request(path, {}, { ...ownerHeaders, origin: "https://foreign.test" }),
                    env,
                )
            ).status,
            403,
        );
    }
});

test("Browser history delegates to the owner-scoped MCP query and rejects invalid ID", async () => {
    const queries = [];
    const env = {
        DB: {
            prepare(sql) {
                return {
                    bind(...args) {
                        queries.push({ sql, args });
                        return {
                            all: async () => ({ results: [{ payload: JSON.stringify(sample) }] }),
                        };
                    },
                };
            },
        },
    };
    const response = await worker.fetch(
        request("/history", { grill_id: "fixture-grill", hours: 12, user_id: "other-owner" }),
        env,
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).samples, [sample]);
    assert.deepEqual(queries[0].args.slice(0, 2), ["fixture-owner", "fixture-grill"]);
    assert.equal(
        (await worker.fetch(request("/history", { grill_id: "x/another-topic" }), env)).status,
        400,
    );
    assert.equal((await worker.fetch(request("/snapshot", { grill_id: "" }), env)).status, 400);
    assert.equal(queries.length, 1);
});

test("Browser snapshot without stored connection fails closed, never invents data", async () => {
    const env = {
        DB: {
            prepare() {
                return {
                    bind(owner) {
                        assert.equal(owner, "fixture-owner");
                        return { first: async () => null };
                    },
                };
            },
        },
    };
    const r = await worker.fetch(request("/snapshot", { grill_id: "fixture-grill" }), env);
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /Not connected/);
});

/**
 * Create the minimal DOM interface the real inline script uses. The fake
 * fetch callable returns only static JSON fixtures. No browser or grill network.
 */
async function browserFixture({
    configured = true,
    grills = [{ grill_id: "fixture-grill", name: "Fixture grill" }],
} = {}) {
    const elements = new Map(),
        calls = [];
    class Element {
        constructor() {
            this.childNodes = [];
        this.style = {};
        this.attributes = {};
            this.textContent = "";
            this.value = "";
            this.hidden = false;
            this.disabled = false;
            this.handlers = {};
            this.password = { value: "" };
        }
        setAttribute(key, value) { this.attributes[key] = value; }
    append(...children) {
            this.childNodes.push(...children);
        }
        replaceChildren(...children) {
            this.childNodes = children;
        }
        addEventListener(name, fn) {
            this.handlers[name] = fn;
        }
    }
    const document = {
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, new Element());
            return elements.get(id);
        },
        createElement() {
            return new Element();
        },
        createElementNS(namespace, tag) {
            const e = new Element(); e.tagName = tag; return e;
        },
    };
    const html = await (await worker.fetch(new Request("https://example.test/"), {})).text();
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    let failSnapshot = false,
        stored = [sample];
    const mockFetch = async (path, options) => {
        const body = JSON.parse(options.body);
        calls.push({ path, body });
        switch (path) {
            case "/status":
                return new Response(
                    JSON.stringify({ configured, grill_control: "disabled", live_verified: false }),
                );
            case "/grills":
                return new Response(JSON.stringify({ grills }));
            case "/cook-session":
                return new Response(JSON.stringify({enabled:false,session:null}));
            case "/supervised-control":
                return new Response(JSON.stringify({enabled:false,plan:null}));
            case "/history":
                return new Response(JSON.stringify({ samples: stored }));
            case "/snapshot":
                if (failSnapshot)
                    return new Response(
                        JSON.stringify({ error: "No fresh WiFIRE message arrived." }),
                        { status: 400 },
                    );
                stored = [...stored, { ...sample, grill_f: 230 }];
                return new Response(JSON.stringify(stored.at(-1)));
            case "/connect":
                return new Response(JSON.stringify({ connected: true, grills }));
            case "/disconnect":
                return new Response(JSON.stringify({ connected: false }));
            default:
                throw Error("Unexpected route");
        }
    };
    class FakeFormData {
        get(key) {
            return key === "username" ? "fixture@example.invalid" : "fixture-password";
        }
    }
    await runInNewContext(script, {
        document,
        fetch: mockFetch,
        FormData: FakeFormData,
        confirm: () => true,
    });
    return {
        document,
        calls,
        fail: () => {
            failSnapshot = true;
        },
    };
}

test("Saved connection opens dashboard with historical sample and no automatic live request", async () => {
    const { document, calls } = await browserFixture();
    const el = (id) => document.getElementById(id);
    assert.equal(el("setup").hidden, true);
    assert.equal(el("dashboard").hidden, false);
    assert.equal(el("grill-temp").textContent, "225°F");
    assert.equal(el("smoke-indicator").textContent,"On");
    assert.equal(el("warm-indicator").textContent,"Off");
    assert.equal(el("cook-analytics").childNodes[0].tagName, "svg");
    assert.match(el("sample-label").textContent, /Most recent stored sample/);
    assert.deepEqual(
        calls.map((call) => call.path),
        ["/status", "/grills", "/history", "/cook-session", "/supervised-control"],
    );
});

test("Live refresh renders actual response, and failure labels previous sample stale", async () => {
    const { document, calls, fail } = await browserFixture();
    const el = (id) => document.getElementById(id);
    await el("refresh").onclick();
    assert.equal(el("grill-temp").textContent, "230°F");
    assert.match(el("out").textContent, /received and recorded/);
    assert.equal(calls.filter((call) => call.path === "/snapshot").length, 1);
    fail();
    await el("refresh").onclick();
    assert.equal(el("grill-temp").textContent, "230°F");
    assert.match(el("sample-label").textContent, /not current/);
    assert.match(el("out").textContent, /No fresh/);
});

test("First successful connection switches from setup to dashboard and makes one read", async () => {
    const { document, calls } = await browserFixture({ configured: false });
    const el = (id) => document.getElementById(id);
    assert.equal(el("setup").hidden, false);
    await el("connect").handlers.submit({ preventDefault() {} });
    assert.equal(el("dashboard").hidden, false);
    assert.equal(el("setup").hidden, true);
    assert.equal(el("connect").password.value, "");
    assert.equal(calls.filter((call) => call.path === "/snapshot").length, 1);
});

test("Multiple account grills require selection; disconnect clears view without any new snapshot", async () => {
    const { document, calls } = await browserFixture({
        grills: [
            { grill_id: "first", name: "First" },
            { grill_id: "second", name: "Second" },
        ],
    });
    const el = (id) => document.getElementById(id);
    assert.equal(el("grill-select").value, "");
    assert.equal(
        calls.some((call) => ["/snapshot", "/history"].includes(call.path)),
        false,
    );
    await el("disconnect").onclick();
    assert.equal(el("dashboard").hidden, true);
    assert.equal(el("setup").hidden, false);
    assert.equal(el("grill-temp").textContent, "—");
});
