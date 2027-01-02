# MCP agent interface — WiFIRE Cook Monitor

**Interface version:** 0.1.0 · **Status:** experimental, monitor-only

This is the operational contract for ChatGPT, Dot, Codex or another MCP-capable
agent. The checked-in [machine-readable contract](mcp/tool-contract.json) records
the actual published tool names, input and response schemas, examples and
limitations. Use live tool discovery as the source of truth if a deployment and
this file differ. Do not infer functionality from the repository description.

## 1. Connect an account before requesting live data

1. The owner opens their own private Sites-hosted WiFIRE Cook Monitor page and
   elects to link their Traeger account. They enter credentials **only on that
   clearly labeled private page**; never ask them to paste passwords, cookies,
   signed URLs or tokens into an AI conversation.
2. Call `connection_status` with an empty object. `configured=true` means the
   encrypted local connection row exists. It does **not** mean the upstream
   credentials are still valid or a grill is online.
3. Call `list_grills` with an empty object. Use only the ID returned by this
   account's inventory. If more than one grill exists, ask which grill to monitor;
   never guess a device ID.
4. Call `get_live_snapshot` for that grill. Check `connected`, receipt time,
   units and probe channel. Compare the first actual fresh reading with the user's
   Traeger app before describing the integration as hardware-verified.
5. With the owner's request, periodically take snapshots and call
   `get_cook_history` to summarize recorded measurements. Keep the native grill
   app, alarms and physical supervision active.

The owner-private gateway validates the ChatGPT caller before dispatch to the
Worker. The Worker uses the site-scoped verified identity, not an owner ID passed
in tool parameters. A different MCP host needs an equivalent authenticated
gateway; never expose this Worker directly with client-spoofable identity headers.

## 2. Protocol and envelope

- Transport: stateless JSON-RPC over HTTPS, `POST /mcp`.
- Site discovery: `server/discover` advertises `2026-07-28` and tool capability.
- `initialize` returns protocol version, tool capability and server info.
- `notifications/initialized` produces HTTP 202 with no body; `tools/list`
  returns the supported tool definitions.
- `tools/call` receives `params.name` and `params.arguments`.
- The current implementation returns one MCP text content block with serialized
  JSON for success, or sanitized human-readable text for a tool failure.
  Inspect `isError` **before** parsing the text. The MCP wrapper may expose the
  result in its own representation; follow that client's tool response schema.
- Invalid JSON: JSON-RPC error `-32700`, HTTP 400. Structurally invalid request:
  `-32600`, HTTP 400. Unknown RPC method: `-32601`. Tool failures use the MCP
  result envelope with `isError=true`; they are not a successful measurement.

Example (fictional grill ID and temperatures, not a real cook):

```json
{
    "jsonrpc": "2.0",
    "id": 42,
    "method": "tools/call",
    "params": {
        "name": "get_live_snapshot",
        "arguments": {
            "grill_id": "example-grill"
        }
    }
}
```

Illustrative result wrapper (text field is JSON encoded):

```json
{
    "jsonrpc": "2.0",
    "id": 42,
    "result": {
        "content": [
            {
                "type": "text",
                "text": "{\"grill_id\":\"example-grill\",\"connected\":true,\"grill_f\":225}"
            }
        ],
        "isError": false
    }
}
```

The text above is abbreviated to demonstrate envelope encoding. A full snapshot
has the fields in section 3 and in the contract file.

## 3. Available tools and exact inputs/outputs

### connection_status

**Purpose:** Check whether the owner has a locally saved encrypted connection.
**Input:** `{}`. No parameters accepted by the published schema.
**Upstream activity:** None. Queries the owner's local D1 connection row.
**Side effects:** None.

Example decoded response:

```json
{
    "configured": true,
    "grill_control": "disabled",
    "live_verified": false
}
```

`live_verified` is currently hard-coded false. Even after a successful snapshot,
do not use this flag as evidence of a telemetry failure. It is a placeholder, not
a persisted hardware-acceptance status.

### list_grills

**Purpose:** Retrieve the authenticated owner's current Traeger grill inventory.
**Input:** `{}`. No parameters.
**Upstream activity:** If necessary refresh Cognito auth, then GET the owner's
account inventory. Server filters the result to valid grill identifiers and names.
**Side effects:** May refresh the encrypted local token bundle. No grill command.

```json
{
    "grills": [
        {
            "grill_id": "example-grill",
            "name": "Example grill"
        }
    ]
}
```

An empty array means no valid grill was returned. It is not evidence the account
has never owned one. Invalid/missing upstream inventory should be surfaced as an
error, not treated as an empty result.

