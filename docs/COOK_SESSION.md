# Finite supervised cook sessions

The user should not have to approve every small temperature adjustment. This
feature introduces one authorization for a specific cook, plus slow cloud
checkpoints and explicit owner directions within that envelope.

**Status:** code/fixture validated; no actual automatic cook has been accepted.
The earlier exact temperature trial was physically confirmed with delayed
read-back. Individual Super Smoke OFF and Keep Warm OFF hardware behavior has been verified; full two-direction capability and automatic cook remain separate acceptance items. Session control is
disabled unless separately enabled. No remote ignition, shutdown, raw control
command, indefinite permission, unattended heating, or emergency safety logic.

## Choose a plan and authorize once

1. Owner or agent prepares a draft with known account grill, exact model if
   inventory lacks it, cook mode, target/recipe, expected finish timestamp
   **before resting**, expiry (maximum six hours), and permitted chamber
   minimum/maximum in 5°F steps, restricted to 165–350°F and actual effective
   device/manufacturer limits. For serving at 6:30 after a 20-minute rest,
   use 6:10 as the target cooking-completion time.
2. If a confirmed connected meat probe is present, use **Probe guided** mode.
   The owner confirms the channel and chooses any finite numeric internal
   target in °F. USDA recommendations are advisory; the software does not
   enforce a food-temperature range or substitute another target. A loss of that approved probe mid-cook pauses
   control; it does **not** silently switch into timed mode.
3. If no probe is present, choose **Timed recipe**. The assistant proposes the
   chamber setpoint from stated food, cut, mass, method and time available;
   the owner approves it as the recipe setpoint. The tool does not require
   a probe or fabricate a core reading. End time estimates are not food
   temperatures: check an independent thermometer before serving. A given
   chamber setpoint cannot guarantee a particular finish or doneness.
4. Owner authorizes the exact finite plan **once** using Authorize cook.
   An edited or new form can be prepared and authorized in one click. The
   button itself is the explicit onsite authorization, not another checkbox.
   The owner remains onsite, but need not monitor the phone or approve every
   step. The separate runtime flag `WIFIRE_SESSION_CONTROL=enabled`
   must have been expressly approved; source merge is not runtime consent.
   Private browser activation is not an agent tool. Stop any time.
5. A scheduled cloud checker may invoke `step_cook_session` independent of
   the browser/native app being open. Use the account's supported cadence
   (e.g. 15 minutes), finite expiry, and notify only meaningful actions or
   problems. There is no reliable continuous scheduler in this Worker.
   Native grill controller remains the fast local safety and temperature
   loop; the assistant is not a fire/safety monitoring system. If no schedule
   is actually running, the prepared/active session does not self-execute.
6. The owner may give further exact directions in chat during the active
   session. `set_cook_direction` queues one specific bounded setpoint or
   permitted switch action; a temperature or smoke preference remains active until replaced or resume_plan:true; the next eligible checkpoint claims it. It never
   bypasses the approved range, step, dwell, time, verification or fault rules.
   Stop and create a new authorization if materially changing the envelope.
7. Revoke the session to stop future adjustments. Native physical controls
   override software; use manufacturer-native shutdown for the grill, or separately prepare and approve the normal shutdown one-shot after revoking the active cook session. No session can initiate shutdown.
   Stopping a cook session does not shut down or reverse an in-flight action.

## Deterministic controller

Each slow checkpoint acquires an atomic owner/grill/session claim (at least
10 minutes apart to accommodate 15-minute scheduling jitter; gap exceeding
40 minutes pauses). Read actual fresh advancing device clock, active Manual
Cook, known F units, native/model-supported bounds, actual chamber, valid
reported switches, no known fault, and owner-approved probe if applicable.
Low known pellets (≤15%), major chamber discrepancy, changed native setpoint
or switch state, unknown telemetry/connection or expired scope stop writes.
No background job may catch up with stacked writes after missed checkpoints.

Probe mode uses the same validated conditional warming fit as the dashboard.
If predicted target time is outside a ±15-minute deadband and sufficient data
exist, solve the first-order model for the constant chamber temperature that
would reach the target at the remaining time:

```text
T_chamber = (T_target − T_meat × exp(−k × remaining_hours))
             / (1 − exp(−k × remaining_hours))
```

Round to 5°F; constrain to owner and manufacturer limits and at most 10°F
per slow checkpoint. Refit from actual measured chamber during stable
setpoint, suppress after mode/setpoint change until enough fresh data.
No model means no probe-driven temperature change. Timed mode aims for
the explicitly authorized recipe chamber setpoint or currently applicable timed stage, subject to the same
bounded step and current state, without calculating a fictional meat ETA.
At a reached probe target or elapsed scheduled finish, stop new automatic
heating changes and remind owner to independently verify food.

