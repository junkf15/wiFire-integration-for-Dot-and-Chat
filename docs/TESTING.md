# Tests, CI and real-device acceptance

## What the automated suite proves

Local commands and CI (push, PR, manual dispatch) exercise **synthetic** fixtures.
No production secrets, networked grill credentials or actual Traeger control
are used. Workflow permissions are read-only. All gates must pass before the
owner considers approval.

| Gate | What happens | Failure meaning |
| --- | --- | --- |
| npm ci | Installs dependency-locked lint tools with install scripts disabled | Build environment/dependency problem |
| npm run lint | ESLint Worker, Node, tests, real embedded UI script; parse JSON/workflow YAML; shell/Python syntax checks | Static analysis or malformed config |
| npm run grep | Reject target code patterns, insecure TLS, obvious hard-coded secrets/private deployment IDs | Inspect flagged boundary without printing matched contents |
| npm test | Node unit and negative fixture tests, including documentation schema parity | Expected behavior not maintained |
| npm run check:schema | Apply migrations, exercise two synthetic owners and isolation/disconnect semantics | Invalid schema or broken query assumptions |
| npm run build/validate | Copy output and import generated ESM entry point | Packaging error or wrong module interface |

### Test map

- **worker.test.mjs:** temperature conversion and null semantics; pellet sensor
  capability; TLS WebSocket hostname allowlist; packet encode/decode and partial
  MQTT buffering; Cognito challenge and account-field redaction; encryption
  owner binding; MCP discovery; session transport mock.
- **edge-cases.test.mjs:** invalid JSON-RPC, unsupported methods/control names,
  missing authentication, generic redacted failure, bad token lifetime/type,
  refresh retention, additional URL and frame rejection, invalid sensors/grill
  inventory, bounded history and disconnect owner scoping, UI security headers.
- **grep-guard.test.mjs:** positive production-source test and negative fixtures
  for command endpoint, TLS bypass, literal password (both quotes), private
  deployment and secret-like markers. These are targeted guardrails, not a full
  security scanner.
- **mcp-contract.test.mjs:** compare documented tool names, input schemas and
  annotations with actual live-free `tools/list`; check illustrative response
  shapes. This separates a documentation regression from hardware acceptance.
- **scripts/check-schema.py:** actual SQL against in-memory SQLite, two owners
  sharing a synthetic grill ID, owner-specific updates/history/deletion.

## What the tests do not prove

They do not verify real Cognito auth from a private browser, provider session
refresh, actual WiFIRE endpoint compatibility, asynchronous MQTT availability on
the hosted Worker, current device telemetry accuracy, alert timeliness, food
safety or the behavior of any physical grill control. A green CI badge is not a
hardware-validation result.

## Live read-only acceptance checklist

Record date, exact canonical commit and deployment version, device model and
firmware if the owner directly supplies them. Do not include personal grill IDs,
passwords, signed URLs, tokens or screenshots in public issues.

1. Confirm owner-private access and do not expose the Site publicly.
2. Verify `tools/list` and `connection_status` against the expected deployed build.
3. Owner signs in through private setup page. Confirm inventory access, then
   verify the selected grill name in native Traeger app.
4. Obtain at least three non-retained snapshots while the grill is safely
   supervised. Compare timestamp, chamber, each probe, units, mode and pellet
   level (if supported) against the native app.
5. Measure actual request latency and recording gaps; compare ordered history
   to the observations without inventing missing samples.
6. Verify a deliberate read-only offline/disconnected condition when appropriate,
   not during an active cook or by changing physical settings. Expect error or
   null readings, not confirmation of safe temperature.
7. Verify disconnect makes status unconfigured, history remains and attempts
   to fetch fresh measurements fail. Reconnect only if the owner wants continued
   monitoring.
8. Keep native alarms active during any test. Do not modify, start or stop a
   grill through this adapter. Hardware controls require a separate reviewed
   release and supervised trials (see CONTROL_ROADMAP.md).

