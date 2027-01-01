# Architecture and maintainer guide

## Design status

The passive telemetry path is a private, stateless, device-read-only MCP adapter. The upstream
Home Assistant project is the reference for authentication, telemetry topic and
sensor mapping; this implementation ports the relevant pieces to JavaScript for
a Cloudflare Worker hosted with ChatGPT Sites. It is not a complete port of the
Home Assistant integration and does not require Home Assistant to run.
MIT copyright notices are preserved in LICENSE.

### Data flow

```text
Owner's private setup page
    │ same-origin connect or disconnect (verified Sites identity)
    ▼
Cloudflare Worker — worker/index.js
    │ authenticate to fixed upstream Cognito endpoint
    │ encrypted owner-specific ID/refresh token bundle
    ▼
D1 connections table ──► decrypt/refresh only within Worker

MCP client (ChatGPT, Dot, Codex)
    │ tools/list  /  tools/call (verified gateway identity)
    ▼
Worker ──► Traeger account inventory (GET)
    │
    ├─► short-lived signed MQTT connection (POST for transport only)
    ├─► allowlisted TLS WebSocket, exact selected-grill update topic
    ├─► parse MQTT frames, discard retained, different-topic, malformed data
    ├─► normalize temperature/units/accessories, tag receipt time
    └─► persist connected observation in D1 samples table
                                         │
                            get_cook_history (owner/grill filtered)
```

The passive telemetry path sends no change to grill settings. A separate gated supervised trial module and fixed typed transport handle only exact onsite-approved actions, with runtime enablement off by default. No raw command, ignition or unbounded autonomous control. Native shutdown is a separate typed, onsite-approved action with mode-based readback.

## Directory map

| File / directory | Responsibility |
| --- | --- |
| `worker/index.js` | Standalone server, OAuth-like Cognito exchange, MQTT parser, telemetry normalization, MCP and private UI |
| `drizzle/0000_wifire.sql` | Applied immutable schema migration; owner connections, samples, index |
| `.openai/hosting.json` | Public deployment template; actual project ID and runtime secrets supplied separately |
| `mcp/tool-contract.json` | Machine-readable tool definitions copied from actual discovery, documented result payloads and examples |
| `MCP.md` | Agent-facing operational contract, usage and explicit limitations |
| `tests/*.test.mjs` | Offline synthetic unit, regression, grep and documentation parity tests |
| `scripts/check-source.sh` | Targeted read-only security and secret-pattern grep checks |
| `scripts/check-schema.py` | Actual migration/owner isolation checks against temporary in-memory SQLite |
| `scripts/lint-config.mjs` | JSON/YAML and embedded browser script validation |
| `scripts/build.sh`, `validate-artifact.mjs` | Deterministic packaging and ESM artifact validation |
| `.github/workflows/ci.yml` | Push/PR/manual verification, no deploy or merge |
| `AGENTS.md` | Per-repository human/agent development and approval expectations |

## Code section walkthrough

1. **Service constants and helpers.** Fixed documented-in-upstream HTTPS hosts,
   public client ID, no-store JSON response helper, sanitized exceptions, trusted
   gateway identity, byte conversion and sensor sanity functions.
2. **Authentication.** Cognito exchange takes the user-entered credentials only
   for that request; challenge flows are rejected. Encrypt tokens with AES-GCM,
   a random IV and owner ID as authenticated data. D1 stores one connection row
   per owner; refresh when under 90 seconds remain.
3. **Inventory.** The upstream account body may include private information.
   Filter to account-owned thing ID and display name; never return the raw body.
4. **Binary protocol.** Validate the signed URL, build MQTT 3.1.1 CONNECT and
   SUBSCRIBE packets, parse variable-length frames and recognize PUBLISH flags.
   The MQTT PUBACK response acknowledges a transport message, not a grill action.
5. **Passive session.** The Worker uses an outgoing HTTPS upgrade to WebSocket,
   only regional AWS IoT hostname and exact subscription topic. It waits up to
   16 seconds for the first matching non-retained parseable state packet and
   closes exactly once. A non-retained packet received now may still contain
   older device data; receipt time and sensor measurement time are distinct.
6. **Normalize and record.** Normalize explicit F/C units to Fahrenheit, map
   operating modes, preserve missing/disconnected/invalid fields as null, and
   write only connected snapshots to an owner/grill-local sample table.
7. **Dispatch.** The MCP tool catalog describes five supported read/record/render tools.
   Call handlers use the verified owner, fixed tool allowlist and parameterized SQL.
8. **UI / routing.** A lightweight private connection page uses same-origin POST
   requests; the server rejects missing identity or cross-origin requests before
   processing form data. The page clears the visible password and does not
   serialize credentials into the UI output. It displays sanitized text.
   Disconnect deletes only the local connection row; history remains and upstream
   token revocation is not implemented.