**Super Smoke** can be a preferred flavor setting only if the owner explicitly
permits it *and* separate on/off hardware trials have been verified
(`WIFIRE_VERIFIED_SUPER_SMOKE=yes` after explicit acceptance). It may turn
on/off within 185–225°F and the approved range, never combined with Keep Warm.
If moving out of smoke range, first turn it off only if allowed; the next
checkpoint can adjust temperature. **Keep Warm** requires independently
verified hardware acceptance (`WIFIRE_VERIFIED_KEEP_WARM=yes`), explicit
session permission, and a direct owner holding/resume direction. Hold requires
confirming food is already fully cooked or removed using native/independent
thermometer. Resume requires known rated and authorized native temperature;
do not substitute holding for cooking. Automated "target reached" alone is
not permission to enable Keep Warm.

## Write and delayed read-back

The session service internally supplies the verified session authority to the
same typed adjustment service as one-shot control. The user cannot create
an approved session plan through MCP; server checks active owner session,
expiry, unchanged expected native state, range, direction and switch
permissions again immediately before physical post. Browser-only session
activation is the one authorization. An external tool cannot apply a
session-owned proposal or impersonate internal session authority. Direct
one-shot proposals are blocked while an active session exists.

The first real 275→285°F trial illustrated that acknowledgement is not
confirmation, and fresh telemetry may take longer than the first read-back.
Record acknowledged transport and actual preflight state separately. A
subsequent read-only reconcile may mark delayed read-back verified if actual
advancing device state independently matches; no resend. Unknown transport
or mismatched read-back pauses; use native app before further changes.
After a reconciled pending session action, no new command that checkpoint.
One-shot UI combines the previous three acknowledgements into one explicit
checkbox, with an optional authorize-and-apply button.

## Validation / rollout

Additive migration 0003 stores owner/grill/session, immutable approved spec,
status, expected native settings, optional direction, atomic checkpoint time
and last outcome; prior action audit retains command attempts. Tests use
ephemeral SQLite and injected transport, including timed no-probe, stable
forecast, owner browser activation, invalid/expired session, per-step clamp,
probe loss, native override, missed checkpoints, unverified switch rejection,
concurrent requests, uncertain transport/no retry and manual plan isolation.
Neither mocks nor an HTTP acknowledgement prove automatic hardware behavior.
Run actual temperature-only controller trial separately with owner onsite,
verify cloud scheduler cadence and independent read-back; separately exercise
native switches before enabling their acceptance flags.

## Planning and authorization feedback

The private dashboard exposes a local alert, exact immutable preview (including
model, probe, switch permissions), and a readiness message for disabled buttons.
Use the adjacent i disclosures for field ranges. Editing plan inputs invalidates
the displayed draft; the primary button prepares and authorizes the new
exact plan in one click. A failed request causes a fresh status check on the
next explicit authorization rather than an extra checkbox. Failed actions require checking current status and
native state before authorizing or stepping. See [dashboard troubleshooting](DASHBOARD_HELP.md).

The initial checkpoint may wait passively for a newer controller timestamp (up to 65 seconds); no device command is retried. A preflight failure proven to precede any command permits one new fresh calculation on the next scheduled checkpoint; a second such failure or any other preflight rejection pauses the session and displays the underlying sanitized reason. A timed short cook may not accommodate the conservative checkpoint interval or temperature steps; use native controls for any faster adjustment outside that envelope.

Preflight uses short, independent passive MQTT subscriptions with six-second backoff, bounded by ten reads and a 65-second sample-acceptance window (an in-flight read may finish after the deadline, but that sample is rejected). A short-lived upstream socket no longer requires another owner approval; only the read path repeats. A newer valid device timestamp remains mandatory, and no command is retried. Authentication, subscription and unknown failures fail closed.


## Full-cook operational workflow (release candidate)

The conversation can capture food, cut/weight, desired finish and rest,
preferred smoke flavor, probe availability, weather, and the safe chamber
range. The assistant uses these details to draft the exact finite plan.
The owner opens the private dashboard once and selects Authorize cook.
This is the only browser approval for the cook; no additional approval is
required for ordinary temperature adjustments within its envelope.
Conversation directions do not impersonate browser authorization. A
connected on-site user can stop the session through conversation or the
dashboard at any time. Do not schedule a physical-control checkpoint before
the owner has activated the specific plan and confirmed onsite supervision.

### Timed recipes without probes