### get_live_snapshot

**Purpose:** Try a fresh WiFIRE telemetry observation and record it if connected.
**Inputs:** `{"grill_id":"example-grill"}`. The string is optional only when
exactly one accessible grill exists. Do not submit arbitrary IDs or blank strings.
**Upstream activity:** Authenticate, re-read inventory, request a short-lived
signed MQTT transport URL, subscribe to exactly the selected grill's update
topic, acknowledge MQTT protocol reception and wait for a non-retained state.
**Side effects:** Inserts a connected normalized sample into the owner-scoped
local database. Does **not** change the actual grill. This is why the published
MCP annotation `readOnlyHint=false` is appropriate for the tool's database side
effect even though it is device-read-only.

Full illustrative decoded response:

```json
{
    "grill_id": "example-grill",
    "name": "Example grill",
    "received_at": "2026-01-01T18:30:00.000Z",
    "connected": true,
    "mode": "Manual Cook",
    "reported_units": "F",
    "grill_f": 227,
    "setpoint_f": 225,
    "pellets_pct": 45,
    "probes": [
        {
            "channel": "W1",
            "connected": true,
            "temperature_f": 100,
            "target_f": 145
        }
    ]
}
```

| Field | Type | Interpretation |
| --- | --- | --- |
| `grill_id` | string | Exact account-owned identifier |
| `name` | string | Display name, not a stable identity |
| `received_at` | UTC ISO-8601 string | Worker receipt time, **not device measurement time** |
| `connected` | boolean | Device-reported connection flag in the accepted packet |
| `mode` | string | Mapped status, including `Unknown` if unrecognized |
| `reported_units` | F, C, null | Explicit upstream units used for conversion |
| `grill_f` | number/null | Reported grill chamber temperature in Fahrenheit |
| `setpoint_f` | number/null | Reported chamber setpoint, not a request to change it |
| `pellets_pct` | number/null | Hopper percentage when the device reports a connected pellet sensor |
| `probes` | array | One record per recognized wired or Bluetooth accessory |
| `probes[].channel` | string | Accessory channel or UUID; compare the same channel between readings |
| `probes[].connected` | boolean | Both grill and accessory report connected |
| `probes[].temperature_f` | number/null | Actual reported probe temperature in Fahrenheit |
| `probes[].target_f` | number/null | Reported target/alert setting; not a control confirmation |

Temperatures use Fahrenheit regardless of original units. `null` means unavailable,
unrecognized units, disconnected, invalid or outside the sanity filter. It is
not zero. A real hopper zero is allowed if the pellet sensor is available.
A packet with `connected=false` is returned but **not** written as a connected
sample; it has null chamber/target readings. Do not treat that packet as a fresh
temperature observation.

### get_cook_history

**Purpose:** Retrieve local samples, not Traeger's complete cook history.
**Inputs:** Required `grill_id`; optional integer `hours` (default 12, allowed
1–168). Runtime clamps integers to this range, uses 12 for omitted/nonintegers.
Always use the published input schema.
**Upstream activity:** None. Owner- and grill-scoped SQLite query.
**Side effects:** None.

```json
{
    "grill_id": "example-grill",
    "hours": 6
}
```

Decoded response structure:

```json
{
    "samples": [],
    "note": "Sampled readings only; gaps and no data are not evidence of grill status."
}
```

Each nonempty sample has the full snapshot schema above. The query limits
results to the most recent 600 in the requested window and returns ascending
receipt-time order. Existing historical data for that owner can be returned even
when they disconnect. It cannot establish current grill connection or fill gaps.

## 4. Error handling and agent expectations

- Missing owner identity: tool failure `Authentication required.`
- No saved connection: ask the owner to connect using their private setup page.
- Expired or invalid auth/unsupported MFA: reconnect or use Traeger's own app;
  never attempt to bypass a provider challenge.
- Invalid/ambiguous grill: use the inventory and select explicitly.
- Unrecognized MQTT URL or rejected WebSocket: stop, report sanitized error.
- No fresh message within bounded deadline: do not infer grill shutdown, safe
  state, probe reading or food temperature. Ask for an app screenshot or allow
  the next authorized check.
- Generic internal error: do not fabricate an upstream diagnosis or expose raw
  logs or authentication material.
- Comparisons and forecasts: keep receipt timestamps in UTC, display the user's
  local timezone separately. Compare like probes, report time gaps, state
  assumptions, and label any finish estimate as an estimate. If readings are
  sparse, use the native app and user judgement rather than extrapolating.

Sample error:

