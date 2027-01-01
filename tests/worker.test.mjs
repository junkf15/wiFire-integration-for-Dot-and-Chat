/**
 * Offline regression tests. Inputs are synthetic fixtures; outputs are assertions.
 * No real Traeger access, account data or credential is used by this test file.
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker, {
    normalizeState,
    validSignedURL,
    connectPacket,
    subscribePacket,
    splitFrames,
    decodePublish,
    executeTool,
    cognito,
    listGrills,
    nextState,
    awaitNewDeviceState,
    seal,
    unseal,
} from "../worker/index.js";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
// Minimal device identity and a representative state packet; both are made-up fixtures.
const grill = { grill_id: "sample-grill", name: "Sample" };
const fixture = {
    features: { pellet_sensor_connected: 1 },
    status: {
        connected: true,
        units: 1,
        grill: 227,
        set: 225,
        system_status: 6,
        pellet_level: 45,
        acc: [{ type: "probe", channel: "W1", con: 1, probe: { get_temp: 59, set_temp: 140 } }],
    },
};
// Helper input: numeric bytes or mock JSON; output: Uint8Array / HTTP Response for fixtures.
const bytes = (...a) => Uint8Array.from(a);
const apiResult = (body) => new Response(JSON.stringify(body), { status: 200 });
// Purpose: Use a synthetic Fahrenheit state and fixed timestamp. Assert the normalized grill, probe, pellet and operating-mode fields.
test("normalizes a live Fahrenheit snapshot", () => {
    const s = normalizeState(fixture, grill, "2026-12-25T21:27:00Z");
    assert.equal(s.grill_f, 227);
    assert.equal(s.probes[0].temperature_f, 59);
    assert.equal(s.pellets_pct, 45);
    assert.equal(s.mode, "Manual Cook");
});
// Purpose: Clone the fixture, switch to Celsius and disconnect one probe; undefined units and offline hardware must produce null values.
test("Celsius conversion; disconnected and unknown readings stay null", () => {
    const f = structuredClone(fixture);
    f.status.units = 0;
    f.status.grill = 107;
    f.status.acc[0].probe.get_temp = 15;
    f.status.acc[0].con = 0;
    assert.equal(normalizeState(f, grill).grill_f, 224.6);
    assert.equal(normalizeState(f, grill).probes[0].temperature_f, null);
    f.status.units = null;
    assert.equal(normalizeState(f, grill).grill_f, null);
    f.status.connected = false;
    assert.equal(normalizeState(f, grill).pellets_pct, null);
});
// Purpose: Set the hopper reading to zero. Without the explicit sensor capability it is unknown; with the capability it is a real zero.
test("missing pellet sensor unavailable, zero is valid only with capability", () => {
    const f = structuredClone(fixture);
    f.status.pellet_level = 0;
    f.features = {};
    assert.equal(normalizeState(f, grill).pellets_pct, null);
    f.features = { pellet_sensor_connected: 1 };
    assert.equal(normalizeState(f, grill).pellets_pct, 0);
});
// Purpose: Supply one allowed AWS IoT WebSocket URL and several invalid endpoints. Only the signed regional host and MQTT path are accepted.
test("MQTT hostname allowlist, protocol and path", () => {
    assert.ok(validSignedURL("wss://x-ats.iot.us-west-2.amazonaws.com/mqtt?sig=test"));
    for (const u of [
        "wss://attacker.example/mqtt",
        "wss://x.iot.us-west-2.amazonaws.com.evil.example/mqtt",
        "ws://x.iot.us-west-2.amazonaws.com/mqtt",
        "wss://x.iot.us-west-2.amazonaws.com/other",
    ])
        assert.throws(() => validSignedURL(u));
});
// Purpose: Build CONNECT and SUBSCRIBE bytes, decode the frames, and check the protocol level and requested QoS.
test("MQTT connect and subscribe wire frames", () => {
    let r = splitFrames(connectPacket("abc"));
    assert.equal(r.frames[0].type, 16);
    assert.equal(r.frames[0].body[6], 4);
    r = splitFrames(subscribePacket("test/topic"));
    assert.equal(r.frames[0].type, 130);
    assert.equal(r.frames[0].body.at(-1), 1);
});
// Purpose: Provide a complete CONNACK followed by a partial SUBACK. The parser must preserve incomplete bytes for later input.
test("MQTT partial and combined frames", () => {
    const r = splitFrames(bytes(0x20, 2, 0, 0, 0x90, 3, 0));
    assert.equal(r.frames.length, 1);
    assert.deepEqual([...r.rest], [0x90, 3, 0]);
});
// Purpose: Supply an invalid MQTT remaining-length continuation sequence; parsing must reject it rather than consume unbounded data.
test("reject malformed length", () =>
    assert.throws(() => splitFrames(bytes(0x30, 128, 128, 128, 128, 0))));
// Purpose: Use a synthetic QoS 1 retained PUBLISH. Confirm topic, identifier, retained flag and payload boundaries are decoded correctly.
test("publish parser preserves QoS, packet identifier and retained flag", () => {
    const f = { type: 0x33, body: bytes(0, 1, 97, 0, 7, 123, 125) };
    const p = decodePublish(f);
    assert.equal(p.topic, "a");
    assert.equal(p.qos, 1);
    assert.equal(p.retained, true);
    assert.deepEqual([...p.packetId], [0, 7]);
});
// Purpose: Inject a fake Cognito MFA challenge. Check the fixed URL and auth flow, and require a sanitized authentication failure.
test("Cognito challenge fails closed and only allows fixed endpoint", async () => {
    await assert.rejects(
        cognito(
            "USER_PASSWORD_AUTH",
            { USERNAME: "test@example.invalid", PASSWORD: "fixture" },
            async (url, options) => {
                assert.equal(url, "https://cognito-idp.us-west-2.amazonaws.com/");
                assert.equal(JSON.parse(options.body).AuthFlow, "USER_PASSWORD_AUTH");
                return apiResult({ ChallengeName: "SMS_MFA" });
            },
        ),
        /challenge/,
    );
});
// Purpose: Expose a synthetic account body containing unrelated private fields and an invalid identifier; output only the permitted grill ID and display name.
test("grill listing omits unrelated account PII", async () => {
    const result = await listGrills({ idToken: "fixture" }, async () =>
        apiResult({
            email: "private",
            things: [
                { thingName: "abc", friendlyName: "Grill", serial: "private" },
                { thingName: "bad/other" },
            ],
        }),
    );
    assert.deepEqual(result, [{ grill_id: "abc", name: "Grill" }]);
});
// Purpose: Use a random test-only AES key. Encryption must hide tokens, decrypt for the original owner, and fail with another owner.
test("encrypted credentials bind to owner and wrong key fails", async () => {
    const env = {
        AUTH_ENCRYPTION_KEY: btoa(
            String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
        ),
    };
    const auth = { idToken: "test-ID", refreshToken: "test-refresh", expiresAt: 100 };
    const sealed = await seal(auth, "owner-1", env);
    assert.ok(!sealed.includes("test-refresh"));
    assert.deepEqual(await unseal(sealed, "owner-1", env), auth);
    await assert.rejects(unseal(sealed, "owner-2", env));
});
// Purpose: Call tools/list and compare names to the read-only allowlist. Each tool must reject missing owner identity; an unsupported command must remain unavailable.
test("MCP tools list contains only telemetry, metadata and gated adjustment tools, all calls require identity", async () => {
    const res = await worker.fetch(
        new Request("https://example.test/mcp", {
            method: "POST",
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
        {},
    );
    const list = (await res.json()).result.tools;
    assert.deepEqual(
        list.map((t) => t.name),
        [
            "list_grills",
            "get_live_snapshot",
            "get_cook_history",
            "get_cook_analysis",
            "configure_weather_capture",
            "get_grill_adjustment",
            "prepare_grill_adjustment",
            "apply_grill_adjustment",
            "revoke_grill_adjustment",
            "reconcile_grill_adjustment",
            "prepare_cook_session",
            "get_cook_session",
            "step_cook_session",
            "set_cook_direction",
            "stop_cook_session",
            "open_cook_dashboard",
            "connection_status",
        ],
    );
    for (const t of list)
        await assert.rejects(executeTool(t.name, {}, null, {}), /Authentication required/);
    await assert.rejects(executeTool("set_temperature", {}, "owner", {}), /Unsupported tool/);
});
// Purpose: POST to the private connection page with missing identity or wrong origin. Expect 401 and 403 before upstream calls.
test("connection route requires identity and same origin", async () => {
    const req = (headers) =>
        new Request("https://example.test/connect", { method: "POST", headers, body: "{}" });
    assert.equal((await worker.fetch(req({}), {})).status, 401);
    assert.equal(
        (
            await worker.fetch(
                req({ "oai-authenticated-user-id": "owner", origin: "https://bad.example" }),
                {},
            )
        ).status,
        403,
    );
});
// Purpose: Create a local fake WebSocket and HTTP transport, generate a retained then non-retained PUBLISH, and confirm only MQTT protocol frames were sent.
test("mock websocket accepts fresh MQTT, discards retained, sends only protocol frames", async () => {
    // Simulate just the MQTT transport interface used by nextState; never open a socket.
    class WS {
        events = {};
        sent = [];
        addEventListener(n, f) {
            this.events[n] = f;
        }
        accept() {}
        close() {}
        send(a) {
            this.sent.push(a);
            const type = a[0] >> 4;
            if (type === 1)
                queueMicrotask(() => this.events.message({ data: bytes(0x20, 2, 0, 0).buffer }));
            if (type === 8) {
                const t = new TextEncoder().encode("prod/thing/update/g");
                const p = new TextEncoder().encode(
                    JSON.stringify({ status: { connected: true, units: 1, grill: 225 } }),
                );
                const body = Uint8Array.from([0, t.length, ...t, ...p]);
                const make = (hdr) => Uint8Array.from([hdr, body.length, ...body]).buffer;
                queueMicrotask(() => {
                    this.events.message({ data: make(0x31) });
                    this.events.message({ data: make(0x30) });
                });
            }
        }
    }
    const ws = new WS();
    let calls = [];
    const result = await nextState({ idToken: "test" }, "g", async (url, options) => {
        calls.push({ url, method: options.method ?? "GET" });
        return calls.length === 1
            ? apiResult({ signedUrl: "wss://x.iot.us-west-2.amazonaws.com/mqtt?sig=fixture" })
            : { webSocket: ws };
    });
    assert.equal(result.status.grill, 225);
    assert.deepEqual(
        ws.sent.map((a) => a[0] >> 4),
        [1, 8],
    );
    assert.ok(calls.every((c) => !c.url.includes("/commands")));
});

// A non-retained delivery with unchanged device time must not satisfy a control preflight.
test("control preflight waits for a newer device timestamp without sending a command", async () => {
    const prior = 1798767365;
    const topic = new TextEncoder().encode("prod/thing/update/g");
    const encoder = new TextEncoder();
    const sent=[];
    const events={};
    function publish(time, retained=false) {
        const body=Uint8Array.from([0,topic.length,...topic,...encoder.encode(JSON.stringify({status:{time}}))]);
        return Uint8Array.from([retained?0x31:0x30,body.length,...body]).buffer;
    }
    const ws={accept(){},close(){},addEventListener(name,fn){events[name]=fn;},send(a){
        const type=a[0]>>4;sent.push(type);
        if(type===1)queueMicrotask(()=>events.message({data:bytes(0x20,2,0,0).buffer}));
        if(type===8)queueMicrotask(()=>{
            events.message({data:publish(prior-60)});
            events.message({data:publish(prior)});
            events.message({data:publish(prior+60,true)});
            events.message({data:publish(prior+60)});
        });
    }};
    let calls=0;
    const result=await nextState({idToken:"fixture"},"g",async()=>++calls===1
        ?apiResult({signedUrl:"wss://x.iot.us-west-2.amazonaws.com/mqtt?sig=fixture"})
        :{webSocket:ws},new Date(prior*1000).toISOString());
    assert.equal(result.status.time,prior+60);
    assert.deepEqual(sent,[1,8]);
});

// Repeated MQTT receipts can share a device timestamp for an entire minute.
// Reopening passive reads avoids dependence on a long-lived upstream socket.
test("bounded independent passive reads wait for a later device timestamp",async()=>{
    const prior=1798768093;let now=prior*1000+15000,reads=0,pauses=0;
    const state=await awaitNewDeviceState(async()=>({status:{time:++reads<9?prior:prior+60}}),
        new Date(prior*1000).toISOString(),()=>now,async ms=>{now+=ms;pauses++;});
    assert.equal(state.status.time,prior+60);assert.equal(reads,9);assert.equal(pauses,8);
});

test("bounded passive reads reject stuck telemetry and do not retry unknown failures",async()=>{
    const prior=1798768093;let now=prior*1000+15000,reads=0;
    await assert.rejects(awaitNewDeviceState(async()=>{reads++;return{status:{time:prior}};},
        new Date(prior*1000).toISOString(),()=>now,async ms=>{now+=ms;}),/No newer device timestamp/);
    assert.ok(reads<=10);
    reads=0;
    await assert.rejects(awaitNewDeviceState(async()=>{reads++;throw Error("test unknown error");},
        new Date(prior*1000).toISOString(),()=>now,async ms=>{now+=ms;}),/test unknown error/);
    assert.equal(reads,1);
});

// A late sample is not usable even if its timestamp advances.
test("a fresh-looking frame returned after the preflight deadline is rejected",async()=>{
    const prior=1798768093;let now=prior*1000+15000;
    await assert.rejects(awaitNewDeviceState(async()=>{now+=66000;return{status:{time:prior+60}};},
        new Date(prior*1000).toISOString(),()=>now,async ms=>{now+=ms;}),/No newer device timestamp/);
});
