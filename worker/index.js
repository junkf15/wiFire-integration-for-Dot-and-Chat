/**
 * WiFIRE Cook Monitor: monitor with disabled-by-default supervised trials derived from
 * johnvoipguy/Traeger-WiFire @8971c5b21864b4aca9b27d2f1c50c8fc01a161c4.
 * Copyright (c) 2025 John Watkins @johnvoipguy; MIT license in LICENSE.
 * The upstream auth, subscribed MQTT topic and sensor fields were adapted
 * from custom_components/traeger/traeger.py and sensor.py. Only strictly gated supervised adjustment proposals are exposed.
 */
import { WIDGET_URI, WIDGET_META, WIDGET_HTML } from "./chat-widget.js";
import { fieldHelp, HELP_CSS } from "./dashboard-help.js";
import { ANALYTICS_SCRIPT, cookWindows, forecastCook, summarizeCook } from "./cook-analytics.js";
import { coarseLocation, weatherForSample } from "./weather.js";
import { controlObservation, controlAction, ControlRefusal } from "./supervised-control.js";
import { cookSessionAction } from "./cook-session.js";

// ---------------------------------------------------------------------------
// 1. SERVICE CONSTANTS, RESPONSE HELPERS AND SENSOR PRIMITIVES
// ---------------------------------------------------------------------------
// These are the fixed unofficial service endpoints and PUBLIC Cognito client
// identifier taken from the pinned upstream project. CLIENT_ID is not a secret.
// No user credential, refresh token, grill ID or private deployment belongs here.
const API = "https://mobile-iot-api.iot.traegergrills.io";
const COGNITO = "https://cognito-idp.us-west-2.amazonaws.com/";
const CLIENT_ID = "4id473dsrcq4kevlgrikukqn2a";
// Shared UTF-8 encoder and decoder for MQTT string fields and encryption payloads.
const enc = new TextEncoder(),
    dec = new TextDecoder();
/**
 * Build a JSON HTTP response that browsers and intermediaries must not cache.
 *
 * @param {unknown} obj - JSON-serializable response payload.
 * @param {number} [status=200] - HTTP status code.
 * @returns {Response} UTF-8 JSON response with no-store cache policy.
 */
const json = (obj, status = 200) =>
    new Response(JSON.stringify(obj), {
        status,
        headers: { "content-type": "application/json;charset=utf-8", "cache-control": "no-store" },
    });
/**
 * Marker for intentionally sanitized error messages safe to expose to the authenticated client.
 *
 * @returns {PublicError} Error instance; never wrap an external raw response.
 */
class PublicError extends Error {}
/**
 * Construct a controlled, human-readable exception.
 *
 * @param {string} message - Literal or sanitized public error text.
 * @returns {PublicError} Error safe for a tool response.
 */
const safeError = (message) => new PublicError(message);
/**
 * Convert an exception to public text without leaking arbitrary upstream, database or credential details.
 *
 * @param {unknown} e - Thrown value.
 * @returns {string} Known safe message, otherwise a generic error.
 */
const publicMessage = (e) =>
    e instanceof PublicError ? e.message : "Integration failed; no credential details are exposed.";
/**
 * Read the authenticated Sites owner identifier from the trusted ingress header.
 *
 * @param {Request} r - Request received from the authenticated gateway.
 * @returns {string|null} Stable site-scoped owner ID, or null.
 * Do not trust this header on a server exposed directly without the Sites gateway.
 */
const uid = (r) => r.headers.get("oai-authenticated-user-id");
/**
 * Encode binary data as Base64 for storage.
 *
 * @param {Uint8Array} a - Binary bytes.
 * @returns {string} Base64 representation (encoding only, not encryption).
 */
const b64 = (a) => btoa(String.fromCharCode(...a));
/**
 * Decode a Base64 string to bytes.
 *
 * @param {string} s - Base64 data.
 * @returns {Uint8Array} Decoded bytes; invalid encoding throws.
 */
const unb64 = (s) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
/**
 * Read the Worker clock.
 *
 * @returns {string} UTC ISO-8601 timestamp; this is not the grill device clock.
 */
const nowISO = () => new Date().toISOString();
/**
 * Normalize finite numeric inputs, while preserving missing, blank and invalid data as null.
 *
 * @param {unknown} v - Raw upstream value.
 * @returns {number|null} Finite number or null.
 */
const number = (v) =>
    (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) &&
    Number.isFinite(Number(v))
        ? Number(v)
        : null;
/**
 * Reject missing or implausible numeric observations using inclusive limits.
 *
 * @param {number|null} v - Candidate measurement.
 * @param {number} a - Minimum allowed.
 * @param {number} b - Maximum allowed.
 * @returns {number|null} Unchanged value if valid, otherwise null.
 */
const inRange = (v, a, b) => (v !== null && v >= a && v <= b ? v : null);
/**
 * Interpret only the known positive boolean/numeric encodings used by the upstream integration.
 *
 * @param {unknown} v - Connection or capability flag.
 * @returns {boolean} True only for true, 1 or "1".
 */
const active = (v) => v === true || v === 1 || v === "1";
/**
 * Read a reported switch flag without inventing an off state when unsupported.
 * Input: upstream boolean or numeric flag. Output: true, false, or null.
 */
const reportedFlag = (v) => (active(v) ? true : v === false || v === 0 || v === "0" ? false : null);
// Upstream status-code dictionary; missing/unrecognized codes are reported as "Unknown".
// These are observations, not commands and not proof that a grill can be controlled.
const modes = {
    2: "Sleeping",
    3: "Idle",
    4: "Igniting",
    5: "Preheating",
    6: "Manual Cook",
    7: "Custom Cook",
    8: "Cool Down",
    9: "Shutdown",
    99: "Offline",
};
// ---------------------------------------------------------------------------
// 2. TRAEGER AUTHENTICATION, ENCRYPTED OWNER CONNECTION AND ACCOUNT DISCOVERY
// ---------------------------------------------------------------------------
/**
 * Perform a bounded JSON fetch against a caller-selected, fixed upstream service endpoint.
 * This helper intentionally does not return or log raw error bodies.
 *
 * @param {string} url - Upstream HTTPS URL.
 * @param {RequestInit} [options={}] - Method, headers and request body.
 * @param {Function} [fetcher=fetch] - Real fetch or injected test fixture.
 * @returns {Promise<unknown>} Parsed response JSON.
 * Rejects redirects, non-success HTTP, malformed JSON and requests exceeding nine seconds.
 */
async function requestJson(url, options = {}, fetcher = fetch) {
    // Enforce redirect and time bounds even when callers provide request options.
    let response;
    try {
        response = await fetcher(url, {
            ...options,
            redirect: "error",
            signal: AbortSignal.timeout(9000),
        });
    } catch {
        throw safeError("Traeger cloud connection failed or timed out.");
    }
    if (!response.ok)
        throw safeError(
            "Traeger cloud returned HTTP " +
                response.status +
                ". Check connection or try again later.",
        );
    try {
        return await response.json();
    } catch {
        throw safeError("Traeger returned unreadable data.");
    }
}
/**
 * Exchange the owner-provided sign-in parameters or a stored refresh token at the upstream Cognito endpoint.
 *
 * @param {string} authFlow - USER_PASSWORD_AUTH or REFRESH_TOKEN_AUTH.
 * @param {object} params - Authentication parameters, used only for this request.
 * @param {Function} [fetcher=fetch] - Injectable HTTP transport.
 * @returns {Promise<{idToken:string,refreshToken:string,expiresAt:number}>} Private token bundle and epoch-millisecond expiry.
 * Never expose this bundle through MCP. MFA/other challenge flows are not implemented.
 */
async function cognito(authFlow, params, fetcher = fetch) {
    // Cognito expects its InitiateAuth JSON protocol and the public app client ID.
    const result = await requestJson(
        COGNITO,
        {
            method: "POST",
            headers: {
                "content-type": "application/x-amz-json-1.1",
                "x-amz-target": "AWSCognitoIdentityProviderService.InitiateAuth",
                "x-amz-date": new Date()
                    .toISOString()
                    .replace(/[-:]/g, "")
                    .replace(/\.\d{3}Z$/, "Z"),
            },
            body: JSON.stringify({
                AuthParameters: params,
                AuthFlow: authFlow,
                ClientId: CLIENT_ID,
            }),
        },
        fetcher,
    );
    // A challenge is a distinct authentication step, not a successful login.
    if (result.ChallengeName)
        throw safeError(
            "Traeger requires an additional sign-in challenge. This prototype does not support it.",
        );
    // Validate token type and positive lifetime before any durable connection write.
    const a = result.AuthenticationResult;
    if (
        typeof a?.IdToken !== "string" ||
        !a.IdToken ||
        !Number.isFinite(Number(a.ExpiresIn)) ||
        Number(a.ExpiresIn) <= 0
    )
        throw safeError("Traeger authentication was not confirmed.");
    return {
        idToken: a.IdToken,
        refreshToken: a.RefreshToken ?? params.REFRESH_TOKEN,
        expiresAt: Date.now() + Number(a.ExpiresIn) * 1000,
    };
}
/**
 * Import the Base64 runtime encryption key as a non-extractable AES-GCM key.
 *
 * @param {object} env - Sites runtime bindings; AUTH_ENCRYPTION_KEY is a native secret.
 * @returns {Promise<CryptoKey>} Key restricted to encryption/decryption.
 */
async function key(env) {
    if (!env.AUTH_ENCRYPTION_KEY) throw safeError("Connection encryption is not configured.");
    return crypto.subtle.importKey(
        "raw",
        unb64(env.AUTH_ENCRYPTION_KEY),
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"],
    );
}
/**
 * Encrypt a token bundle with a fresh 96-bit random IV and owner-specific authenticated data.
 *
 * @param {object} auth - Private ID/refresh token and expiry bundle.
 * @param {string} owner - Verified site-scoped identity.
 * @param {object} env - Runtime encryption key binding.
 * @returns {Promise<string>} Base64 IV and authenticated ciphertext separated by a period.
 * The owner identity is authenticated but not encrypted; it prevents copying a connection between owners.
 */
async function seal(auth, owner, env) {
    // Random IV prevents repeated plaintext encryptions from sharing a nonce.
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(owner) },
        await key(env),
        enc.encode(JSON.stringify(auth)),
    );
    return b64(iv) + "." + b64(new Uint8Array(cipher));
}
/**
 * Decrypt and authenticate a previously sealed bundle for the same owner.
 *
 * @param {string} s - Stored IV.ciphertext value.
 * @param {string} owner - Verified site-scoped identity.
 * @param {object} env - Runtime encryption key binding.
 * @returns {Promise<object>} Private parsed token bundle.
 * A changed owner, wrong key or corrupt ciphertext fails closed with a sanitized reconnect message.
 */
async function unseal(s, owner, env) {
    const [iv, cipher] = s.split(".");
    try {
        const data = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: unb64(iv), additionalData: enc.encode(owner) },
            await key(env),
            unb64(cipher),
        );
        return JSON.parse(dec.decode(data));
    } catch {
        throw safeError(
            "Connection credentials could not be decrypted. Reconnect from the private page.",
        );
    }
}
/**
 * Persist encrypted connection data for one owner; update an existing row rather than adding duplicate rows.
 *
 * @param {object} auth - Private token bundle, including refresh token.
 * @param {string} owner - Verified site-scoped identity.
 * @param {object} env - D1 DB and runtime secret bindings.
 * @returns {Promise<void>} Completes after encrypted INSERT/UPDATE.
 * No password is saved and parameter bindings keep values out of SQL syntax.
 */
async function saveAuth(auth, owner, env) {
    if (!env.DB) throw safeError("Cook database is unavailable.");
    if (!auth.refreshToken)
        throw safeError(
            "Traeger did not issue a refresh token; durable connection was not established.",
        );
    // Encrypt first; only ciphertext and owner/receipt metadata enter D1.
    const ciphertext = await seal(auth, owner, env);
    await env.DB.prepare(
        "INSERT INTO connections(user_id,encrypted_auth,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET encrypted_auth=excluded.encrypted_auth,updated_at=excluded.updated_at",
    )
        .bind(owner, ciphertext, nowISO())
        .run();
}
/**
 * Load, decrypt and, if near expiry, refresh the authenticated owner connection.
 *
 * @param {string} owner - Verified site-scoped identity.
 * @param {object} env - D1 DB and runtime secret bindings.
 * @param {Function} [fetcher=fetch] - Injectable transport for refresh.
 * @returns {Promise<object>} Private current token bundle.
 * Refresh starts with less than 90 seconds remaining. A missing connection requires the private setup page.
 */
async function getAuth(owner, env, fetcher = fetch) {
    const row = await env.DB.prepare("SELECT encrypted_auth FROM connections WHERE user_id=?")
        .bind(owner)
        .first();
    if (!row)
        throw safeError(
            "Not connected. Connect your own Traeger account on the private WiFIRE page.",
        );
    // Tokens remain local to the Worker invocation, never part of a response.
    let a = await unseal(row.encrypted_auth, owner, env);
    if (a.expiresAt < Date.now() + 90000) {
        a = await cognito("REFRESH_TOKEN_AUTH", { REFRESH_TOKEN: a.refreshToken }, fetcher);
        await saveAuth(a, owner, env);
    }
    return a;
}
/**
 * Query the current upstream account and reduce it to its valid grill identifiers and display names.
 *
 * @param {object} auth - Private current token bundle.
 * @param {Function} [fetcher=fetch] - Injectable HTTP transport.
 * @returns {Promise<Array<{grill_id:string,name:string}>>} Account-owned grill inventory.
 * No other profile fields, raw upstream response or authentication data are returned.
 */
