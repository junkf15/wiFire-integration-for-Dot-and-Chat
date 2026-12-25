import test from "node:test";
import assert from "node:assert/strict";
import worker, { normalizeState, validSignedURL, decodePublish, splitFrames, cognito, listGrills, executeTool } from "../worker/index.js";

const grill = { grill_id: "fixture-1", name: "Fixture" };
const jsonResponse = body => new Response(JSON.stringify(body), { status: 200 });
const request = (path, body, headers = {}) => new Request("https://example.test" + path, {
  method: "POST",
  headers,
  body: JSON.stringify(body),
});
const rpc = (method, params = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
const ownerHeaders = {
  "oai-authenticated-user-id": "fixture-owner",
  origin: "https://example.test",
};

test("reject malformed or non-object JSON-RPC requests", async () => {
  for (const value of [null, [], 1, {}, { jsonrpc: "1.0", method: "tools/list" }]) {
    const res = await worker.fetch(request("/mcp", value), {});
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, -32600);
  }
  const res = await worker.fetch(new Request("https://example.test/mcp", { method: "POST", body: "{" }), {});
  assert.equal((await res.json()).error.code, -32700);
});

test("unknown MCP methods and device control calls cannot run", async () => {
  const res = await worker.fetch(request("/mcp", rpc("unknown")), {});
  assert.equal((await res.json()).error.code, -32601);
  for (const name of ["set_temperature", "shutdown_grill", "set_probe_temperature", "remote_ignite"]) {
    const res = await worker.fetch(request("/mcp", rpc("tools/call", { name, arguments: {} }), ownerHeaders), {});
    const data = await res.json();
    assert.equal(data.result.isError, true);
    assert.match(data.result.content[0].text, /Unsupported tool/);
  }
});

test("unauthenticated MCP call returns error without accessing database", async () => {
  const env = { get DB() { throw Error("Database must not be accessed"); } };
  const res = await worker.fetch(request("/mcp", rpc("tools/call", { name: "connection_status" })), env);
  const data = await res.json();
  assert.equal(data.result.isError, true);
  assert.match(data.result.content[0].text, /Authentication required/);
});

test("unexpected failures never leak credential or driver details", async () => {
  const env = { DB: { prepare() { throw Error("database-private-fixture"); } } };
  const res = await worker.fetch(request("/mcp", rpc("tools/call", { name: "connection_status" }), ownerHeaders), env);
  const data = await res.json();
  assert.equal(data.result.isError, true);
  assert.doesNotMatch(JSON.stringify(data), /database-private-fixture/);
});

test("auth error responses do not echo provider response body or password", async () => {
  await assert.rejects(
    cognito("USER_PASSWORD_AUTH", { USERNAME: "sample@example.invalid", PASSWORD: "fixture-secret" },
      async () => new Response("fixture-secret", { status: 401 })),
    error => /HTTP 401/.test(error.message) && !error.message.includes("fixture-secret"),
  );
});

test("reject missing ID token and expired authentication", async () => {
  for (const AuthenticationResult of [{}, { IdToken: "fixture", ExpiresIn: null },
    { IdToken: "fixture", ExpiresIn: -1 }, { IdToken: {}, ExpiresIn: 3600 }]) {
    await assert.rejects(cognito("USER_PASSWORD_AUTH", {}, async () => jsonResponse({ AuthenticationResult })), /not confirmed/);
  }
});

test("refresh preserves previous refresh token only when provider omits rotation", async () => {
  const token = await cognito("REFRESH_TOKEN_AUTH", { REFRESH_TOKEN: "fixture-refresh" }, async () => jsonResponse({
    AuthenticationResult: { IdToken: "fixture-id", ExpiresIn: 3600 },
  }));
  assert.equal(token.refreshToken, "fixture-refresh");
  assert.ok(token.expiresAt > Date.now());
});

test("untrusted signed URL rejects credentials, fragments and ports", () => {
  for (const url of ["wss://user:pass@x.iot.us-west-2.amazonaws.com/mqtt",
    "wss://x.iot.us-west-2.amazonaws.com:445/mqtt",
    "wss://x.iot.us-west-2.amazonaws.com/mqtt#fragment"]) assert.throws(() => validSignedURL(url));
});

test("oversized and truncated MQTT frames fail closed", () => {
  assert.throws(() => splitFrames(Uint8Array.of(0x30, 0x81, 0x80, 0x40)), /exceeds limit/);
  assert.throws(() => decodePublish({ type: 0x32, body: Uint8Array.of(0, 1, 97) }), /packet id/);
  assert.throws(() => decodePublish({ type: 0x30, body: Uint8Array.of(0, 9, 97) }), /topic/);
});

test("invalid sensor or disconnected probes do not invent temperature", () => {
  const s = normalizeState({ features: { pellet_sensor_connected: 1 }, status: {
    connected: true, units: 1, grill: "invalid", set: 3000, pellet_level: -1, system_status: 999,
    acc: [{ type: "probe", channel: "probe-1", con: 1, probe: { get_temp: 999, set_temp: null } },
      { type: "probe", channel: "probe-2", con: 0, probe: { get_temp: 99 } }],
  } }, grill);
  assert.equal(s.grill_f, null);
  assert.equal(s.setpoint_f, null);
  assert.equal(s.pellets_pct, null);
  assert.equal(s.mode, "Unknown");
  assert.ok(s.probes.every(probe => probe.temperature_f === null));
});

test("reject invalid upstream grill response", async () => {
  await assert.rejects(listGrills({ idToken: "fixture" }, async () => jsonResponse({ things: {} })), /grill list/);
});

test("history queries bind owner, grill and bounded time range", async () => {
  const queries = [];
  const env = { DB: { prepare(sql) { return { bind(...args) {
    queries.push({ sql, args });
    return { all: async () => ({ results: [{ payload: '{"probe":59}' }, { payload: '{"probe":46}' }] }) };
  } }; } } };
  const result = await executeTool("get_cook_history", { grill_id: "fixture", hours: 999999 }, "owner-a", env);
  assert.deepEqual(result.samples, [{ probe: 46 }, { probe: 59 }]);
  assert.match(queries[0].sql, /WHERE user_id=\? AND grill_id=\? AND observed_at>=\?/);
  assert.deepEqual(queries[0].args.slice(0, 2), ["owner-a", "fixture"]);
  assert.ok(Math.abs(Date.now() - Date.parse(queries[0].args[2]) - 168 * 3600000) < 1000);
  await assert.rejects(executeTool("get_cook_history", {}, "owner-a", env), /Grill ID required/);
});

test("disconnect deletes only the authenticated owner's connection", async () => {
  const calls = [];
  const env = { DB: { prepare(sql) { return { bind(owner) {
    calls.push({ sql, owner });
    return { run: async () => ({ success: true }) };
  } }; } } };
  const res = await worker.fetch(request("/disconnect", { user_id: "other-owner" }, ownerHeaders), env);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [{ sql: "DELETE FROM connections WHERE user_id=?", owner: "fixture-owner" }]);
  assert.equal((await res.json()).connected, false);
});

test("private setup page uses no-store, framing restrictions and safe text rendering", async () => {
  const res = await worker.fetch(new Request("https://example.test/"), {});
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'self'/);
  const html = await res.text();
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /\.innerHTML\s*=/);
});