## Reporting and regression rules

Record actual test results and commit hash in the PR; distinguish local from
GitHub-hosted results. If an upstream endpoint or firmware change occurs, add a
sanitized fixture reproducing the observed issue, fix it on a feature branch,
rerun the gates, and request approval. Avoid copying real credentials or
identifiable device data into test fixtures. No automatically approved merges,
no automatic production deployment.

### Connected dashboard regression

The dashboard fixture tests execute the actual embedded JS in a VM with a
synthetic DOM and mock HTTP responses; test server routes independently for
missing identity, wrong origin, invalid grill ID, owner-scoped history and
missing connection. Verify successful first connection transitions to the
dashboard and requests one read for a single grill, saved connection reloads
stored samples only, multiple grills require selection, refresh labels fresh or
failed results correctly, and disconnect clears the view. This is not a full
visual/browser QA result. After approval/deployment, check the actual UI with an
owner-authorized browser and compare one read against the native app.


### In-chat dashboard acceptance

The chat-widget tests use the actual static resource and VM simulated host/iframe
bridge. Verify discovery/resource URI/MIME/UI metadata, no owner data in static
HTML, authenticated render tool and bounded history, normalized extra settings,
PiP request/fallback, host-parent origin, user-initiated live refresh and
view-only timer teardown. The MCP contract parity test includes the render tool
schema and UI metadata. This is protocol/fixture validation and not proof the
current iOS ChatGPT, Dot or Codex host will render/floating-pin the widget.
After owner-approved deployment, invoke in a private chat, verify rendered
temperature and server history, try Keep visible, then invoke in a second
authorized private chat and verify the same recent sample without fresh login.

## Cook analytics tests

`tests/cook-analytics.test.mjs` verifies exact exponential model recovery and
slowing trajectory, sensitivity range, target overrides, historical and stale
windows, discontinuity, reset and stall suppression, inferred cook boundaries,
weather metadata coverage and mean, strict source/time/unit checks, mocked
weather failures, owner-scoped weather preferences and historical query dates.
Existing browser and chat widget fixtures assert actual SVG creation; host
rendering and weather capture require post-approval live acceptance.
The additive migration runs in the SQLite schema test alongside existing tables.

## Supervised adjustment fixtures

`tests/supervised-control.test.mjs` uses real ephemeral SQLite and mocked
readback/transport. It checks exact setpoint and on/off encoding, explicit
runtime flag, browser-only approval, clock, limits, active state and probe,
native override, expiry, revoke, atomic claim, minimum dwell and uncertain
result no-retry lock. No real hardware messages. Test separately onsite after
express authorization, as described in [supervised controls](SUPERVISED_CONTROLS.md).

Cook session tests exercise timed no-probe fallback without simulated core
temperature, one browser approval, runtime gate, native override, lost probe,
bounded and concurrent checkpoints, missed cadence, unauthorized directions,
uncertain write then no retry, manual one-shot isolation. See COOK_SESSION.md.

## Dashboard error/help regression

Synthetic embedded-browser fixtures cover missing dates, invalid inputs, server
refusals, non-JSON sign-in responses, disabled runtime, single-click authorization of existing and edited drafts,
local error alerts, and keyboard/touch disclosure markup for every editable field.
Session fixtures cover individual input and live-state refusals with zero writes, and explicitly accept owner-selected targets outside the old recipe limits. The browser fills saved plans, checks status before recovery, and verifies a prepared draft matches every requested field before activating.
The actual iOS host and autonomous hardware remain separate acceptance gates.

### CookIQ handoff regression

The handoff fixtures check authenticated dashboard links, enabled/expired plan
states, invalid origins, visible widget link, and direct panel navigation with
history unavailable. All are synthetic tests; no grill request is sent by
opening the URL. Actual acceptance requires confirming project chat returns
the link, owner opens the correct panel, and a separately requested onsite
write receives independent native readback.