async function listGrills(auth, fetcher = fetch) {
    const r = await requestJson(
        API + "/users/self",
        { headers: { authorization: "Bearer " + auth.idToken } },
        fetcher,
    );
    if (!Array.isArray(r.things)) throw safeError("Traeger did not return a grill list.");
    // Restrict the topic identifier alphabet and output only ID/display name.
    return r.things
        .filter((x) => typeof x?.thingName === "string" && /^[\w.-]{1,128}$/.test(x.thingName))
        .map((x) => ({
            grill_id: x.thingName,
            name: String(x.friendlyName ?? "Traeger grill").slice(0, 100),
            ...(typeof x.grillModel?.name==="string" ? {model_name:x.grillModel.name.trim().slice(0,100)} : {}),
            ...(typeof x.grillModel?.modelNumber==="string" ? {model_number:x.grillModel.modelNumber.trim().slice(0,40)} : {}),
        }));
}
// ---------------------------------------------------------------------------
// 3. MQTT ENDPOINT VALIDATION AND BINARY WIRE FORMAT
// ---------------------------------------------------------------------------
// The upstream broker URL is short-lived and signed. Keep it in memory only;
// never echo its query parameters or use it as a free-form caller-provided URL.
/**
 * Validate a provider-returned broker URL before opening a TLS WebSocket.
 *
 * @param {string} raw - Signed URL supplied by the WiFIRE service.
 * @returns {URL} Parsed, allowlisted wss URL.
 * Only regional AWS IoT hostname, /mqtt path, standard port and no user info or fragment. Failure stops the connection.
 */
function validSignedURL(raw) {
    let u;
    try {
        u = new URL(raw);
    } catch {
        throw safeError("Invalid MQTT connection URL.");
    }
    // AWS IoT regional hostname only; do not forward a signed URL elsewhere.
    if (
        u.protocol !== "wss:" ||
        !/^[a-z0-9-]+\.iot\.us-west-2\.amazonaws\.com$/i.test(u.hostname) ||
        (u.port && u.port !== "443") ||
        u.username ||
        u.password ||
        u.hash ||
        u.pathname !== "/mqtt"
    )
        throw safeError("Unexpected WiFIRE MQTT endpoint; connection stopped.");
    return u;
}
/**
 * Allocate and concatenate byte arrays in their original order.
 *
 * @param {...Uint8Array} arrs - Protocol fragments.
 * @returns {Uint8Array} Contiguous packet bytes.
 */
function combine(...arrs) {
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
    let i = 0;
    for (const a of arrs) {
        out.set(a, i);
        i += a.length;
    }
    return out;
}
/**
 * Encode an MQTT UTF-8 string field with a two-byte big-endian length prefix.
 *
 * @param {string} s - Protocol name, client ID or topic.
 * @returns {Uint8Array} Length-prefixed UTF-8 data.
 * Length is measured in bytes and limited to 65,535.
 */
function field(s) {
    const a = enc.encode(s);
    if (a.length > 65535) throw safeError("MQTT field too long.");
    return combine(Uint8Array.of(a.length >> 8, a.length & 255), a);
}
/**
 * Encode MQTT remaining length using seven payload bits per byte and a continuation bit.
 *
 * @param {number} n - Nonnegative packet body length.
 * @returns {Uint8Array} MQTT variable-length integer encoding.
 */
function varlen(n) {
    let out = [];
    do {
        let b = n % 128;
        n = Math.floor(n / 128);
        out.push(b + (n ? 128 : 0));
    } while (n);
    return Uint8Array.from(out);
}
/**
 * Assemble an MQTT fixed header, encoded remaining length and payload.
 *
 * @param {number} type - Packet type nibble plus required flags.
 * @param {Uint8Array} body - Variable header and payload bytes.
 * @returns {Uint8Array} Complete MQTT packet.
 */
function packet(type, body) {
    return combine(Uint8Array.of(type), varlen(body.length), body);
}
/**
 * Construct an MQTT 3.1.1 clean-session CONNECT with a 30-second keepalive.
 *
 * @param {string} id - Ephemeral unique client identifier.
 * @returns {Uint8Array} CONNECT frame; no username/password in MQTT packet because URL is signed.
 */
function connectPacket(id) {
    return packet(0x10, combine(field("MQTT"), Uint8Array.of(4, 2, 0, 30), field(id)));
}
/**
 * Subscribe to one exact telemetry topic with packet identifier 1 and requested QoS 1.
 *
 * @param {string} topic - Account-owned grill telemetry topic.
 * @returns {Uint8Array} SUBSCRIBE frame.
 */
function subscribePacket(topic) {
    return packet(0x82, combine(Uint8Array.of(0, 1), field(topic), Uint8Array.of(1)));
}
/**
 * Parse zero or more complete MQTT frames from an accumulated WebSocket buffer.
 *
 * @param {Uint8Array} buffer - Newly received plus previously incomplete bytes.
 * @returns {object} frames (type/body) and rest (unconsumed partial bytes).
 * Reject malformed variable lengths and declared payloads over 1 MiB instead of allocating unbounded frames.
 */
function splitFrames(buffer) {
    let i = 0,
        frames = [];
    // Read each fixed header, then decode its remaining-length varint.
    while (i < buffer.length) {
        let start = i,
            type = buffer[i++],
            mul = 1,
            len = 0,
            n = 0,
            b;
        do {
            if (i >= buffer.length) return { frames, rest: buffer.slice(start) };
            b = buffer[i++];
            len += (b & 127) * mul;
            mul *= 128;
            if (++n > 4) throw safeError("Malformed MQTT frame.");
        } while (b & 128);
        if (len > 1024 * 1024) throw safeError("MQTT frame exceeds limit.");
        // A fragmented message is normal; keep it for the next WebSocket event.
        if (i + len > buffer.length) return { frames, rest: buffer.slice(start) };
        frames.push({ type, body: buffer.slice(i, i + len) });
        i += len;
    }
    return { frames, rest: new Uint8Array() };
}
/**
 * Decode MQTT PUBLISH metadata and isolate payload without interpreting its JSON.
 *
 * @param {object} frame - Parsed fixed-header type byte and body bytes.
 * @returns {object} topic, qos, optional packetId bytes, payload bytes and retained flag.
 * Throws on invalid length/topic/identifier; QoS 1 acknowledgement is handled by the receiver.
 */
function decodePublish(frame) {
    const a = frame.body;
    if (a.length < 2) throw safeError("Short MQTT publish.");
    const n = a[0] * 256 + a[1];
    let pos = 2 + n;
    if (pos > a.length) throw safeError("Invalid MQTT topic.");
    // PUBLISH topic length is explicit; QoS>0 adds a two-byte packet identifier.
    const topic = dec.decode(a.slice(2, pos));
    const qos = (frame.type >> 1) & 3;
    let packetId = null;
    if (qos > 0) {
        if (pos + 2 > a.length) throw safeError("Invalid MQTT packet id.");
        packetId = a.slice(pos, pos + 2);
        pos += 2;
    }
    return { topic, qos, packetId, payload: a.slice(pos), retained: Boolean(frame.type & 1) };
}
// ---------------------------------------------------------------------------
// 4. PASSIVE TELEMETRY SESSION
// ---------------------------------------------------------------------------
/**
 * Open a short-lived, subscribe-only MQTT-over-WebSocket session and return the first non-retained state message for one grill.
 *
 * @param {object} auth - Private current ID token.
 * @param {string} grill - Exact account-owned grill ID, validated by capture().
 * @param {Function} [fetcher=fetch] - HTTP/WebSocket transport; tests use a mock.
 * @param {string|null} afterDeviceAt - Optional prior device timestamp; wait for a strictly newer non-retained frame for control preflight.
 * @returns {Promise<object>} Parsed upstream state object with status field.
 * Times out if passive telemetry is absent. Non-retained arrival is not proof of device measurement time. No physical grill command is issued.
 */
async function nextState(auth, grill, fetcher = fetch, afterDeviceAt = null) {
    const priorDeviceMs = afterDeviceAt === null ? null : Date.parse(afterDeviceAt);
    if (priorDeviceMs !== null && !Number.isFinite(priorDeviceMs))
        throw safeError("Previous device time unavailable. No adjustment can be verified.");
    // Request a signed connection URL; this POST establishes transport, not a grill setting.
    const credentials = await requestJson(
        API + "/mqtt-connections",
        {
            method: "POST",
            headers: {
                authorization: "Bearer " + auth.idToken,
                "content-type": "application/json",
            },
            body: "{}",
        },
        fetcher,
    );
    const url = validSignedURL(credentials.signedUrl);
    // Workers uses an HTTPS upgrade request for outgoing WebSocket traffic.
    url.protocol = "https:";
    let response;
    try {
        response = await fetcher(url.toString(), {
            headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "mqtt" },
            redirect: "error",
            signal: AbortSignal.timeout(8000),
        });
    } catch {
        throw safeError("WiFIRE WebSocket connection failed.");
    }
    const ws = response.webSocket;
    if (!ws) throw safeError("WiFIRE MQTT WebSocket is unavailable in this host or service.");
    const topic = "prod/thing/update/" + grill;
    let buffer = new Uint8Array(),
        done = false,
        timer;
    return new Promise((resolve, reject) => {
        // Complete exactly once, cancel the deadline and close the transport.
        function finish(err, result) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
                ws.close(1000, "finished");
            } catch {}
            err ? reject(err) : resolve(result);
        }
        // Serialize async message processing so partial buffers cannot race.
        let chain = Promise.resolve();
        ws.addEventListener("message", (ev) => {
            chain = chain
                .then(async () => {
                    if (done) return;
                    const data =
                        typeof ev.data === "string"
                            ? enc.encode(ev.data)
                            : ev.data instanceof ArrayBuffer
                              ? new Uint8Array(ev.data)
                              : new Uint8Array(await ev.data.arrayBuffer());
                    // Merge fragments, parse complete frames, and keep any incomplete suffix.
                    buffer = combine(buffer, data);
                    const parsed = splitFrames(buffer);
                    buffer = parsed.rest;
                    for (const f of parsed.frames) {
                        const t = f.type >> 4;
                        // CONNACK: subscribe only after a successful connection acknowledgement.
                        if (t === 2) {
                            if (f.body.length !== 2 || f.body[1] !== 0)
                                throw safeError("WiFIRE MQTT authentication rejected.");
                            ws.send(subscribePacket(topic));
                            // SUBACK: reject authorization failure; otherwise wait for telemetry.
                        } else if (t === 9) {
                            if (f.body.length < 3 || f.body[2] === 128)
                                throw safeError("WiFIRE subscription rejected.");
                            // PUBLISH: acknowledge QoS 1 reception, not a device action.
                        } else if (t === 3) {
                            const p = decodePublish(f);
                            if (p.qos === 1) ws.send(packet(0x40, p.packetId));
                            // Ignore retained frames: arrival time alone does not make retained data live.
                            if (p.topic !== topic || p.retained) continue;
                            // Parse payload only for the intended live topic; skip malformed JSON.
                            let state;
                            try {
                                state = JSON.parse(dec.decode(p.payload));
                            } catch {
                                continue;
                            }
                            if (state?.status && typeof state.status === "object") {
                                // A new MQTT delivery can carry the same sampled device time.
                                // Wait passively for a newer sample; never request a device write.
                                if (priorDeviceMs !== null) {
                                    const sampleTime = Number(state.status.time) * 1000;
                                    if (!Number.isFinite(sampleTime) || sampleTime <= priorDeviceMs) continue;
                                }
                                return finish(null, state);
                            }
                        }
                    }
                })
                .catch(() => finish(safeError("WiFIRE MQTT data could not be decoded.")));
        });
        ws.addEventListener("close", () =>
            finish(safeError("WiFIRE MQTT closed before a live reading arrived.")),
        );
        ws.addEventListener("error", () => finish(safeError("WiFIRE MQTT connection error.")));
        // Allow one bounded passive observation window for a newer device frame.
        // Normal telemetry stays fast; controller preflight can wait for its slower clock.
        timer = setTimeout(
            () =>
                finish(
                    safeError(
                        priorDeviceMs === null
                            ? "No fresh WiFIRE message arrived. Grill may be offline or passive telemetry unavailable; use the Traeger app."
                            : "No newer device timestamp arrived within the preflight window. No command sent; check the native controller.",
                    ),
                ),
            priorDeviceMs === null ? 16000 : 70000,
        );
        try {
            // Start WebSocket reception and MQTT clean-session handshake.
            ws.accept();
            ws.send(connectPacket("cook-monitor-" + crypto.randomUUID().slice(0, 12)));
        } catch {
            finish(safeError("WiFIRE MQTT handshake failed."));
        }
    });
}
/**
 * Wait across short, independent passive subscriptions for a newer device clock.
 * Some upstream sockets close immediately after a state delivery. A new MQTT
 * receipt can still represent the same controller sample; reopening read-only
 * subscriptions is safe, but an authenticated device write is not retried.
 *
 * @param {Function} readState - One ordinary passive MQTT read, no writes.
 * @param {string} afterDeviceAt - Device sample timestamp used to prepare the plan.
 * @param {Function} now - Clock for bounded waiting (injectable in tests).
 * @param {Function} pause - Read-only backoff (injectable in tests).
 * @returns {Promise<object>} A state newer than the baseline, before the deadline.
 */