```json
{
    "content": [
        {
            "type": "text",
            "text": "No fresh WiFIRE message arrived. Grill may be offline or passive telemetry unavailable; use the Traeger app."
        }
    ],
    "isError": true
}
```

## 5. Controls: what exists versus what is planned

| Desired operation | Current MCP availability | Response / next step |
| --- | --- | --- |
| Read chamber, probe, target, pellet level, mode | Implemented; first native-app comparison succeeded | Snapshot or explicit error |
| Read historical samples | Implemented | Sample list and gap caveat |
| Change chamber setpoint | Gated supervised trial, disabled by default | Exact onsite browser-approved proposal; no hardware verification yet |
| Set probe alert/target or cooking timer | **Not implemented** | Unsupported tool; user adjusts in native app |
| Toggle Super Smoke or Keep Warm | Gated supervised trial, disabled by default | Exact onsite browser-approved proposal; no hardware verification yet |
| Normal shutdown cycle | Gated supervised trial, disabled by default | Explicit onsite authorization; verify native Cool Down or Shutdown mode |
| Remote ignition | **Not supported or planned** | Physical start only |
| Automatically hit a finish time | **Advisory only** | Estimate from actual observations; no grill changes |

Nothing in this file grants authorization to control the grill or invent a tool
name. The proposed supervised control architecture and acceptance gates live in
[CONTROL_ROADMAP.md](docs/CONTROL_ROADMAP.md). Use external/local safety and
native Traeger alarms; never rely on AI or this integration for safe unattended
operation, emergency response or food-temperature certification.

## 6. Browser dashboard and MCP relationship

The private connected browser page is a view of the existing data operations,
not an additional MCP tool surface. Its owner-authenticated same-origin POST
routes delegate /grills to list_grills, /snapshot to get_live_snapshot, and
/history to get_cook_history, using the same data schema and owner scope. No
change to the MCP machine-readable contract is needed. On reload the page shows
local history without fetching fresh telemetry; a successful new sign-in with a
single grill requests one sample. Manual refresh requests the next fresh
observation. The dashboard exposes the separately gated owner-approved one-shot controls; the in-chat widget can prepare only.

## 7. open_cook_dashboard and in-chat persistence

Invoke **open_cook_dashboard** in whichever authorized private ChatGPT or
compatible MCP Apps conversation should contain the view. Arguments:
`{}` or optionally `{"grill_id":"example-grill"}` with a valid account-owned grill ID.
It checks the saved connection, owner inventory and latest 120 stored samples (24-hour
lookback) for the selected grill; it does not take a new device reading by itself.
Return data comes in both a structuredContent object (render tool) and standard
JSON text result. The static resource `ui://wifire/cook-dashboard-v1.html` is
linked via `_meta.ui.resourceUri`, advertised through resources/list and served
through resources/read with `text/html;profile=mcp-app`.

Decoded output includes configured flag, account grills, selected_grill_id (or null),
samples, note and grill_control="disabled" (or "supervised_trial" if deliberately enabled). A new invocation receives the same
owner-scoped server history, not separate chat-local telemetry. Other chat participants
should not receive private device data unless the owner chooses that audience.
Click **Read live** to take a fresh sample; **Refresh log** reads recorded history.
Optional, user-enabled one-minute auto-refresh reads only the existing log for
up to 30 minutes and stops on hidden view, teardown, error or expiry. It is not
continuous sampling of the physical grill.

The widget advertises inline, pip and fullscreen; its preferred mode is PiP.
The **Keep visible (PiP)** button requests host presentation on a user action.
The host decides the actual mode. Some mobile clients present fullscreen or only
inline, and some hosts do not yet offer floating mode. Neither a permanent global
overlay across different chats nor persistence after closing the host is guaranteed.
Widget presentation state is optional and limited to a selected grill ID.
Authoritative readings remain on the authenticated server.

New reported settings are observations only: `reported_settings.super_smoke`,
`keep_warm` (boolean or null), `timer_seconds_remaining` (number or null). These
are upstream source-informed mappings, not yet live-compared on every model.
Historical snapshots before this change may omit the additional settings object.
Nothing added to the in-chat widget enables physical grill changes.

## 9. Cook analytics and outdoor metadata

`get_cook_history` accepts optional `end_at` (historical UTC ISO timestamp;
omitted means current time). Its `hours` remains clamped to 1–168; both
date boundaries are bound along with the authenticated owner and grill.
The latest 600 results are ordered by receipt time. A capped response
notes the limit; narrow the time window for earlier observations.

