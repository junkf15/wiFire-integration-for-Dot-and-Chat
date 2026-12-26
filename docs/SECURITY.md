# Security, authentication and operational limitations

## Scope and threat model

The application handles a user's Traeger account session and records private grill
telemetry. It is **owner-private**, read-only to the physical grill by default, and not a
safety-certified monitoring or cooking-control system. The source code can be
public. The deployed Site, token encryption key, personal account data and
telemetry must remain private.

| Risk | Existing mitigation | Remaining work |
| --- | --- | --- |
| Unauthorized use | Sites private authenticated ingress, owner ID from gateway, owner-scoped queries | Validate hosting boundary on every deployment; do not trust caller-set identity on alternate hosting |
| Credential disclosure | Private setup form, HTTPS, token encryption, nonextractable AES-GCM key, sanitized error responses | Provider MFA challenge support absent; user must trust the independent adapter; no formal security audit |
| Cross-owner token/database access | Owner ID is AES-GCM authenticated data and SQL parameter filter | Verify hosted isolation with authorized distinct test accounts if ever shared |
| Arbitrary network target | Fixed upstream HTTPS hosts; validate AWS regional MQTT URL and reject redirects | Upstream service changes may break the allowlist; investigate instead of relaxing validation blindly |
| MQTT abuse/staleness | Exact account-owned topic, bounded length parsing, receive timeout, reject retained and other-topic messages | Non-retained packets may still be stale; hardware/device timestamps not yet validated |
| False confidence | Missing/invalid readings are null, no commands, native app required | Device-level acceptance testing, explicit freshness rules and reliable alerting |
| Private project leakage | Placeholder manifest, public code grep gates, no secrets in repository | Grep is limited pattern checking, not comprehensive secret detection |

## What is stored

**Password:** never intentionally saved in the database, library, repo, browser
storage or tool results. Used only in the private sign-in exchange. The page
clears the visible field before the response, then clears its temporary object.
A JavaScript string cannot be guaranteed erased from process memory.

**Token bundle:** contains the ID token, refresh token and expiry. Encrypt the
bundle using a fresh random 12-byte IV and native runtime secret
`AUTH_ENCRYPTION_KEY` with AES-GCM. Store IV and ciphertext as Base64 separated by
a period. The verified site-scoped user ID is additional authenticated data. The
owner ID and timestamps themselves are not encrypted. The runtime secret is not
stored in Git, project manifest, client JS, SQL or this documentation.

**Connection lifecycle:** first authenticate and verify account inventory, then
save an encrypted owner row. When less than 90 seconds remain, attempt token
refresh. Failed authentication, unexpected challenge or failed decryption stops
the operation. Disconnect deletes the local token row, but it does not revoke a
provider token remotely and does not remove historical telemetry. If revocation
is necessary, use the provider's legitimate account settings; this prototype
does not implement provider revocation.

**Telemetry:** normalized owner/grill sample JSON and UTC receipt timestamp.
No raw upstream account profile, network/Wi-Fi identifiers, signed broker URLs
or credentials should be included. History is inspectable only through the
authenticated owner's scoped query.

## Identity and browser endpoints

Sites owns sign-in/access control. The Worker trusts the verified
`oai-authenticated-user-id` header delivered by Sites; this is **not** an identity
mechanism for arbitrary public hosting. Do not accept an identity in an MCP
argument or browser JSON body. The private UI uses POST requests to
`/connect`, `/status`, `/disconnect` and requires exact same origin plus owner
identity. GET / serves the no-store UI behind the private gateway. Prevent
framing via CSP; render response text using textContent instead of HTML injection.

## Safe failures

- Do not log raw upstream response bodies, credentials, encrypted bundle, signed
  URLs or account payloads. PublicError is used for deliberately sanitized
  messages; other thrown values become generic failures.
- Do not retry authentication challenges, circumvent rate limits, or widen the
  TLS host allowlist to salvage an uncertain request.
- A timeout, offline flag or absence of a probe is not a safe-state indication.
  Do not recommend an automatic setting change in response to missing data.
- Keep the Traeger app and independent physical supervision active.
- If an account connection is not desired, use Disconnect and ensure status no
  longer configured. Do not assume disconnect means remote provider revocation.

## Security review checklist before any control feature

Re-evaluate every boundary in [CONTROL_ROADMAP.md](CONTROL_ROADMAP.md).
Do not add an arbitrary command pass-through, global control permission, tool
parameters containing account tokens, production credential fixtures or live
device requests in CI. Review all user-facing text for clarity about unofficial
upstream service, credential handling, no guarantees and physical supervision.
Document and test threat cases before any explicitly supervised hardware trial.

The connected dashboard adds same-origin authenticated POST routes /grills,
/snapshot, and /history. The grill ID must match the documented restricted
alphabet/length; snapshot revalidates it against the authenticated account
inventory. History remains owner-filtered. The route never takes an owner,
credential or arbitrary operation name from the browser. The UI constructs
elements and sets textContent; no HTML insertion of user/device strings, no
browser-local token persistence, and no automatic periodic polling. A failed live
read labels any earlier displayed values as not current.


The inline MCP App resource is static HTML. All telemetry arrives over the host
bridge from authenticated tools (not direct WiFIRE requests from the iframe).
The bridge accepts only messages whose source is the parent host, correlates
JSON-RPC replies, restricts callable data tool names, uses textContent for
device names/data and bounded timers; no credentials or signed URLs enter the
widget or its persistent selection state. Optional view-only log refresh stops
on hidden view or teardown and does not trigger device reads. User-requested
manual live refresh records only an observation. Host display-mode support
is separate from authorization or device safety.

## Optional outdoor weather privacy

Weather capture is disabled until an account owner enables it for an owned grill.
The preference endpoint uses gateway identity, same-origin POST for browser calls,
and server-side inventory validation. Store only rounded 0.1-degree coordinates
in the owner/grill configuration; transmit only the rounded coordinates and fixed
weather fields to a fixed HTTPS endpoint (no redirects, 3.5-second timeout).
Disabling removes that preference; historical samples retain only modeled
weather values and timestamps, not coordinates. No grill commands, tokens or
account metadata are sent to the weather service. Forecast output is advisory.

Supervised trial writes require the separately enabled runtime flag, exact immutable browser-approved proposal, fresh advancing device clock, atomic single-use claim, bounds and independent readback. No arbitrary control or automatic retries. See [supervised controls](SUPERVISED_CONTROLS.md).

## Error disclosure

Readable refusals use fixed sanitized messages; raw provider/DB error bodies,
credentials and secret values remain private. Client input changes invalidate
local consent, and failed requests require a status check before additional
control. These UI cues do not override any server-side authorization or safety gate.

Removing the recipe-target bounds does not relax any hardware bounds,
identity, expiry, native state or verification gates. The explicit owner-only
Authorize cook button is itself consent; server authorization remains exact and
owner scoped. The prepared response is tied to the new exact ID.