async function awaitNewDeviceState(readState, afterDeviceAt, now=Date.now, pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))) {
    const prior=Date.parse(afterDeviceAt),deadline=now()+65000;
    if(!Number.isFinite(prior))throw safeError("Previous device time unavailable. No adjustment can be verified.");
    // No retries of authentication, invalid messages or unauthorized subscriptions.
    // Only passive socket closure/error or absent telemetry may be retried here.
    const transientMessages=new Set([
        "WiFIRE MQTT closed before a live reading arrived.",
        "WiFIRE MQTT connection error.",
        "WiFIRE WebSocket connection failed.",
        "No fresh WiFIRE message arrived. Grill may be offline or passive telemetry unavailable; use the Traeger app.",
    ]);
    for(let attempt=0;attempt<10&&now()<deadline;attempt++){
        try{
            const state=await readState();
            const rawTime=state?.status?.time,device=Number(rawTime)*1000;
            if(now()<deadline&&rawTime!==null&&rawTime!==undefined&&Number.isFinite(device)&&device>prior)return state;
        }catch(e){
            if(!(e instanceof PublicError)||!transientMessages.has(e.message))throw e;
        }
        const remaining=deadline-now();
        if(remaining<=0)break;
        await pause(Math.min(6000,remaining));
    }
    throw safeError("No newer device timestamp arrived across bounded passive reads. No command sent; check native controller.");
}
// ---------------------------------------------------------------------------
// 5. SENSOR NORMALIZATION AND SAMPLE STORAGE
// ---------------------------------------------------------------------------
/**
 * Translate raw WiFIRE fields into a stable, minimal user-facing measurement schema.
 *
 * @param {object} state - Parsed upstream state containing status/features.
 * @param {object} grill - Account inventory entry (grill_id/name).
 * @param {string} [ts=nowISO()] - UTC receipt timestamp, injectable for fixtures.
 * @returns {object} Snapshot with connection state, mode, Fahrenheit readings, optional hopper level and probe array.
 * Unknown/disconnected/out-of-range values are null, never guessed. Numeric bounds are sanity filters, not safety limits.
 */
function normalizeState(state, grill, ts = nowISO(), confirmedModel = null) {
    const s = state.status ?? {},
        units = number(s.units) === 0 ? "C" : number(s.units) === 1 ? "F" : null;
    // Explicit units drive conversion. A missing units flag remains unknown.
    const toF = (v) => {
        const n = number(v);
        return n === null || units === null
            ? null
            : Math.round((units === "C" ? n * 1.8 + 32 : n) * 10) / 10;
    };
    const connected = active(s.connected),
        code = number(s.system_status);
    // Normalize wired/BT accessories, require both grill and probe connection flags.
    const probes = (Array.isArray(s.acc) ? s.acc : [])
        .filter((a) => a?.type === "probe" || a?.btprobe)
        .flatMap((a) => {
            const channel = a.channel ?? a.uuid;
            const p = a.probe ?? a.btprobe;
            if (typeof channel !== "string" || !p) return [];
            const online = connected && active(a.con);
            return [
                {
                    channel: channel.slice(0, 100),
                    connected: online,
                    temperature_f: online ? inRange(toF(p.get_temp), -40, 650) : null,
                    target_f: online ? inRange(toF(p.set_temp), 32, 300) : null,
                },
            ];
        });
    // Upstream switch.py field mappings are reported as observations only:
    // status wins; settings is the fallback. Missing/unknown remains null.
    const settings = state.settings ?? {};
    const timerEnd = number(s.cook_timer_end),
        timerNow = number(s.time);
    const reported_settings = {
        super_smoke: connected ? reportedFlag(s.smoke ?? settings.smoke) : null,
        keep_warm: connected ? reportedFlag(s.keepwarm ?? settings.keepwarm) : null,
        timer_seconds_remaining:
            connected && timerEnd !== null && timerEnd > 0 && timerNow !== null && timerNow > 0
                ? inRange(Math.max(0, Math.floor(timerEnd - timerNow)), 0, 86400)
                : null,
    };
    // Return a stable, minimal schema. Sensor capability is needed for pellet level.
    return {
        grill_id: grill.grill_id,
        name: grill.name,
        received_at: ts,
        connected,
        mode: modes[code] ?? "Unknown",
        reported_units: units,
        grill_f: connected ? inRange(toF(s.grill), -40, 750) : null,
        setpoint_f: connected ? inRange(toF(s.set), 32, 750) : null,
        pellets_pct:
            connected && active(state.features?.pellet_sensor_connected)
                ? inRange(number(s.pellet_level), 0, 100)
                : null,
        probes,
        reported_settings,
        control_observation: connected ? controlObservation(state,ts,grill.model_name??null,confirmedModel) : null,
    };
}
/**
 * Authorize a grill choice against the current account, attempt a passive reading, normalize it and save a connected sample.
 *
 * @param {string} owner - Verified site-scoped identity.
 * @param {object} env - D1 DB and runtime encryption key bindings.
 * @param {string|undefined} grillId - Exact listed grill ID; omit only if exactly one exists.
 * @param {Function} [fetcher=fetch] - Injectable upstream transport.
 * @param {string|null} confirmedModel - Exact owner-confirmed model, if inventory omitted it.
 * @param {string|null} afterDeviceAt - Optional earlier clock value for control preflight.
 * @returns {Promise<object>} Normalized snapshot and private authentication; disconnected observations are not persisted.
 * Writes only to the owner-scoped telemetry log, never to the device.
 */
async function freshGrillState(owner, env, grillId, fetcher = fetch, confirmedModel = null, afterDeviceAt = null) {
    // Re-fetch the owner’s inventory, rather than trusting an arbitrary argument.
    const auth = await getAuth(owner, env, fetcher),
        grills = await listGrills(auth, fetcher);
    let grill = grillId
        ? grills.find((g) => g.grill_id === grillId)
        : grills.length === 1
          ? grills[0]
          : null;
    if (!grill) throw safeError("Choose a grill ID from list_grills (or connect a grill first).");
    const readState=()=>nextState(auth,grill.grill_id,fetcher);
    const state=afterDeviceAt===null?await readState():await awaitNewDeviceState(readState,afterDeviceAt);
    const snapshot = normalizeState(state, grill, nowISO(), confirmedModel);
    return {snapshot,auth};
}
/** Read and persist a new connected observation. No physical command. */
async function persistSnapshot(owner,env,s,fetcher=fetch) {
    // Log only connected observations; parameter-bind the owner and grill.
    if (s.connected) {
        // Optional coarse weather metadata is independent of grill readings.
        // On provider or config failure, preserve the real telemetry anyway.
        try {
            const location = await env.DB.prepare(
                "SELECT latitude,longitude FROM weather_config WHERE user_id=? AND grill_id=?",
            ).bind(owner,s.grill_id).first();
            s.weather = await weatherForSample(location, s.received_at, fetcher);
        } catch {
            s.weather = null;
        }
        await env.DB.prepare(
            "INSERT INTO samples(user_id,grill_id,observed_at,payload) VALUES(?,?,?,?)",
        )
            .bind(owner, s.grill_id, s.received_at, JSON.stringify(s))
            .run();
    }
    return s;
}
async function capture(owner,env,grillId,fetcher=fetch) {
    const {snapshot}=await freshGrillState(owner,env,grillId,fetcher);
    return persistSnapshot(owner,env,snapshot,fetcher);
}
// ---------------------------------------------------------------------------
// 6. MCP TOOL CATALOG AND INVOCATION
// ---------------------------------------------------------------------------
/** Owner-scoped local proposal workflow. Approval is browser-only and
 * device actions cannot be issued unless separately enabled at runtime. */
async function supervisedOperation(action,args,owner,env,browserApproval=false) {
    try {
        return await controlAction(action,args,owner,env,{
            readFresh: async (id,model,afterDeviceAt=null)=>{
                const state=await freshGrillState(owner,env,id,fetch,model,afterDeviceAt);
                await persistSnapshot(owner,env,state.snapshot);
                return state;
            },
            readHistory:async id=>(await executeTool("get_cook_history",{grill_id:id,hours:1},owner,env)).samples,
        },browserApproval);
    } catch(e) {
        if(e instanceof ControlRefusal)throw safeError(e.message);
        if(e instanceof PublicError)throw e;
        throw safeError("Supervised adjustment service unavailable. Check native controller and proposal status before trying again; never retry an unresolved adjustment.");
    }
}

// Source-of-truth schemas returned by tools/list. See MCP.md and the machine-
// readable contract for response examples, null semantics and side effects.
// get_live_snapshot is not read-only with respect to the local sample database,
// but it is read-only with respect to the physical grill.
/** Dashboard response schema for the render tool. History may include older samples lacking additional settings. */
/** Internal session routes and MCP tool share an authenticated owner-scoped
 * server service. Browser-only activation is never passed by MCP. */
async function sessionOperation(action,args,owner,env,browser=false){
    try{
        return await cookSessionAction(action,args,owner,env,{
            readFresh:async(id,model,afterDeviceAt=null)=>{
                const state=await freshGrillState(owner,env,id,fetch,model,afterDeviceAt);
                await persistSnapshot(owner,env,state.snapshot);
                return state;
            },
            readHistory:async id=>(await executeTool("get_cook_history",{grill_id:id,hours:12},owner,env)).samples,
        },browser);
    }catch(e){
        if(e instanceof ControlRefusal)throw safeError(e.message);
        if(e instanceof PublicError)throw e;
        throw safeError("Cook session service unavailable. Check the native controller and use Check current cook plan before trying again; never retry an unresolved adjustment.");
    }
}
const dashboardOutputSchema = {
    type: "object",
    properties: {
        configured: { type: "boolean" },
        grills: {
            type: "array",
            items: {
                type: "object",
                properties: { grill_id: { type: "string" }, name: { type: "string" }, model_name:{type:"string"},model_number:{type:"string"} },
                required: ["grill_id", "name"],
                additionalProperties: false,
            },
        },
        selected_grill_id: { type: ["string", "null"] },
        samples: { type: "array", maxItems: 120, items: { type: "object" } },
        note: { type: "string" },
        grill_control: { enum: ["disabled","supervised_trial"] },
        dashboard_url: { type: ["string","null"] },
        session_control: { enum: ["enabled","disabled"] },
    },
    required: ["configured", "grills", "selected_grill_id", "samples", "note", "grill_control", "dashboard_url", "session_control"],
    additionalProperties: false,
};
const tools = [
    {
        name: "list_grills",
        description: "List the authenticated owner's Traeger grills. No control commands.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
    },
    {
        name: "get_live_snapshot",
        description:
            "Attempt fresh live WiFIRE telemetry via passive MQTT; record a successful sample in the cook log. Never changes grill settings. Timeout means no confirmed live reading.",
        inputSchema: {
            type: "object",
            properties: {
                grill_id: {
                    type: "string",
                    description: "ID from list_grills; omit when only one grill",
                },
            },
            additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
        name: "get_cook_history",
        description:
            "Retrieve recorded telemetry for a grill within the given lookback window. Only sampled readings, not continuous monitoring.",
        inputSchema: {
            type: "object",
            properties: {
                grill_id: { type: "string" },
                hours: { type: "integer", minimum: 1, maximum: 168, default: 12 },
                end_at: { type: "string", format: "date-time", description: "Optional historical window end (UTC ISO-8601); defaults to now." },
            },
            required: ["grill_id"],
            additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
    },
    {
        name: "get_cook_analysis",
        description: "Analyze recorded cook windows and conditional temperature-difference based finish forecasts. Returns inferred windows and selected probe forecasts without collecting live data or changing settings.",
        inputSchema: {
            type: "object",
            properties: {
                grill_id: {type:"string"},
                hours: {type:"integer",minimum:1,maximum:168,default:24},
                end_at: {type:"string",format:"date-time"},
                cook_index: {type:"integer",minimum:0,description:"Chronological zero-based inferred window index; defaults to latest."},
                target_f: {type:"number",minimum:32,maximum:300,description:"Optional display-only probe target in Fahrenheit."},
            },
            required:["grill_id"],additionalProperties:false,
        },
        annotations:{readOnlyHint:true},
    },
    {
        name: "configure_weather_capture",
        description: "Check, enable or disable optional owner-private coarse-location weather logging for a grill. Enable only on owner request; coordinates are rounded to 0.1 degrees and sent to Open-Meteo on future samples. No grill setting changes.",
        inputSchema:{
            type:"object", properties:{
                grill_id:{type:"string"},
                action:{type:"string",enum:["status","enable","disable"]},
                latitude:{type:"number",minimum:-90,maximum:90},
                longitude:{type:"number",minimum:-180,maximum:180},
            },required:["grill_id","action"],additionalProperties:false,
        },
        annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true},
    },
    {
        name: "get_grill_adjustment",
        description: "Read local supervised adjustment status, trial enablement and the approval link when pending. No grill action; never treat a proposed or acknowledged request as a verified setting.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"}},required:["grill_id"],additionalProperties:false},
        annotations:{readOnlyHint:true},
    },
    {
        name: "prepare_grill_adjustment",
        description: "Prepare ONE exact supervised temperature, Super Smoke/Keep Warm adjustment, or normal shutdown cycle. Re-reads actual state and creates a five-minute proposal; cannot perform a physical write. Owner must approve the exact proposal onsite. Return approval_url: show it as a clickable link immediately, before waiting for approval. Do not call apply until status is approved. No automatic control or ignition.",
        inputSchema:{type:"object",properties:{
            grill_id:{type:"string"},kind:{type:"string",enum:["temperature","super_smoke","keep_warm","shutdown"]},
            value:{type:["number","boolean"],description:"Temperature in 5°F increments (165–500), explicit boolean for switch, or true for native shutdown."},
            probe_channel:{type:"string",description:"User-confirmed connected probe channel, required for Keep Warm ON; optional for exact chamber temperature, Super Smoke, and Keep Warm OFF."},
            confirmed_model:{type:"string",description:"Optional exact model independently confirmed by owner; only reviewed manufacturer profile supported and inventory conflicts fail closed."},
            resume_f:{type:"integer",minimum:165,maximum:500,description:"Optional expected native resume temperature for Keep Warm OFF; inferred from recent corroborated grill state if omitted."},
        },required:["grill_id","kind","value"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false},
    },
    {
        name: "apply_grill_adjustment",
        description: "Submit ONE exact owner-approved, unexpired supervised proposal, ONLY when the owner expressly requests execution and is onsite. May change actual grill heat/settings. Returns independent read-back status; uncertain means check native controller, never retry automatically. Normal shutdown requires exact approval; never ignite or autonomously control a cook.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"},plan_id:{type:"string"}},required:["grill_id","plan_id"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true},
    },
    {
        name: "revoke_grill_adjustment",
        description: "Cancel an unconsumed owner-scoped proposal; does not change grill settings or undo a submitted change.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"},plan_id:{type:"string"}},required:["grill_id","plan_id"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true},
    },
    {
        name:"reconcile_grill_adjustment",
        description:"Read fresh telemetry to reconcile a previously acknowledged but delayed adjustment. Does not send a device command or retry; unknown delivery remains uncertain.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"},plan_id:{type:"string"}},required:["grill_id","plan_id"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true},
    },
    {
        name:"prepare_cook_session",
        description:"Prepare a finite owner-reviewed cook authorization (no action). Probe mode uses user-confirmed meat probe; timed mode uses owner-approved recipe setpoint, optional timed stages and estimated deadline, no claim of doneness. Owner must activate once: show the returned approval_url as a clickable link immediately. Check get_cook_session for active status before directing or stepping. Use only while owner onsite.",
        inputSchema:{type:"object",properties:{
            grill_id:{type:"string"},mode:{type:"string",enum:["probe","timed"]},
            probe_channel:{type:"string"},target_f:{type:"number",description:"Owner-selected food temperature in °F; guidance is advisory."},
            finish_at:{type:"string",format:"date-time",description:"Target cook completion time before any planned rest."},
            expires_at:{type:"string",format:"date-time",description:"No new writes after this time (max six hours)."},
            min_f:{type:"integer",minimum:165,maximum:500},max_f:{type:"integer",minimum:165,maximum:500},
            timed_setpoint_f:{type:"integer",minimum:165,maximum:500},
            timed_stages:{type:"array",maxItems:8,description:"Optional timed recipe transitions; increasing future timestamps before finish, each within approved setpoint range.",items:{type:"object",properties:{start_at:{type:"string",format:"date-time"},setpoint_f:{type:"integer",minimum:165,maximum:500}},required:["start_at","setpoint_f"],additionalProperties:false}},
            allow_smoke:{type:"boolean"},allow_warm:{type:"boolean"},prefer_smoke:{type:"boolean"},
            confirmed_model:{type:"string"},
        },required:["grill_id","mode","finish_at","expires_at","min_f","max_f","allow_smoke","allow_warm","prefer_smoke"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false},
    },
    {
        name:"get_cook_session",
        description:"Read status of the owner's current finite cook authorization and approval link when draft. No grill action.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"}},required:["grill_id"],additionalProperties:false},
        annotations:{readOnlyHint:true},
    },
    {
        name:"step_cook_session",
        description:"Perform one conservative scheduled control checkpoint only under an active onsite owner-approved finite session and enabled runtime. Reads fresh state, checks manual override, computes bounded action, logs and independently verifies or pauses. May change a physical setting; never run outside an explicitly authorized session or while owner away. No ignition, shutdown, or retry.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"},session_id:{type:"string"}},required:["grill_id","session_id"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true},
    },
    {
        name:"set_cook_direction",
        description:"Record an explicit owner direction within active cook session. Temperature and smoke preference persist until replaced or resume_plan:true; no immediate hardware write. Next authorized checkpoint may apply within envelope. Keep Warm on requires owner's independently verified food doneness; off requires known resume setpoint.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"},session_id:{type:"string"},kind:{type:"string",enum:["temperature","super_smoke","keep_warm","resume_plan"]},value:{type:["number","boolean"]},food_verified:{type:"boolean"},resume_f:{type:"integer",minimum:165,maximum:500}},required:["grill_id","session_id","kind","value"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false},
    },
    {
        name:"stop_cook_session",
        description:"Revoke the owner's active finite cook session and prevent future automatic writes. Does not alter physical grill; use native controls for physical shutdown.",
        inputSchema:{type:"object",properties:{grill_id:{type:"string"},session_id:{type:"string"}},required:["grill_id","session_id"],additionalProperties:false},
        annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true},
    },
    {
        name: "open_cook_dashboard",
        title: "Open WiFIRE cook dashboard",
        description:
            "Render an in-chat WiFIRE dashboard with stored cook samples and read-only refresh controls. Use when the owner asks to open, pin, or view the grill dashboard in this conversation. A compatible host can keep it visible in picture-in-picture; otherwise it stays inline. Return dashboard_url for private authorization if the host cannot show controls. Use the separate prepare/apply or cook-session tools for control. This render tool never executes a physical change.",
        inputSchema: {
            type: "object",
            properties: {
                grill_id: {
                    type: "string",
                    description:
                        "Optional ID from list_grills; omit for single grill or owner selection.",
                },
            },
            additionalProperties: false,
        },
        outputSchema: dashboardOutputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false },
        _meta: { ui: { resourceUri: WIDGET_URI }, "openai/outputTemplate": WIDGET_URI },
    },
    {
        name: "connection_status",
        description:
            "Check whether private encrypted Traeger sign-in has been configured, without returning credentials.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
    },
];
/**
 * Dispatch a supported tool only for a verified owner. Unsupported names fail closed.
 *
 * @param {string} name - Tool name from discovery.
 * @param {object} args - Tool arguments.
 * @param {string|null} owner - Authenticated site-scoped user ID.
 * @param {object} env - Runtime bindings.
 * @returns {Promise<object>} Tool-specific JSON data (see MCP.md).
 * Connection status means a row exists; it does not assert valid tokens or a live grill. History is local samples only.
 */