`get_cook_analysis` reads the same history without collecting new telemetry.
Required: `grill_id`. Optional: `hours` (default 24), `end_at`,
`cook_index` (chronological zero-based inferred cook window; default latest),
and `target_f` (32–300°F display-only override). Response: `windows`
(summarized observed interval, sample count, weather sample count/means),
`selected_index` (null if no matching windows), `forecasts` (one per last
sample probe, containing status, measured/target/as-of and optional conditional
eta/earliest/latest in UTC milliseconds, effective k, assumed chamber and
projection path), and `note`. Only a fresh, latest, active window with a
sufficient positive, stable-setpoint trend receives an ETA. The sensitivity
range is not a confidence interval, and a target reading is not food safety.

`configure_weather_capture` is a local metadata preference only. Required:
`grill_id`, `action` ("status", "enable", "disable"). Enable also needs
approximate numeric `latitude` and `longitude`. It verifies account
inventory and rounds coordinates server-side to 0.1° before storing. Enable
only following the owner's request; never infer a private GPS point.
Returns `enabled` and rounded coordinates when enabled. Disable stops
future enrichment without deleting historical sample payloads. Neither
operation changes the grill. The optional `weather` object in subsequent
snapshots records model source, valid UTC time, outdoor °F and RH%; missing
or null means not captured or unavailable. Only coarse coordinates and fixed
weather query fields are sent to Open-Meteo, never credentials or telemetry.

Full assumptions, formulas, uncertainty and comparison semantics:
[Cook analytics](docs/COOK_ANALYTICS.md). Use `get_live_snapshot` separately
for fresh actual readings; analysis alone is not live monitoring.

## 10. Supervised single-use adjustment tools (experimental)

Read-only monitoring remains independent. Write-trial runtime flag
`WIFIRE_SUPERVISED_CONTROL` is disabled by default. After separate owner
authorization to trial physical changes, prepare the exact requested action
via `prepare_grill_adjustment` (grill_id, kind = temperature/super_smoke/
keep_warm/shutdown, value = Fahrenheit integer or boolean (true only for shutdown), probe_channel required for Keep Warm ON (optional for standalone chamber temperature, Super Smoke, and Keep Warm OFF), resume_f optional for Keep Warm OFF when a corroborated previous setpoint can be inferred). A fresh state and owner-scoped five-minute
proposal are returned; no write. Read status via `get_grill_adjustment`.
Only the authenticated private webpage allows onsite owner to authorize
that exact action. The assistant must never approve or impersonate the owner.
After explicit owner authorization and request to execute, call
`apply_grill_adjustment` (grill_id, plan_id) once. A matching actual
independent later state is "verified"; "uncertain" means use native app,
never retry. `revoke_grill_adjustment` cancels an unconsumed proposal.
No ignition, arbitrary commands, global or autonomous control. Shutdown is a separate one-shot proposal, never part of an automatic session.
For exact bounds and live acceptance see [supervised controls](docs/SUPERVISED_CONTROLS.md).

If raw WiFIRE limits are missing or zero, use only the exact independently
documented model profile. The initial catalog is Ironwood XL (165–500°F per
Traeger product specs); actual supervised direct envelope remains 165–500°F with an exact onsite authorization; session steps remain limited to 10°F. Account inventory supplies model name where available. If absent,
optional `confirmed_model` in the proposal must be directly confirmed by
onsite owner as the exact native model; any conflicting returned model blocks
the proposal. Raw and effective limits and their provenance remain distinct.
No change to approval or runtime requirements.

## 11. Bounded cook sessions

Use prepare_cook_session to create a finite draft: grill_id, mode probe/timed,
finish_at, expires_at, min_f/max_f, allow_smoke/allow_warm/prefer_smoke;
probe mode requires confirmed probe_channel and a finite owner-selected numeric
target_f (no recipe-range restriction), timed mode requires
owner-approved timed_setpoint_f without a probe. Optional confirmed_model.
Owner activates once on the private dashboard by tapping Authorize cook, or
Prepare & authorize cook for new/edited settings, while onsite. No extra
consent checkbox. A requested target is never replaced by a USDA recommendation. No agent approval method. Runtime
WIFIRE_SESSION_CONTROL disabled by default. Once activated, owner may explicitly
direct allowed settings via set_cook_direction (kind/value, food_verified for
Keep Warm on, known resume_f for off). step_cook_session performs at most one
conservative adjustment per slow checkpoint subject to runtime/session guards,
native override, temperature bounds/freshness/verification. Schedule only
while active, owner onsite, before expiry, within plan/user request. Stop via
stop_cook_session; physical grill remains authoritative. A missed checkpoint,
lost probe in probe mode or unresolved state pauses. Never claim doneness from
a timed recipe. reconcile_grill_adjustment obtains independent delayed actual
read-back of an acknowledged write, without retry or device command.
See [cook session](docs/COOK_SESSION.md).