## Runtime contracts, side effects and failure modes

| Stage | Input | Output | Failure boundary |
| --- | --- | --- | --- |
| Auth | Owner credentials/refresh token | Private encrypted or refreshed bundle | Auth rejected, MFA or malformed token → stop |
| Discovery | Owner-authenticated bundle | Valid grill IDs/names | Unrecognized inventory → tool error |
| Broker | Token and selected account-owned ID | Signed URL and WebSocket | Reject URL/redirect, network error or missing upgrade |
| MQTT decoding | Received bytes | Complete frames / partial suffix | Malformed or >1 MiB declared payload → error |
| Normalization | Status/features and inventory name | Snapshot JSON | Missing measurements become null |
| History | Owner, grill ID, lookback | ≤600 ordered snapshots | DB failure → sanitized error |

Upstream JSON HTTP calls use a nine-second timeout, the WebSocket upgrade uses
eight seconds, and the receive deadline is 16 seconds. These are per-stage
bounds, not a single end-to-end service-level guarantee.

## Design decisions and tradeoffs

- **Private deployment:** protects the personal telemetry and credentials; source
  can remain public with placeholder deployment identity only.
- **Device-read-only first:** a mocked test pass cannot establish that a real
  grill is connected or that control commands are correctly interpreted.
- **Stateless collection:** avoids an unbounded background WebSocket while the
  host executes individual requests. History is sampled; continuous collection
  requires a verified persistent service or explicit periodic scheduler.
- **No speculative defaults:** unknown sensor/units are null, never an estimated
  zero or coerced Fahrenheit measurement.
- **Small Worker:** no external deployed runtime dependency; build/test-only
  dependencies are dependency-locked in package-lock.json.

See [DATA_MODEL.md](DATA_MODEL.md) for exact state mapping and database schema,
[SECURITY.md](SECURITY.md) for the trust boundary, and [TESTING.md](TESTING.md)
for what has and has not been verified.

## Browser dashboard (post-login extension)

The connected view calls same-origin POST /grills, /snapshot, and /history.
Each route passes only validated arguments and the verified gateway owner to the
same existing list_grills, get_live_snapshot, and get_cook_history dispatcher.
No arbitrary tool selection, raw command inputs or duplicate implementation of
physical telemetry exists. A saved connection restores the inventory and stored
history without an automatic live sample; first successful connect with exactly
one grill performs one initial sample. Multiple devices require explicit
selection. Manual refresh captures a sample, history refresh never opens MQTT.
Stale prior samples stay labeled as such; disconnect clears the browser view.


## MCP Apps in-chat resource

The new Worker source module `worker/chat-widget.js` contains static UI markup and
a small MCP Apps postMessage JSON-RPC host bridge. The Worker advertises
resources, associates render tool `open_cook_dashboard` with one resource URI,
and returns structuredContent for that tool. No account data is in the static
HTML. Existing data tools remain callable without remounting the view. The app
asks the host for picture-in-picture mode on a user action; it respects
host-reported availability and the returned mode. The selected owner-scoped
device is validated by the server; ephemeral selection may be preserved in
host widget state. Shared history lives in D1, not an iframe or conversation.

The build uses the pinned development-only esbuild package to bundle both Worker
source modules to one deployable ESM entry. No browser CDN/network connection or
new deployed runtime library is needed. A client without MCP Apps support can
still use the JSON text tool result.

## Cook analysis and weather enrichment

The shared `worker/cook-analytics.js` implementation segments owner-scoped
history into inferred windows, builds the nonlinear probe model and renders
a safe SVG in the private browser and compatible MCP App host. The analysis
tool computes the same model on the server. Optional D1 weather settings are
owner/grill scoped; `worker/weather.js` only requests Open-Meteo current model
conditions via fixed host and rounded coordinates. Failure does not block
a connected sample. See [cook analytics](COOK_ANALYTICS.md).

Supervised trial proposals and a dedicated fixed control transport are isolated from passive telemetry. Approval and audit state is owner/grill-scoped in migration 0002. See [supervised controls](SUPERVISED_CONTROLS.md).

## UI error boundary and field reference

Both static views share developer-authored disclosure markup in
`worker/dashboard-help.js`. The private browser keeps local alert/readiness text
near actions and validates required fields before submitting. Server validation
remains authoritative and returns sanitized reasons. No additional write path,
network endpoint or database schema is introduced.

The current cook form hydrates the exact saved spec. One explicit owner button
prepares the edited inputs, compares the returned spec to the submitted values,
and activates only that exact draft ID. An ambiguous response triggers status
recovery before another activation.