async function executeTool(name, args, owner, env) {
    if (!owner) throw safeError("Authentication required.");
    switch (name) {
        case "connection_status":
            return {
                configured: !!(await env.DB.prepare("SELECT 1 FROM connections WHERE user_id=?")
                    .bind(owner)
                    .first()),
                grill_control: env.WIFIRE_SUPERVISED_CONTROL === "enabled" ? "supervised_trial" : "disabled",
                session_control: env.WIFIRE_SESSION_CONTROL === "enabled" ? "enabled" : "disabled",
                live_verified: false,
            };
        case "open_cook_dashboard": {
            // Read state/inventory/history, not live device settings. The UI is a view.
            const status = await executeTool("connection_status", {}, owner, env);
            const empty = {
                configured: status.configured,
                grills: [],
                selected_grill_id: null,
                samples: [],
                note: "Recorded samples only; select a grill to view history.",
                grill_control: status.grill_control,
                session_control: status.session_control,
            };
            if (!status.configured)
                return {
                    ...empty,
                    note: "Connect your account on the private WiFIRE setup page first.",
                };
            const grills = await listGrills(await getAuth(owner, env));
            const selected = args.grill_id
                ? grills.find((g) => g.grill_id === args.grill_id)
                : grills.length === 1
                  ? grills[0]
                  : null;
            if (args.grill_id && !selected)
                throw safeError("Choose a grill ID from your account inventory.");
            if (!selected) return { ...empty, grills };
            const history = await executeTool(
                "get_cook_history",
                { grill_id: selected.grill_id, hours: 24 },
                owner,
                env,
            );
            return {
                ...empty,
                grills,
                selected_grill_id: selected.grill_id,
                samples: history.samples.slice(-120),
                note: history.note,
            };
        }
        case "list_grills":
            return { grills: await listGrills(await getAuth(owner, env)) };
        case "get_live_snapshot":
            return capture(owner, env, args.grill_id);
        case "get_grill_adjustment":
            return supervisedOperation("status",args,owner,env);
        case "prepare_grill_adjustment":
            return supervisedOperation("prepare",args,owner,env);
        case "apply_grill_adjustment":
            return supervisedOperation("apply",args,owner,env);
        case "revoke_grill_adjustment":
            return supervisedOperation("revoke",args,owner,env);
        case "reconcile_grill_adjustment":
            return supervisedOperation("reconcile",args,owner,env);
        case "prepare_cook_session":
            return sessionOperation("prepare",args,owner,env);
        case "get_cook_session":
            return sessionOperation("status",args,owner,env);
        case "step_cook_session":
            return sessionOperation("step",args,owner,env);
        case "set_cook_direction":
            return sessionOperation("direction",args,owner,env);
        case "stop_cook_session":
            return sessionOperation("stop",args,owner,env);
        case "get_cook_analysis": {
            if (args.target_f !== undefined && (typeof args.target_f !== "number" || !Number.isFinite(args.target_f) || args.target_f < 32 || args.target_f > 300))
                throw safeError("Forecast target must be 32–300°F.");
            const history=await executeTool("get_cook_history",{grill_id:args.grill_id,hours:args.hours??24,end_at:args.end_at},owner,env);
            const groups=cookWindows(history.samples);
            const index=args.cook_index??groups.length-1;
            if(args.cook_index!==undefined&&(!Number.isInteger(index)||index<0||index>=groups.length))
                throw safeError("Select an available inferred cook index.");
            const activeWindow=args.end_at===undefined && index===groups.length-1 &&
                ["Manual Cook","Custom Cook"].includes(history.samples.at(-1)?.mode);
            return {windows:groups.map(summarizeCook),selected_index:groups.length?index:null,
                forecasts:forecastCook(groups[index]??[],Date.now(),args.target_f,activeWindow),
                note:history.note+" Inferred windows and conditional ETA; not safe doneness or continuous monitoring."};
        }
        case "configure_weather_capture": {
            // Validate inventory, independent of client-supplied identity.
            // Only owner/grill-scoped local preferences can be changed.
            const {grills}=await executeTool("list_grills",{},owner,env);
            if(!grills.some(g=>g.grill_id===args.grill_id))
                throw safeError("Choose a grill from your account inventory.");
            if(args.action==="status"){
                const row=await env.DB.prepare("SELECT latitude,longitude FROM weather_config WHERE user_id=? AND grill_id=?")
                    .bind(owner,args.grill_id).first();
                return row?{enabled:true,latitude:row.latitude,longitude:row.longitude}:{enabled:false};
            }
            if(args.action==="enable"){
                const location=coarseLocation(args.latitude,args.longitude);
                if(!location)throw safeError("Valid approximate coordinates required.");
                await env.DB.prepare("INSERT INTO weather_config(user_id,grill_id,latitude,longitude) VALUES(?,?,?,?) ON CONFLICT(user_id,grill_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude")
                    .bind(owner,args.grill_id,location.latitude,location.longitude).run();
                return {enabled:true,...location};
            }
            if(args.action==="disable"){
                await env.DB.prepare("DELETE FROM weather_config WHERE user_id=? AND grill_id=?").bind(owner,args.grill_id).run();
                return {enabled:false};
            }
            throw safeError("Unsupported weather preference.");
        }
        case "get_cook_history": {
            if (typeof args.grill_id !== "string" || !args.grill_id)
                throw safeError("Grill ID required.");
            // Clamp integer lookback to 1–168 hours; omitted/noninteger becomes 12.
            const hours = Number.isInteger(args.hours)
                ? Math.min(168, Math.max(1, args.hours))
                : 12;
            // An optional end timestamp allows retrieving older cook windows without
            // widening a single query. Never silently parse an invalid date.
            const end = args.end_at === undefined ? Date.now() : typeof args.end_at === "string" ? Date.parse(args.end_at) : NaN;
            if (!Number.isFinite(end) || end > Date.now() + 60000)
                throw safeError("Provide a valid historical window end timestamp.");
            const after = new Date(end - hours * 3600000).toISOString();
            const before = new Date(end).toISOString();
            // Read at most the latest 600 owner/grill samples, then reverse into time order.
            const rows = await env.DB.prepare(
                "SELECT payload FROM samples WHERE user_id=? AND grill_id=? AND observed_at>=? AND observed_at<=? ORDER BY observed_at DESC LIMIT 600",
            )
                .bind(owner, args.grill_id, after, before)
                .all();
            return {
                samples: rows.results.reverse().map((r) => JSON.parse(r.payload)),
                note: "Sampled readings only; gaps and no data are not evidence of grill status." + (rows.results.length === 600 ? " Limit 600 reached; narrow the window for earlier readings." : ""),
            };
        }
        default:
            throw safeError("Unsupported tool.");
    }
}
/**
 * Handle the stateless JSON-RPC MCP endpoint: discovery, initialization, enumeration and calls.
 *
 * @param {Request} request - POST request from Sites gateway.
 * @param {object} env - Runtime bindings.
 * @returns {Promise<Response>} JSON-RPC result/error or notification acknowledgement.
 * Tool errors are MCP content with isError=true; protocol errors use JSON-RPC error codes.
 */
/**
 * Resolve the private browser entry point for this deployment. Configuration is
 * deployment-local, never a user/agent argument or a forwarded header. Only an
 * HTTPS origin with no credentials, path, query or fragment is accepted.
 */
export function dashboardOrigin(configured, requestUrl) {
    try {
        const u = new URL(configured || requestUrl);
        if (u.protocol !== "https:" || u.username || u.password ||
            (configured && (u.pathname !== "/" || u.search || u.hash)) ||
            (!configured && !u.hostname.endsWith(".chatgpt.site"))) return null;
        return u.origin + "/";
    } catch { return null; }
}

/**
 * Attach owner-private navigation, not authority. Pending exact proposals and
 * draft sessions link to their respective panel. The browser reloads the
 * owner's current server state; navigation never approves or sends commands.
 */
export function withDashboardHandoff(name, result, origin, now = Date.now()) {
    if (name === "open_cook_dashboard") return { ...result, dashboard_url: origin };
    const adjustment = ["prepare_grill_adjustment","get_grill_adjustment"].includes(name);
    const session = ["prepare_cook_session","get_cook_session"].includes(name);
    if (!adjustment && !session) return result;
    const pending = result.enabled === true && (adjustment
        ? result.plan?.status === "pending" && Date.parse(result.plan.expires_at) > now
        : result.session?.status === "draft" && result.session.spec?.expires_ms > now);
    return { ...result, dashboard_url: origin, approval_required: !!pending,
        approval_url: pending && origin ? origin + (adjustment ? "#control-panel" : "#cook-session-panel") : null,
        next_action: pending ? (origin ? "Open approval_url now, review the exact displayed request, then authorize onsite. Check status before control." : "Private dashboard URL is not configured. Open the owner-private dashboard manually and check status.") :
            "No pending enabled approval. Check the returned status; do not submit an expired or unresolved request." };
}