## 12. Actionable refusals and dashboard field help

Cook/session and adjustment refusals remain MCP `isError: true` with a sanitized
human-readable reason in `content[0].text`; browser 4xx errors remain
`{"error":"reason and remedy"}`. Report the precise remedy rather than retrying
blindly. A successful draft with enabled=false is not authorization; explain
that a separately authorized runtime is required. A successful response can
contain a paused, expired, rejected or uncertain outcome: inspect status/result,
not just HTTP success; verify native state and check status before further control.
The private UI displays these locally; each editable setting has a touch/keyboard
i disclosure. [Field ranges and troubleshooting](docs/DASHBOARD_HELP.md).

Control preflight may wait up to 65 seconds for a strictly newer non-retained controller timestamp. A repeated timestamp is not a new device measurement; expiry, native control changes, and all remaining validation still apply. A rejected step displays the sanitized reason and confirms that no command was sent; an uncertain write is never retried.

Preflight uses short, independent passive MQTT subscriptions with six-second backoff, bounded by ten reads and a 65-second sample-acceptance window (an in-flight read may finish after the deadline, but that sample is rejected). A short-lived upstream socket no longer requires another owner approval; only the read path repeats. A newer valid device timestamp remains mandatory, and no command is retried. Authentication, subscription and unknown failures fail closed.

Keep Warm OFF may infer the prior setpoint from a verified native value, recent verified enable, or two agreeing pre-hold device samples with contiguous valid manual-cook history (10-minute maximum gap). The proposal displays that expected resume and must be explicitly authorized onsite. A different desired chamber setpoint can be prepared only after the resumed state is independently verified.

### Normal shutdown cycle

Prepare `{"grill_id":"example-grill","kind":"shutdown","value":true,"confirmed_model":"Ironwood XL"}` only on an explicit owner request. No probe, temperature, or switch input is required. The validated model and current Manual Cook mode are required. If a cook session is active, stop it first (that stops future adjustments, not the grill). An exact pending proposal requires one onsite owner authorization, then apply once. Direct verified active cooldown is reported in `result.observed.mode`, or `result.reconciled.mode` after delayed independent verification. Only Cool Down or Shutdown qualifies; never infer completion from failed connection, Idle, or Sleeping alone. No retry if uncertain. Allow the native fan to finish and verify completion on the controller before disconnecting power. No remote ignition.


### Complete timed/probe-guided cook workflow

The assistant prepares `prepare_cook_session` from the conversation, using confirmed probe only when supplied; otherwise timed mode and owner-approved base setpoint, plus optional `timed_stages` (up to eight timestamp/setpoint pairs). The owner reviews exact staged preview and activates once on the private dashboard; no automated actuation before that confirmation. The agent may run a bounded checkpoint immediately and arrange an actual finite 15-minute schedule only while the specific session is active and the owner remains onsite. `next_checkpoint_at` reflects earliest valid check, not a running schedule. Keep at least 10 minutes between checkpoints; pause when the 40-minute gap is exceeded.
`set_cook_direction` supports a persistent temperature or smoke preference and `kind:"resume_plan",value:true` to restore the approved plan. Directions never extend the cook deadline or grant new capabilities. No blind retries; a documented no-command preflight read failure can defer once, then pause. End at target/deadline; shutdown requires separate exact owner approval. [Full acceptance procedure](docs/COOK_SESSION.md).

## CookIQ and other project chats: one authorization handoff

Select the installed WiFIRE Cook Monitor app in the project chat. For control,
use the typed prepare/status/apply tools or the finite-session tools rather
than treating the read-only widget as permission. The render tool returns
`dashboard_url` and `session_control`. Prepare and status responses include
`dashboard_url`, `approval_required`, `approval_url`, and `next_action`.
Show the exact action or cook plan and its returned approval URL as a clickable
link immediately, not merely as a direction to find a different app.
The private browser opens the appropriate panel and loads the current
owner-scoped plan even when history is unavailable. The URL is navigation only;
it does not authorize anything. If the URL is unavailable or a proposal has
expired, do not pretend approval or issue a command. Recheck the status after
the owner authorizes; an active finite session supports subsequent instructions
and bounded scheduled checkpoints without reauthorization. Never bypass native
model limits, expiry, write verification, or owner identity. If the host
does not render the app, give the direct link returned in tool text instead.