A timed recipe may supply a base setpoint and up to eight optional
`timed_stages`, each an absolute ISO timestamp `start_at` and an authorized
`setpoint_f` (5°F increments in the approved chamber range). These are
included in the one immutable plan preview; no individual stage approval.
Stage timestamps must be strictly increasing, later than draft creation and
before desired completion. At each eligible checkpoint, use the current
stage's setpoint, not every missed stage. For example:

```json
{
  "grill_id": "example-grill",
  "mode": "timed",
  "timed_setpoint_f": 225,
  "timed_stages": [
    {"start_at": "2027-01-02T19:00:00Z", "setpoint_f": 245}
  ],
  "finish_at": "2027-01-02T20:30:00Z",
  "expires_at": "2027-01-02T20:40:00Z",
  "min_f": 180,
  "max_f": 300,
  "allow_smoke": false,
  "allow_warm": false,
  "prefer_smoke": false,
  "confirmed_model": "Ironwood XL"
}
```

Illustrative only; use actual start/finish and owner-approved recipe.
Timed stage transitions are not instant, and the 10°F step is retained.
No probe means no measured doneness or inferred internal temperature.
Use the native app/thermometer to independently verify the food.

### Conversation directions during the cook

A user-approved exact temperature direction is sticky, not cleared merely
because the requested temperature is reached. This avoids silently
returning to a prior recipe temperature. A smoke preference also persists
while compatible, constrained by its separately accepted hardware flag.
A new direction replaces the previous direction; `resume_plan:true`
clears it and continues the originally approved recipe/forecast. Keep Warm
requires independent food verification and capability acceptance, and is
not implicitly started at the deadline. A direction cannot extend finish
or authorization; at target or finish the controller stops future heating
changes. A late preflight confirms the target and finish again before any
command. Native shutdown remains a separately authorized one-shot.
A direction arriving during a prior verified device response is not erased
by that response.

### Timer and cloud scheduling

Start the first eligible checkpoint after confirming the actual active
session ID and the onsite owner. Arrange a finite 15-minute cloud task
bound to that ID and the approved expiry; the session status provides
`next_checkpoint_at` as the earliest eligible instant, not a guarantee
that a task has been registered. Read session/telemetry first, never start
or run a checkpoint outside the owner's current onsite permission, do not
keep heating unattended, and stop future calls if the owner leaves, the
session pauses, expires, completes, or is replaced. Do not spawn a
long-running continuous job claiming safety supervision. The native
controller retains actual temperature regulation and alerts. If the
scheduler misses >40 minutes, no catch-up writes: pause. A connection
failure means no blind action. If an attempt was definitely rejected
before any device post because passive preflight could not get a newer
timestamp, compute anew on the next checkpoint only once; unresolved
post outcomes remain uncertain and must reconcile read-only or pause.
No retries of physical writes.

### Tomorrow's live acceptance checklist

| ID | Check | Pass criteria |
| --- | --- | --- |
| LC-01 | Private connection + actual model | Fresh Manual Cook telemetry agrees with native Ironwood XL; no ignition from assistant. |
| LC-02 | Conversation-to-draft | Recipe, finish, range and optional stages shown exactly; no probe required in timed mode. |
| LC-03 | One-time onsite authorization | Owner taps Authorize once; active exact session ID confirmed; no physical command merely from preparing. |
| LC-04 | First checkpoint | Fresh advancing device state, one 5–10°F adjustment if called for; actual readback and native display agree. |
| LC-05 | App closed, bounded schedule | Confirm finite cloud schedule runs under same onsite session, no repeated browser authorization; record actual run times and independently verified readings. |
| LC-06 | Timed stage / probe forecast | Stage changes only when due; probe-based adjustments require reliable fit. No fabricated internal temperature. |
| LC-07 | Chat direction / resume | Exact in-envelope request persists after reaching target; resume_plan restores original policy; no extra browser tap. |
| LC-08 | Read-back and cancellation | No retry when write acknowledgement lacks a matching fresh state; stop and native override stop later writes. |
| LC-09 | Finish | Deadline or selected probe target ends new heating changes; confirm completion independently. |
| LC-10 | Orderly shutdown | Separate explicit onsite owner-approved shutdown command, independent Cool Down/Shutdown mode; check fan/cycle interval natively. |
| LC-11 | Safety boundaries | Unit/fixture negative tests for expired/disabled/missing/unknown state, lost probe, concurrent calls, model bounds, unauthorized account, no ignition. Do not create hazardous conditions to test these on hardware. |

All CI and mock acceptance results are distinct from actual hardware
acceptance. Record each live result only when both telemetry and native
state substantiate it. Do not restart the grill solely for testing.