async function mcp(request, env) {
    // Separate malformed JSON from structurally invalid JSON-RPC envelopes.
    let p;
    try {
        p = await request.json();
    } catch {
        return json(
            { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
            400,
        );
    }
    if (
        !p ||
        typeof p !== "object" ||
        Array.isArray(p) ||
        p.jsonrpc !== "2.0" ||
        typeof p.method !== "string"
    )
        return json(
            { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } },
            400,
        );
    const id = p.id ?? null,
        respond = (result) => json({ jsonrpc: "2.0", id, result });
    switch (p.method) {
        case "server/discover":
            return respond({
                supportedVersions: ["2026-07-28"],
                capabilities: { tools: {}, resources: {} },
            });
        case "initialize":
            return respond({
                protocolVersion: "2026-07-28",
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: "WiFIRE Cook Monitor", version: "0.1.0" },
            });
        case "notifications/initialized":
            return new Response(null, { status: 202 });
        case "tools/list":
            return respond({ tools });
        // MCP App resource is static markup; no personal/account data appears in it.
        case "resources/list":
            return respond({
                resources: [
                    {
                        uri: WIDGET_URI,
                        name: "WiFIRE cook dashboard",
                        description: "Private monitoring dashboard for MCP host; supervised proposal status only.",
                        mimeType: "text/html;profile=mcp-app",
                        _meta: WIDGET_META,
                    },
                ],
            });
        case "resources/read":
            if (p.params?.uri !== WIDGET_URI)
                return json({
                    jsonrpc: "2.0",
                    id,
                    error: { code: -32002, message: "Resource not found" },
                });
            return respond({
                contents: [
                    {
                        uri: WIDGET_URI,
                        mimeType: "text/html;profile=mcp-app",
                        text: WIDGET_HTML,
                        _meta: WIDGET_META,
                    },
                ],
            });
        // Resolve owner from trusted gateway, not the tool argument. Return sanitized errors.
        case "tools/call":
            try {
                const raw = await executeTool(
                    p.params?.name,
                    p.params?.arguments ?? {},
                    uid(request),
                    env,
                );
                const result = withDashboardHandoff(p.params?.name, raw, dashboardOrigin(env.WIFIRE_DASHBOARD_ORIGIN, request.url));
                return respond({
                    content: [{ type: "text", text: JSON.stringify(result) }],
                    ...(p.params?.name === "open_cook_dashboard"
                        ? { structuredContent: result }
                        : {}),
                    isError: false,
                });
            } catch (e) {
                return respond({
                    content: [{ type: "text", text: publicMessage(e) }],
                    isError: true,
                });
            }
        default:
            return json({
                jsonrpc: "2.0",
                id,
                error: { code: -32601, message: "Method not found" },
            });
    }
}
// ---------------------------------------------------------------------------
// 7. OWNER-PRIVATE CONNECTION UI
// ---------------------------------------------------------------------------
// The HTML is intentionally self-contained so the Worker builds without a UI
// dependency. It cannot establish a connection without gateway authentication
// and successful upstream sign-in. It never exposes tokens in page content.
const page = `<!doctype html>
<html lang="en">
    <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>WiFIRE Cook Monitor</title>
        <!-- Local responsive styling; no external fonts/scripts or third-party tracking. -->
        <style>
            /* Page typography, neutral background and centered content. */
            body {
                font: 16px system-ui;
                background: #f6f4ef;
                color: #252522;
                margin: 0;
            }
            main {
                max-width: 860px;
                margin: 4vh auto;
                padding: 24px;
            }
            h1 {
                font-size: 2.7rem;
                line-height: 1.05;
            }
            /* Connection card and form controls. */
            section {
                background: white;
                padding: 24px;
                border: 1px solid #ddd4c6;
                border-radius: 15px;
            }
            input,
            select,
            button {
                font: inherit;
                padding: 12px;
                margin: 8px 0;
                box-sizing: border-box;
            }
            input {
                width: 100%;
                border: 1px solid #999;
                border-radius: 7px;
            }
            input[type="checkbox"] { width: auto; margin-right: 8px; }
            button {
                background: #a84320;
                color: white;
                border: 0;
                border-radius: 7px;
                cursor: pointer;
            }
            small {
                line-height: 1.6;
            }
            /* Read-only dashboard cards, status text and accessible scrolling history. */
            [hidden] { display: none !important; }
            button:disabled { opacity: 0.5; cursor: wait; }
            select { max-width: 100%; border: 1px solid #999; border-radius: 7px; }
            #dashboard { margin-top: 16px; }
            .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; }
            .metric { padding: 16px; border: 1px solid #ddd4c6; border-radius: 10px; background: #faf8f3; }
            .metric strong { font-size: 1.65rem; display: block; margin-top: 4px; }
            .enabled-indicator { color:#23703a; } .disabled-indicator { color:#777; }
            .muted { color: #655f56; font-size: 0.94rem; }
            #connection-state { font-weight: 600; }
            .history-wrap { overflow-x: auto; }
            table { width: 100%; border-collapse: collapse; min-width: 580px; }
            th, td { text-align: left; padding: 10px; border-bottom: 1px solid #e1dbd1; vertical-align: top; }
            th { color: #4c493f; font-size: 0.9rem; }
            .secondary { background: #eee9df; color: #302c25; }
            @media (max-width: 520px) {
                main { padding: 14px; margin: 1vh auto; }
                h1 { font-size: 2rem; }
                section { padding: 16px; }
            }
            /* Render sanitized errors as wrapped plain text, not HTML. */
            #out {
                white-space: pre-wrap;
                overflow-wrap: anywhere;
            }
            label {
                display: block;
                font-weight: 600;
            }
        ${HELP_CSS}
</style>
    </head>
    <body>
        <main>
            <p>PRIVATE CONNECTION · BETA</p>
            <h1>WiFIRE Cook Monitor</h1>
            <p>
                Link your own Traeger account to let ChatGPT read fresh grill and probe temperatures
                and record samples. Control requires a separate enabled runtime and explicit bounded owner authorization.
            </p>
            <!-- Owner-only connection workflow; the form is never submitted to a third-party page. -->
            <section id="setup">
                <h2>Connect Traeger</h2>
                <p>
                    This is an independent, unofficial integration, not a Traeger sign-in website.
                    Credentials are forwarded to Traeger's AWS Cognito sign-in endpoint; your
                    password is not stored. An encrypted refresh token is retained for subsequent
                    readings. MFA challenges are not supported in this prototype.
                </p>
                <form id="connect">
                    <!-- Inputs: Traeger email and password, entered by the owner in the private page. -->
                    <label>
                        Traeger account email
                        <input name="username" type="email" autocomplete="username" required />
                    </label>${fieldHelp("email")}
                    <label>
                        Traeger password
                        <input name="password" type="password" autocomplete="current-password" required />
                    </label>${fieldHelp("password")}
                    <button>Connect my account</button>
                </form>
                <!-- Status and disconnect use same-origin POST; neither changes the physical grill. -->
                <button id="status" class="secondary">Check saved connection</button>
            </section>
            <p id="out" role="status" aria-live="polite"></p>

            <!-- Display only authenticated owner inventory and local/live sampled telemetry. -->
            <section id="dashboard" hidden>
                <p id="connection-state">Account connection configured</p>
                <h2>Cook dashboard</h2>
                <label for="grill-select">Your connected grill</label>${fieldHelp("grill")}
                <select id="grill-select"></select>
                <button id="refresh">Read live temperatures</button>
                <button id="reload-history" class="secondary">Refresh cook log</button>
                <button id="reconnect" class="secondary">Reconnect</button>
                <button id="disconnect" class="secondary">Disconnect</button>
                <p id="sample-label" class="muted" role="status">No measurement yet.</p>

                <div class="metrics" aria-label="Most recent measurement">
                    <div class="metric"><span>Grill temperature</span><strong id="grill-temp">—</strong></div>
                    <div class="metric"><span>Reported setpoint</span><strong id="setpoint-temp">—</strong></div>
                    <div class="metric"><span>Pellets</span><strong id="pellet-level">—</strong></div>
                    <div class="metric"><span>Reported mode</span><strong id="grill-mode">—</strong></div>
                </div>
                <h3>Probes</h3>
                <div class="metrics" id="probe-cards" aria-live="polite"></div>
                <h3>Grill settings</h3>
                <div class="metrics">
                    <div class="metric"><span>Super Smoke</span><strong id="smoke-indicator">Unknown</strong></div>
                    <div class="metric"><span>Keep Warm</span><strong id="warm-indicator">Unknown</strong></div>
                </div>
                <details open id="cook-session-panel">
                    <summary>Authorize an entire cook</summary>
                    <p class="muted">Choose your cook settings. Authorizing once allows bounded adjustments while you remain onsite.</p>
                    <label for="session-model">Confirmed model</label>${fieldHelp("model")}<select id="session-model"><option value="">Account model</option><option value="Ironwood XL">Ironwood XL</option></select>
                    <label for="session-mode">Cook mode</label>${fieldHelp("mode")}<select id="session-mode"><option value="probe">Probe guided</option><option value="timed">Timed recipe (no probe)</option></select>
                    <label for="session-probe">Confirmed probe channel (probe guided only)</label>${fieldHelp("probe")}<input id="session-probe" placeholder="p0" />
                    <label for="session-target">Probe target °F (probe guided only)</label>${fieldHelp("target")}<input id="session-target" type="number" step="any" value="145" />
                    <label for="session-timed">Recipe setpoint °F (timed only)</label>${fieldHelp("timed")}<input id="session-timed" type="number" min="165" max="500" step="5" value="225" />
                    <details><summary>Optional timed recipe stages</summary><label for="session-stages">Stage starts (JSON, normally prepared in chat)</label>${fieldHelp("stages")}<textarea id="session-stages" placeholder='[]'></textarea><p class="muted">Each stage has start_at (ISO date/time) and setpoint_f. Leave blank for one setpoint.</p></details>
                    <label for="session-finish">Desired cook completion (before rest, local)</label>${fieldHelp("finish")}<input id="session-finish" type="datetime-local" />
                    <label for="session-expiry">Authorization ends (local)</label>${fieldHelp("expiry")}<input id="session-expiry" type="datetime-local" />
                    <label for="session-min">Allowed minimum °F</label>${fieldHelp("min")}<input id="session-min" type="number" min="165" max="500" step="5" value="165" />
                    <label for="session-max">Allowed maximum °F</label>${fieldHelp("max")}<input id="session-max" type="number" min="165" max="500" step="5" value="300" />
                    <label><input type="checkbox" id="session-smoke" /> Allow Super Smoke (requires separately verified hardware capability)</label>${fieldHelp("smoke")}
                    <label><input type="checkbox" id="session-prefer-smoke" /> Prefer Super Smoke when in its supported range</label>${fieldHelp("preferSmoke")}
                    <label><input type="checkbox" id="session-warm" /> Allow Keep Warm after explicit independently checked holding direction</label>${fieldHelp("warm")}
                    <button id="session-prepare" class="secondary">Prepare cook plan</button>
                    <button id="session-check" class="secondary">Check current cook plan</button>
                    <p id="session-preview" class="muted" role="status">No cook session loaded.</p>
                    <p id="session-error" class="action-error" role="alert"></p>
                    <p id="session-readiness" class="muted" role="status">Prepare or check a cook plan to see authorization requirements.</p>
                    <p class="muted">Tap Authorize to approve the displayed plan while onsite with native alerts active.${fieldHelp("consent")}</p>
                    <button id="session-arm" disabled>Authorize cook</button>
                    <button id="session-step" disabled>Run checkpoint</button>
                    <button id="session-stop" class="secondary" disabled>Stop future adjustments</button>
                </details>
                <details id="control-panel">
                    <summary>Supervised grill adjustments</summary>
                    <p class="muted">Experimental single-use controls. No remote ignition or automatic control. Owner must be onsite, confirm native support and exact proposal, and independently verify the result. Trial disabled by default.</p>
                    <label for="control-model">Confirmed native grill model (optional if returned by account)</label>${fieldHelp("model")}
                    <select id="control-model"><option value="">Use verified account model</option><option value="Ironwood XL">Ironwood XL</option></select>
                    <label for="control-probe">Confirmed probe channel (Keep Warm ON only)</label>${fieldHelp("probe")}
                    <input id="control-probe" placeholder="Enter the selected probe channel" />
                    <label for="control-kind">Adjustment</label>${fieldHelp("kind")}
                    <select id="control-kind"><option value="temperature">Temperature</option><option value="super_smoke">Super Smoke</option><option value="keep_warm">Keep Warm</option><option value="shutdown">Start normal shutdown cycle</option></select>
                    <label for="control-temp">Setpoint °F (Keep Warm OFF resumes previous setting)</label>${fieldHelp("temp")}
                    <input id="control-temp" type="number" min="165" max="500" step="5" value="225" />
                    <label for="control-switch">Requested switch state</label>${fieldHelp("toggle")}
                    <select id="control-switch"><option value="true">On</option><option value="false">Off</option></select>
                    <button id="control-prepare" class="secondary">Prepare exact adjustment</button>
                    <button id="control-check" class="secondary">Check proposal / trial status</button>
                    <p id="control-preview" class="muted" role="status">No proposal loaded. Preview sends no command.</p>
                    <p id="control-error" class="action-error" role="alert"></p>
                    <p id="control-readiness" class="muted" role="status">Prepare or check an exact proposal to see authorization requirements.</p>
                    <p class="muted">For temperature, Super Smoke, Keep Warm OFF, or normal shutdown, tapping Authorize confirms that you are onsite, have checked native model, feature, current settings and alerts, and approve the exact displayed proposal.</p>
                    <label><input id="control-confirm" type="checkbox" /> For Keep Warm ON or uncertain outcome acknowledgement: I am onsite, checked native model, required probe, settings and alerts; food is cooked or removed and any resume temperature is safe.</label>${fieldHelp("confirm")}
                    <button id="control-approve" disabled>Authorize this exact proposal</button>
                    <button id="control-apply" disabled>Apply authorized adjustment</button>
                    <button id="control-direct" disabled>Authorize and apply now</button>
                    <button id="control-revoke" class="secondary" disabled>Revoke proposal</button>
                    <button id="control-ack" class="secondary" disabled>Acknowledge uncertain outcome after native check</button>
                </details>
                <h3>Temperature history &amp; finish forecast</h3>
                <p class="muted">Select the window and an inferred cook. Blank end means now; earlier dates allow historical comparison.</p>
                <label for="history-end">History ending at (local time)</label>${fieldHelp("historyEnd")}
                <input id="history-end" type="datetime-local" />
                <label for="history-hours">Hours of history (1–168)</label>${fieldHelp("historyHours")}
                <input id="history-hours" type="number" min="1" max="168" value="24" />
                <label for="cook-window">Cook window (inferred from active readings)</label>${fieldHelp("cookWindow")}
                <select id="cook-window"></select>
                <label for="forecast-target">Forecast target °F (optional override; does not set grill)</label>${fieldHelp("forecast")}
                <input id="forecast-target" type="number" min="32" max="300" placeholder="Use reported probe targets" />
                <div id="cook-analytics"></div>
                <details><summary>Compare recorded cook windows</summary><div id="cook-comparison" class="history"></div></details>
                <details>
                    <summary>Outside weather capture</summary>
                    <p class="muted">Optional: enter your approximate grill location, rounded to 0.1° before storage and sent only to Open-Meteo for current outdoor temperature and humidity. Weather is modeled, not a sensor measurement. Existing records cannot be retroactively measured.</p>
                    <label for="weather-lat">Latitude (decimal degrees)</label>${fieldHelp("latitude")}<input id="weather-lat" type="number" step="0.1" min="-90" max="90" />
                    <label for="weather-lon">Longitude (decimal degrees)</label>${fieldHelp("longitude")}<input id="weather-lon" type="number" step="0.1" min="-180" max="180" />
                    <button id="weather-save" class="secondary">Enable weather capture</button>
                    <button id="weather-off" class="secondary">Disable weather capture</button>
                    <button id="weather-check" class="secondary">Check weather configuration</button>
                    <p id="weather-status" class="muted" role="status">Weather is optional.</p>
                </details>
                <h3>Recent recorded samples</h3>
                <p class="muted">Newest first · local display time · last 20 of up to 600 samples from the selected time window.</p>
                <div class="history-wrap">
                    <table>
                        <thead><tr><th>Receipt time</th><th>Grill</th><th>Setpoint</th><th>Probes</th><th>Pellets</th></tr></thead>
                        <tbody id="history-rows"></tbody>
                    </table>
                </div>
                <p id="history-label" class="muted"></p>
                <p class="muted">Monitoring view. Records are sampled, not continuous measurements. All temperatures are °F; receipt time is not a verified device timestamp.</p>
            </section>
            <p>
                <small
                    >Keep Traeger’s own alerts active and supervise the grill. This app does not
                    certify temperatures or continuously monitor by itself. On disconnect, stored
                    sign-in tokens are removed; previously recorded temperature samples remain
                    private.</small
                >
            </p>
        </main>
        <script>
            // The browser shares read-only monitoring and one-shot gated trial proposals.
            const byId = (id) => document.getElementById(id);
            const out = byId("out"), form = byId("connect"), setup = byId("setup"),
                dashboard = byId("dashboard"), select = byId("grill-select");
            let busy = false, sessionEdited = false, controlEdited = false, sessionStatusUnknown = false, controlStatusUnknown = false;
            let controlPlan = null, trialEnabled = false, cookSession = null, sessionEnabled = false, defaultedMode = false;
            let cookGroups = [], mostRecentActive = false;
            // Changing any input after preview invalidates local approval.
            // The server remains authoritative; refresh status does not apply a command.
            const sessionInputs=["model","mode","probe","target","timed","stages","finish","expiry","min","max","smoke","prefer-smoke","warm"];
            const controlInputs=["model","probe","kind","temp","switch"];
            for(const field of sessionInputs){
                const input=byId("session-"+field);
                input.oninput=input.onchange=()=>{sessionEdited=true;sessionReadiness();};
            }
            byId("control-temp").disabled=byId("control-kind").value!=="temperature"; byId("control-switch").disabled=byId("control-kind").value==="temperature"||byId("control-kind").value==="shutdown"; byId("control-probe").disabled=byId("control-kind").value!=="keep_warm"||byId("control-switch").value!=="true";
            for(const field of controlInputs)byId("control-"+field).onchange=()=>{
                controlEdited=true; byId("control-confirm").checked=false;
                byId("control-temp").disabled=byId("control-kind").value!=="temperature"; byId("control-switch").disabled=byId("control-kind").value==="temperature"||byId("control-kind").value==="shutdown"; byId("control-probe").disabled=byId("control-kind").value!=="keep_warm"||byId("control-switch").value!=="true";
                controlReadiness();
            };
            byId("control-confirm").onchange=()=>controlReadiness();
            // Shared analytics implementation, bundled into both private views.
            ${ANALYTICS_SCRIPT}

            /** Re-render the selected cook and optional display-only target. */
            function drawAnalytics() {
                const i = Number(byId("cook-window").value);
                const raw = byId("forecast-target").value;
                const n = raw === "" ? null : Number(raw);
                renderCookAnalytics(byId("cook-analytics"), cookGroups[i] ?? [],
                    Number.isFinite(n) && n >= 32 && n <= 300 ? n : null,
                    !byId("history-end").value && i===cookGroups.length-1 && mostRecentActive);
            }

            /** Rebuild selectable inferred cook windows. Keep the current
             *  selection when refreshing the same group; reset on new grill. */
            function updateAnalytics(samples) {
                const old = cookGroups[Number(byId("cook-window").value)]?.[0]?.received_at;
                cookGroups = cookWindows(samples);
                mostRecentActive = ["Manual Cook","Custom Cook"].includes(samples.at(-1)?.mode);
                renderCookComparison(byId("cook-comparison"),cookGroups);
                const picker = byId("cook-window");
                picker.replaceChildren();
                for (let i=0; i<cookGroups.length; i++) {
                    const group=cookGroups[i];
                    const option=element("option",formattedTime(group[0].received_at)+" – "+formattedTime(group.at(-1).received_at));
                    option.value=String(i); picker.append(option);
                }
                const prior=cookGroups.findIndex(g=>g[0]?.received_at===old);
                picker.value=String(prior>=0?prior:Math.max(0,cookGroups.length-1));
                drawAnalytics();
            }

            /**
             * Call only same-origin private routes. Inputs: route and JSON arguments.
             * Output: sanitized JSON or a caught readable error, never raw provider data.
             */
            async function api(path, body = {}) {
                let response;
                try {
                    response = await fetch(path, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(body),
                    });
                } catch {
                    throw new Error("Network request failed. Check internet access and the native app; check current plan status before trying again.");
                }
                let result;
                try { result = await response.json(); }
                catch {
                    throw new Error("Dashboard did not receive a JSON response (HTTP " + response.status + "). Check sign-in and reload; verify native state before retrying a control.");
                }
                if (!response.ok || typeof result?.error === "string")
                    throw new Error(typeof result?.error === "string" ? result.error : "Request failed (HTTP " + response.status + "). Check sign-in and current plan status.");
                if (!result || typeof result !== "object") throw new Error("Unexpected response. Check plan status before retrying.");
                return result;
            }

            /** Format a finite measurement; missing/invalid stays visibly unavailable. */
            const degrees = (value) => Number.isFinite(value) ? value + "°F" : "—";
            const percent = (value) => Number.isFinite(value) ? value + "%" : "—";
            const formattedTime = (value) => Number.isFinite(Date.parse(value))
                ? new Date(value).toLocaleString() : "Unknown receipt time";

            /**
             * Lock actions during one request chain. Inputs: async action, busy message.
             * Output: status text updates; protects against overlapping refresh/disconnect requests.
             */
            async function run(action, message, panel = null) {
                // Local alert is within the workflow, even when the page's
                // global status is far above the visible mobile viewport.
                const alert = panel ? byId(panel + "-error") : null;
                if (busy) {
                    if(alert)alert.textContent="Another request is running. Wait for its result, then check the current plan.";
                    return;
                }
                if(alert)alert.textContent="";
                busy = true;
                if(panel==="session")for(const field of sessionInputs)byId("session-"+field).disabled=true;
                out.textContent = message;
                for (const control of [select, byId("refresh"), byId("reload-history"), byId("reconnect"), byId("disconnect"), byId("status"), byId("weather-save"), byId("weather-off"), byId("weather-check"), byId("history-end"), byId("history-hours")]) control.disabled = true;
                try {
                    await action();
                } catch (error) {
                    out.textContent = error.message || "Connection request failed.";
                    if(alert)alert.textContent = out.textContent;
                    if(panel==="session"){
                        sessionStatusUnknown=true; sessionReadiness();
                    }
                    if(panel==="control"){
                        controlStatusUnknown=true; byId("control-confirm").checked=false; controlReadiness();
                    }
                } finally {
                    busy = false;
                    if(panel==="session")for(const field of sessionInputs)byId("session-"+field).disabled=false;
                    for (const control of [select, byId("refresh"), byId("reload-history"), byId("reconnect"), byId("disconnect"), byId("status"), byId("weather-save"), byId("weather-off"), byId("weather-check"), byId("history-end"), byId("history-hours")]) control.disabled = false;
                }
            }

            /** Build a text-only element. Never insert a provider name or response as HTML. */
            function element(tag, text, className) {
                const el = document.createElement(tag);
                if (className) el.className = className;
                if (text !== undefined) el.textContent = text;
                return el;
            }

            /**
             * Render a snapshot as chamber/probe cards, with its actual receipt time.
             * Input: normalized snapshot or null; output: DOM text and probe cards.
             * A recorded sample is explicitly labeled historical, not live.
             */
            function renderSnapshot(sample, kind) {
                byId("sample-label").textContent = sample ?
                    kind + " · " + formattedTime(sample.received_at) + " · " + (sample.connected ? "Grill reported connected" : "Grill reported disconnected")
                    : "No recorded measurement for this grill yet.";
                byId("grill-temp").textContent = degrees(sample?.grill_f);
                byId("setpoint-temp").textContent = degrees(sample?.setpoint_f);
                byId("pellet-level").textContent = percent(sample?.pellets_pct);
                byId("grill-mode").textContent = sample?.mode ?? "—";
                const flag = v => v===true ? "On" : v===false ? "Off" : "Unknown";
                for (const [id,value] of [["smoke-indicator",sample?.reported_settings?.super_smoke],["warm-indicator",sample?.reported_settings?.keep_warm]]) {
                    byId(id).textContent=flag(value);
                    byId(id).className=value===true?"enabled-indicator":value===false?"disabled-indicator":"";
                }
                if(sample&&!defaultedMode){
                    const valid=(sample.probes??[]).find(p=>p.connected&&Number.isFinite(p.temperature_f)&&p.temperature_f>=32&&p.temperature_f<=250);
                    byId("session-mode").value=valid?"probe":"timed";
                    if(valid)byId("session-probe").value=valid.channel;
                    defaultedMode=true;
                }
                const cards = byId("probe-cards");
                cards.replaceChildren();
                for (const probe of sample?.probes ?? []) {
                    const card = element("div", undefined, "metric");
                    card.append(element("span", "Probe " + probe.channel),
                        element("strong", degrees(probe.temperature_f)),
                        element("small", "Target " + degrees(probe.target_f) + " · " + (probe.connected ? "Reported connected" : "Disconnected")));
                    cards.append(card);
                }
                if (!cards.childNodes.length) cards.append(element("p", "No reported probe reading.", "muted"));
            }

            /** Render newest 20 stored observations without interpolation or fake data. */
            function renderHistory(samples) {
                updateAnalytics(samples);
                const rows = byId("history-rows");
                rows.replaceChildren();
                for (const sample of samples.slice(-20).reverse()) {
                    const row = element("tr");
                    const probes = (sample.probes ?? []).map((p) => p.channel + ": " + degrees(p.temperature_f)).join(" · ") || "—";
                    for (const cell of [formattedTime(sample.received_at), degrees(sample.grill_f), degrees(sample.setpoint_f), probes, percent(sample.pellets_pct)]) row.append(element("td", cell));
                    rows.append(row);
                }
                byId("history-label").textContent = samples.length ?
                    "Found " + samples.length + " recorded sample(s). Times reflect Worker receipt."
                    : "No recorded samples in the selected period.";
            }

            /**
             * Read recorded samples for the selected grill; does not fetch new telemetry.
             * Input: showLatest true to use most recent stored sample in cards.
             * Output: history table and optionally historical status.
             */
            async function loadHistory(showLatest = true) {
                if (!select.value) {
                    renderHistory([]);
                    renderSnapshot(null, "");
                    return;
                }
                const hours = Number(byId("history-hours").value) || 24;
                const end = byId("history-end").value;
                const result = await api("/history", { grill_id: select.value, hours, ...(end ? {end_at:new Date(end).toISOString()} : {}) });
                const samples = result.samples ?? [];
                renderHistory(samples);
                if (result.note && samples.length === 600) byId("history-label").textContent += " " + result.note;
                if (showLatest) renderSnapshot(samples.at(-1) ?? null, "Most recent stored sample");
            }

            /**
             * Request an actual live observation for this selected grill.
             * On failure retain prior cards but explicitly label them historical/unverified.
             */
            async function refreshLive() {
                if (!select.value) throw new Error("Choose a grill first.");
                let sample;
                try {
                    sample = await api("/snapshot", { grill_id: select.value });
                } catch (error) {
                    byId("sample-label").textContent = "Live read failed. Any displayed temperatures are from an earlier sample, not current.";
                    mostRecentActive = false; drawAnalytics();
                    throw error;
                }
                renderSnapshot(sample, "Newly received telemetry");
                out.textContent = sample.connected ? "New telemetry received and recorded." : "Grill reported disconnected; no connected sample recorded.";
                try {
                    await loadHistory(false);
                } catch {
                    byId("history-label").textContent = "History refresh failed. Live result above is unchanged.";
                }
            }

            /**
             * Show inventory/dashboard after authorization. Select automatically only one grill.
             * Never store the owner credentials or current grill ID in browser storage.
             */
            async function showDashboard(grills) {
                setup.hidden = true;
                dashboard.hidden = false;
                select.replaceChildren();
                if (grills.length !== 1) {
                    const placeholder = element("option", grills.length ? "Select your grill" : "No grill listed");
                    placeholder.value = "";
                    select.append(placeholder);
                }
                for (const grill of grills) {
                    const option = element("option", grill.name);
                    option.value = grill.grill_id;
                    select.append(option);
                }
                select.value = grills.length === 1 ? grills[0].grill_id : "";
                byId("connection-state").textContent = "Account connection configured · monitoring; supervised trials disabled unless explicitly enabled";
                // Authorization cannot depend on a successful history query.
                // Refresh local authorization status automatically, without issuing a live or control request.
                if(select.value){
                    try{await sessionRequest("status");}catch(error){byId("session-error").textContent=error.message;}
                    try{await controlRequest("status");}catch(error){byId("control-error").textContent=error.message;}
                }
                try{await loadHistory();}catch(error){byId("history-label").textContent="History unavailable: "+error.message;}
                // Direct chat links open the requested controls, even if history failed.
                const panel=globalThis.location?.hash?.slice(1);
                if(["control-panel","cook-session-panel"].includes(panel)){
                    const target=byId(panel);target.open=true;target.scrollIntoView?.({block:"start"});
                }
            }

            /** Restore saved connection on page load; no live data call without interaction. */
            async function restore() {
                return run(async () => {
                    const status = await api("/status");
                    if (!status.configured) {
                        setup.hidden = false;
                        dashboard.hidden = true;
                        out.textContent = "Connect your own Traeger account to begin.";
                        return;
                    }
                    const result = await api("/grills");
                    await showDashboard(result.grills ?? []);
                    out.textContent = "Account connected. Read live temperatures to capture a new sample.";
                }, "Checking saved connection…");
            }

            // An explicit successful connect opens the dashboard and requests one fresh reading
            // if the account has exactly one grill. Multiple grills require a manual selection.
            form.addEventListener("submit", async (event) => {
                event.preventDefault();
                if (busy) return;
                const fields = new FormData(form);
                const body = { username: fields.get("username"), password: fields.get("password") };
                form.password.value = "";
                try {
                    await run(async () => {
                        const result = await api("/connect", body);
                        body.password = "";
                        await showDashboard(result.grills ?? []);
                        out.textContent = "Account connected.";
                        if (select.value) await refreshLive();
                    }, "Connecting to your Traeger account…");
                } finally {
                    body.password = "";
                }
            });
            // Weather preferences are stored only after owner action; reading
            // status does not call a weather provider or send precise GPS.
            async function weatherPreference(action) {
                if (!select.value) throw new Error("Choose a grill first.");
                const body={grill_id:select.value,action};
                if(action==="enable"){
                    const a=byId("weather-lat").value,b=byId("weather-lon").value;
                    if(a===""||b==="")throw new Error("Enter both approximate coordinates.");
                    body.latitude=Number(a);body.longitude=Number(b);
                }
                const result=await api("/weather-config",body);
                byId("weather-status").textContent=result.enabled?"Weather capture enabled for future samples.":"Weather capture disabled.";
                if(result.enabled){
                    byId("weather-lat").value=String(result.latitude);
                    byId("weather-lon").value=String(result.longitude);
                }
            }
            /**
             * Render the exact immutable plan and all authorization blockers.
             * Input: server status. Output: plain-text preview and enabled
             * buttons; no button state grants server authority.
             */
            function showSession(r){
                sessionEnabled=r.enabled===true; sessionStatusUnknown=false;
                const prior=cookSession?.id;
                cookSession=r.session;
                if(prior!==cookSession?.id){
                    sessionEdited=false;
                    if(cookSession?.spec){loadSessionFields(cookSession.spec);defaultedMode=true;}
                }
                const s=cookSession?.spec;
                byId("session-preview").textContent=(sessionEnabled?"Cook control enabled. ":"Cook control disabled. ")+
                    (s?cookSession.status+" · "+s.mode+" · "+(s.mode==="probe"?"Probe "+s.probe_channel+" target "+s.target_f+"°F":"Recipe "+s.timed_setpoint_f+"°F")+" · "+s.min_f+"–"+s.max_f+"°F · model "+(s.confirmed_model??"account model")+" · finish "+formattedTime(new Date(s.finish_ms).toISOString())+" · expiry "+formattedTime(new Date(s.expires_ms).toISOString())+" · Super Smoke "+(s.allow_smoke?(s.prefer_smoke?"allowed/preferred":"allowed"):"not allowed")+" · Keep Warm "+(s.allow_warm?"allowed":"not allowed")+(s.timed_stages?.length?" · Stages: "+s.timed_stages.map(x=>formattedTime(new Date(x.start_ms).toISOString())+" → "+x.setpoint_f+"°F").join("; "):"")+(cookSession.direction?" · Owner direction "+cookSession.direction.kind+" → "+cookSession.direction.value:"")+(cookSession.next_checkpoint_at?" · Next eligible checkpoint "+formattedTime(cookSession.next_checkpoint_at):"")+" · "+(cookSession.result?.message??"No adjustment made."):"No prepared cook.");
                sessionReadiness();
            }
            /**
             * Populate the actual saved plan in the form instead of displaying
             * unrelated default values alongside its preview. Input: immutable
             * server spec. Output: editable fields in browser-local time.
             */
            function loadSessionFields(s){
                const local=ms=>{
                    const d=new Date(ms);
                    return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
                };
                const values={model:s.confirmed_model??"",mode:s.mode,probe:s.probe_channel??"",
                    target:s.target_f??"",timed:s.timed_setpoint_f??"",stages:s.timed_stages?.length?JSON.stringify(s.timed_stages.map(x=>({start_at:new Date(x.start_ms).toISOString(),setpoint_f:x.setpoint_f}))):"",finish:local(s.finish_ms),
                    expiry:local(s.expires_ms),min:s.min_f,max:s.max_f};
                for(const [key,value] of Object.entries(values))byId("session-"+key).value=String(value);
                for(const [key,value] of [["smoke",s.allow_smoke],["prefer-smoke",s.prefer_smoke],["warm",s.allow_warm]])
                    byId("session-"+key).checked=value===true;
            }

            /** One explicit action; a changed form creates and authorizes its new exact draft. */
            function sessionReadiness(){
                const status=cookSession?.status;
                const expired=!!cookSession?.spec && Date.now()>=cookSession.spec.expires_ms;
                const needsPlan=!cookSession||status!=="draft"||expired||sessionEdited;
                const reason=!select.value?"Choose a grill first.":
                    !sessionEnabled?"Control runtime disabled. Check current cook plan or ask the integration owner to enable it.":
                    status==="active"&&!expired?"Cook active.":
                    sessionStatusUnknown?"Last request failed. Authorize checks current status first.":
                    needsPlan?"Enter your settings, then prepare or authorize directly.":"Ready to authorize the displayed cook.";
                byId("session-readiness").textContent=reason;
                byId("session-arm").textContent=needsPlan?"Prepare & authorize cook":"Authorize cook";
                // Activation remains an explicit click. No hidden checkbox,
                // and no extra click to prepare a plan from entered values.
                byId("session-arm").disabled=!select.value||!sessionEnabled||(status==="active"&&!expired);
                byId("session-step").disabled=!sessionEnabled||status!=="active"||expired||sessionStatusUnknown;
                byId("session-stop").disabled=!["draft","active"].includes(status);
            }

            /** Parse a required numeric field without converting blank to zero. */
            function requiredNumber(id,label){
                const raw=byId(id).value;
                if(raw===""||!Number.isFinite(Number(raw)))throw Error("Enter a valid "+label+". Use the nearby i icon for the acceptable range.");
                return Number(raw);
            }
            /** Convert a required browser-local date to an ISO timestamp safely. */
            function requiredDate(id,label){
                const value=byId(id).value, date=new Date(value);
                if(!value||!Number.isFinite(date.getTime()))throw Error("Enter a valid "+label+" in your local time.");
                return date.toISOString();
            }
            async function sessionRequest(action){
                if(!select.value)throw Error("Choose grill first.");
                const body={grill_id:select.value,action};
                if(action==="prepare"){
                    body.mode=byId("session-mode").value;
                    body.probe_channel=byId("session-probe").value.trim();
                    if(body.mode==="probe")body.target_f=requiredNumber("session-target","probe target in °F");
                    if(body.mode==="timed"){
                        body.timed_setpoint_f=requiredNumber("session-timed","timed recipe setpoint (165–500°F, 5°F steps)");
                        const stages=byId("session-stages").value.trim();
                        if(stages){try{body.timed_stages=JSON.parse(stages);}catch{throw Error("Timed stages must be valid JSON with start_at and setpoint_f.");}}
                    }
                    body.finish_at=requiredDate("session-finish","desired cook completion");
                    body.expires_at=requiredDate("session-expiry","authorization end");
                    body.min_f=requiredNumber("session-min","allowed minimum (165–500°F, 5°F steps)");
                    body.max_f=requiredNumber("session-max","allowed maximum (165–500°F, 5°F steps)");
                    sessionEdited=true; sessionReadiness();
                    body.allow_smoke=byId("session-smoke").checked===true;body.allow_warm=byId("session-warm").checked===true;
                    body.prefer_smoke=byId("session-prefer-smoke").checked===true;
                    if(byId("session-model").value)body.confirmed_model=byId("session-model").value;
                }else if(action!=="status"){
                    if(!cookSession?.id)throw Error("Load cook session first.");
                    if(action==="activate"&&sessionEdited)throw Error("Plan inputs changed. Prepare a new plan before authorizing.");
                    if(["activate","step"].includes(action)&&sessionStatusUnknown)throw Error("Check current cook plan and native state first; the previous request failed.");
                    // Only the explicit Authorize button invokes activate. No
                    // additional checkbox; the server still requires the exact
                    // draft, owner browser identity, runtime and fresh state.
                    body.session_id=cookSession.id;
                    if(action==="activate")body.authorize=true;
                }
                const result=await api("/cook-session",body);
                if(action==="prepare"){
                    const spec=result.session?.spec;
                    if(result.session?.status!=="draft"||!spec||spec.grill_id!==body.grill_id||spec.mode!==body.mode||
                        spec.finish_ms!==Date.parse(body.finish_at)||spec.expires_ms!==Date.parse(body.expires_at)||
                        spec.min_f!==body.min_f||spec.max_f!==body.max_f||
                        spec.confirmed_model!==(body.confirmed_model??null)||
                        spec.allow_smoke!==body.allow_smoke||spec.allow_warm!==body.allow_warm||spec.prefer_smoke!==body.prefer_smoke||
                        (body.mode==="probe"&&(spec.probe_channel!==body.probe_channel||spec.target_f!==body.target_f))||
                        (body.mode==="timed"&&(spec.timed_setpoint_f!==body.timed_setpoint_f||JSON.stringify(spec.timed_stages??[])!==JSON.stringify((body.timed_stages??[]).map(x=>({start_ms:Date.parse(x.start_at),setpoint_f:x.setpoint_f}))))))
                        throw Error("The prepared plan differs from the requested settings. Check current cook plan before authorizing.");
                    sessionEdited=false;
                }
                showSession(result);
                out.textContent=byId("session-preview").textContent;
                if(["paused","expired"].includes(result.session?.status))
                    byId("session-error").textContent=(result.session.result?.message??"Cook authorization is no longer active.")+" Check the native controller before preparing a new plan.";
                if(action==="activate"&&result.session?.status!=="active")throw Error("Authorization was not activated. Check the current plan and native controller before proceeding.");
            }
            byId("session-prepare").onclick=()=>run(()=>sessionRequest("prepare"),"Preparing cook authorization without writes…","session");
            byId("session-check").onclick=()=>run(()=>sessionRequest("status"),"Reading cook plan…","session");
            /**
             * Owner clicks one button to authorize the displayed draft or the
             * entered fields. Recover an ambiguous prior result by a status
             * read first; never activate a different draft without review.
             */
            async function authorizeCook(){
                const prior=cookSession?.id, edited=sessionEdited;
                if(sessionStatusUnknown){
                    await sessionRequest("status");
                    if(cookSession?.status==="active")return;
                    if(prior&&prior!==cookSession?.id)throw Error("A different draft is now displayed. Review it before authorizing.");
                }
                if(!sessionEnabled)throw Error("Cook control is disabled. Check the current plan.");
                if(cookSession?.status==="active"&&Date.now()<cookSession.spec.expires_ms)return;
                if(!cookSession||cookSession.status!=="draft"||Date.now()>=cookSession.spec.expires_ms||edited||sessionEdited)
                    await sessionRequest("prepare");
                await sessionRequest("activate");
            }
            byId("session-arm").onclick=()=>run(authorizeCook,"Authorizing cook…","session");
            byId("session-step").onclick=()=>run(()=>sessionRequest("step"),"Running one bounded checkpoint…","session");
            byId("session-stop").onclick=()=>run(()=>sessionRequest("stop"),"Stopping future adjustments…","session");
            /** Render plan state and never optimistically change indicator. */
            function showControl(result) {
                const prior=controlPlan?.id;
                trialEnabled=result.enabled===true; controlPlan=result.plan; controlStatusUnknown=false;
                if(prior!==controlPlan?.id){
                    controlEdited=false; byId("control-confirm").checked=false;
                }
                const p=controlPlan, req=p?.requested;
                byId("control-preview").textContent=(trialEnabled?"Supervised trial enabled. ":"Supervised trial disabled. ")+
                    (p?("Proposal "+p.status+": "+(req.kind==="shutdown"?"Start native shutdown cycle":req.kind+" → "+String(req.value))+
                        (req.kind==="keep_warm"&&!req.value?" (resume "+req.resume_f+"°F)":"")+
                        " · "+(p.baseline.control_observation?.model??"Model unspecified")+" · limits: "+(p.baseline.control_observation?.limit_source??"unknown")+" · expires "+formattedTime(p.expires_at)+" · "+(p.result?.message??"No command sent.")):(result.note??"No proposal."));
                controlReadiness();
            }
            /** Explain unavailable one-shot actions; retained proposal is never silently replaced. */
            function controlReadiness(){
                const p=controlPlan, status=p?.status;
                const expired=!!p&&Date.now()>=Date.parse(p.expires_at);
                const singleClick=["temperature","super_smoke","shutdown"].includes(p?.requested?.kind)||(p?.requested?.kind==="keep_warm"&&p.requested.value===false);
                byId("control-readiness").textContent=!select.value?"Choose a grill first.":!p?"Prepare or check an exact proposal.":
                    ["uncertain","executing"].includes(status)?"Check the native controller. Never retry an unresolved write; acknowledge only after verifying onsite.":
                    expired?"Proposal expired. Prepare a new one.":
                    controlEdited?"Inputs changed. Prepare a new proposal.":
                    controlStatusUnknown?"Last request failed. Check proposal status and native settings before any further action.":
                    !trialEnabled?"Supervised trial runtime is disabled. Ask the integration owner to enable a specific onsite trial.":
                    status==="pending"&&!singleClick&&!byId("control-confirm").checked?"Review the exact proposal and check the onsite confirmation.":
                    status==="pending"?"Ready to authorize this exact proposal.":status==="approved"?"Exact proposal approved; apply once and verify native read-back.":"Proposal status: "+status+".";
                const blocked=!trialEnabled||expired||controlEdited||controlStatusUnknown;
                byId("control-approve").disabled=blocked||status!=="pending"||(!singleClick&&!byId("control-confirm").checked);
                byId("control-direct").disabled=byId("control-approve").disabled;
                byId("control-apply").disabled=blocked||status!=="approved";
                byId("control-revoke").disabled=!["pending","approved"].includes(status);
                byId("control-ack").disabled=!["uncertain","executing"].includes(status)||!byId("control-confirm").checked;
            }
            async function controlRequest(action) {
                if (!select.value) throw Error("Choose a grill first.");
                const body={grill_id:select.value,action};
                if(action==="prepare"){
                    body.kind=byId("control-kind").value;
                    body.value=body.kind==="shutdown"?true:body.kind==="temperature"?requiredNumber("control-temp","setpoint (165–500°F, 5°F steps)"):byId("control-switch").value==="true";
                    if(body.kind==="keep_warm"&&body.value===true)body.probe_channel=byId("control-probe").value.trim();
                    if(byId("control-model").value)body.confirmed_model=byId("control-model").value;
                    // Keep Warm OFF gets the previously observed setpoint from
                    // the server; the owner sees it before exact approval.
                    byId("control-confirm").checked=false; controlEdited=true; controlReadiness();
                }else if(action!=="status"){
                    if(!controlPlan?.id)throw Error("Load the exact proposal first.");
                    if(["approve","apply"].includes(action)&&controlEdited)throw Error("Inputs changed. Prepare a new exact proposal.");
                    if(["approve","apply"].includes(action)&&controlStatusUnknown)throw Error("Check proposal status and native controller first; the previous request failed.");
                    body.plan_id=controlPlan.id;
                    // A deliberate click on the exact proposal authorization is
                    // the owner's onsite confirmation for chamber-only changes.
                    const singleClick=action==="approve"&&(["temperature","super_smoke","shutdown"].includes(controlPlan.requested?.kind)||(controlPlan.requested?.kind==="keep_warm"&&controlPlan.requested.value===false));
                    body.onsite=body.native_checked=body.exact_change=singleClick||byId("control-confirm").checked===true;
                }
                const result=await api("/supervised-control",body);
                if(action==="prepare")controlEdited=false;
                showControl(result);
                out.textContent=byId("control-preview").textContent;
                if(["uncertain","rejected","executing"].includes(result.plan?.status))
                    byId("control-error").textContent=(result.plan?.result?.message??"Adjustment is not verified.")+" Check the native controller; do not blindly retry.";
                if(action==="apply"&&result.plan?.result?.observed){
                    await loadHistory(true);
                    byId("sample-label").textContent="Adjustment result: "+result.plan.status+" · "+formattedTime(result.plan.result.observed.received_at)+" · verify native app.";
                }
            }
            byId("control-prepare").onclick=()=>run(()=>controlRequest("prepare"),"Reading fresh state and preparing proposal…","control");
            byId("control-check").onclick=()=>run(()=>controlRequest("status"),"Reading proposal status…","control");
            byId("control-approve").onclick=()=>run(()=>controlRequest("approve"),"Authorizing the exact proposal; no command sent…","control");
            byId("control-direct").onclick=()=>run(async()=>{await controlRequest("approve"); if(controlPlan?.status==="approved")await controlRequest("apply");},"Authorizing and applying one exact adjustment…","control");
            byId("control-apply").onclick=()=>run(()=>controlRequest("apply"),"Submitting one authorized adjustment; awaiting fresh read-back…","control");
            byId("control-revoke").onclick=()=>run(()=>controlRequest("revoke"),"Revoking pending proposal…","control");
            byId("control-ack").onclick=()=>run(()=>controlRequest("acknowledge"),"Acknowledging native verification…","control");
            byId("weather-save").onclick=()=>run(()=>weatherPreference("enable"),"Saving coarse weather location…");
            byId("weather-check").onclick=()=>run(()=>weatherPreference("status"),"Checking weather preference…");
            byId("weather-off").onclick=()=>run(()=>weatherPreference("disable"),"Disabling weather capture…");
            byId("cook-window").onchange=drawAnalytics;
            byId("forecast-target").onchange=drawAnalytics;
            byId("history-end").onchange=()=>run(loadHistory,"Reading historical cook window…");
            byId("history-hours").onchange=()=>run(loadHistory,"Reading historical cook window…");
            byId("status").onclick = restore;
            byId("refresh").onclick = () => run(refreshLive, "Waiting for a fresh WiFIRE message…");
            byId("reload-history").onclick = () => run(async () => { await loadHistory(); out.textContent = "Cook log refreshed."; }, "Reading stored observations…");
            select.onchange = () => run(async () => { cookGroups = []; byId("session-error").textContent=""; byId("control-error").textContent=""; showControl({enabled:false,plan:null}); showSession({enabled:false,session:null}); defaultedMode=false; byId("forecast-target").value = ""; byId("weather-lat").value = ""; byId("weather-lon").value = ""; byId("weather-status").textContent = "Check this grill’s weather preference."; await loadHistory(); if(select.value){try{await sessionRequest("status");}catch(error){byId("session-error").textContent=error.message;}try{await controlRequest("status");}catch(error){byId("control-error").textContent=error.message;}} out.textContent = "Showing selected grill's recorded history."; }, "Reading selected grill history…");
            byId("reconnect").onclick = () => {
                setup.hidden = false;
                out.textContent = "Reconnecting replaces the saved local encrypted token only after successful sign-in.";
            };
            byId("disconnect").onclick = () => {
                if (!confirm("Disconnect your local Traeger account connection?")) return;
                return run(async () => {
                    await api("/disconnect");
                    setup.hidden = false; dashboard.hidden = true;
                    select.replaceChildren();
                    renderHistory([]); renderSnapshot(null, "");
                    out.textContent = "Local account disconnected. Previously recorded samples remain private.";
                }, "Disconnecting…");
            };
            restore();
        </script>
    </body>
</html>`;
/**
 * Handle authenticated same-origin connection, status and disconnect actions from the private browser UI.
 *
 * @param {Request} request - Same-origin POST carrying JSON; owner identity comes from trusted gateway.
 * @param {object} env - Runtime bindings.
 * @param {string} path - One of the private allowlisted browser routes (including supervised-control).
 * @returns {Promise<Response>} Sanitized JSON result or 400/401/403 error.
 * Disconnect removes this owner’s local encrypted token row, not history or the provider account. It does not remotely revoke any upstream token.
 */
async function browserAction(request, env, path) {
    // Browser identity and strict origin check precede JSON parsing or database calls.
    const owner = uid(request);
    if (!owner) return json({ error: "ChatGPT sign-in required." }, 401);
    if (request.headers.get("origin") !== new URL(request.url).origin)
        return json({ error: "Same-origin request required." }, 403);
    try {
        if (path === "/status") return json(await executeTool("connection_status", {}, owner, env));
        if (path === "/grills") return json(await executeTool("list_grills", {}, owner, env));
        // Dashboard browser endpoints use exactly the existing owner-scoped MCP tool methods.
        // Inputs are constrained; they cannot pass a command name, owner ID or token.
        if (path === "/snapshot" || path === "/history" || path === "/weather-config" || path === "/supervised-control" || path === "/cook-session") {
            const body = await request.json();
            if (
                !body ||
                typeof body.grill_id !== "string" ||
                !/^[\w.-]{1,128}$/.test(body.grill_id)
            )
                return json({ error: "Choose a valid grill ID from your inventory." }, 400);
            if (path === "/cook-session") {
                if(!["status","prepare","activate","step","direction","stop"].includes(body.action))
                    throw safeError("Unsupported cook session action.");
                return json(await sessionOperation(body.action,body,owner,env,true));
            }
            if (path === "/supervised-control") {
                if (!["status","prepare","approve","apply","revoke","acknowledge"].includes(body.action))
                    throw safeError("Unsupported supervised-control action.");
                return json(await supervisedOperation(body.action,body,owner,env,true));
            }
            if (path === "/weather-config") {
                return json(await executeTool("configure_weather_capture",{
                    grill_id:body.grill_id,action:body.action,latitude:body.latitude,longitude:body.longitude,
                },owner,env));
            }
            if (path === "/snapshot") {
                return json(
                    await executeTool("get_live_snapshot", { grill_id: body.grill_id }, owner, env),
                );
            }
            return json(
                await executeTool(
                    "get_cook_history",
                    { grill_id: body.grill_id, hours: body.hours, end_at: body.end_at },
                    owner,
                    env,
                ),
            );
        }
        // Remove this owner’s connection only. Recorded history remains.
        if (path === "/disconnect") {
            await env.DB.prepare("DELETE FROM connections WHERE user_id=?").bind(owner).run();
            try {
                await env.DB.prepare("UPDATE control_plans SET status='cancelled' WHERE user_id=? AND status IN ('pending','approved')").bind(owner).run();
                await env.DB.prepare("UPDATE cook_sessions SET status='stopped' WHERE user_id=? AND status IN ('draft','active')").bind(owner).run();
            } catch { /* Read-only installations without this migration still disconnect. */ }
            return json({ connected: false });
        }
        // Validate input lengths; use credentials only for the upstream exchange.
        const body = await request.json();
        if (
            typeof body.username !== "string" ||
            typeof body.password !== "string" ||
            body.username.length > 254 ||
            body.password.length > 1024 ||
            !body.username ||
            !body.password
        )
            return json({ error: "Enter your Traeger credentials." }, 400);
        const a = await cognito("USER_PASSWORD_AUTH", {
            USERNAME: body.username,
            PASSWORD: body.password,
        });
        // Prove account inventory access before saving the encrypted connection.
        const grills = await listGrills(a);
        await saveAuth(a, owner, env);
        return json({
            connected: true,
            grills,
            message: "Authentication confirmed; live telemetry still requires a successful read.",
        });
    } catch (e) {
        return json({ error: publicMessage(e) }, 400);
    }
}
// Named exports provide dependency-injection and fixture access for unit tests.
// They are not additional MCP tools or HTTP routes.
export {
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
};
// Worker entry point: exact route/method matching; all other routes fail with 404.
export default {
    /**
     * Route the incoming HTTPS request to MCP, private setup page or private browser actions.
     *
     * @param {Request} request - Incoming gateway request.
     * @param {object} env - Runtime bindings.
     * @returns {Promise<Response>} HTTP result; supervised adjustments are explicitly gated, never arbitrary commands.
     */
    async fetch(request, env) {
        const { pathname } = new URL(request.url);
        if (pathname === "/mcp" && request.method === "POST") return mcp(request, env);
        // Serve a no-cache page with restricted same-origin script connections/framing.
        if (pathname === "/" && request.method === "GET")
            return new Response(page, {
                headers: {
                    "content-type": "text/html;charset=utf-8",
                    "cache-control": "no-store",
                    "x-content-type-options": "nosniff",
                    "referrer-policy": "no-referrer",
                    "content-security-policy":
                        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'",
                },
            });
        if (
            ["/connect", "/disconnect", "/status", "/grills", "/snapshot", "/history", "/weather-config", "/supervised-control", "/cook-session"].includes(
                pathname,
            ) &&
            request.method === "POST"
        )
            return browserAction(request, env, pathname);
        return json({ error: "Not found" }, 404);
    },
};
