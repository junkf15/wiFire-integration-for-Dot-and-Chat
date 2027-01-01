# Supervised temperature, Super Smoke, Keep Warm and shutdown trials

**Status: implemented as an experimental, disabled-by-default one-shot
workflow; individual hardware acceptance is separate from offline tests.** The ordinary live-reading and
forecast integration remains usable regardless of trial enablement. No
remote ignition, generic command string, cooking program,
unattended control or safety monitoring is exposed.

## Manufacturer constraints and transport evidence

Traeger's [WiFIRE controller functions](https://support.traeger.com/hc/en-us/articles/4407213234843-WiFIRE-Controller-Functions)
describe 5°F setpoint increments and Keep Warm as a cook pause/holding mode,
normally 165°F and 180°F on some newer models. Turning Keep Warm off can resume
a previous cooking setpoint; confirm that setting independently. Do not treat
a chamber setting as verified food safety or use Keep Warm to cook raw food.
[Super Smoke](https://support.traeger.com/hc/en-us/articles/4407213220507-Super-Smoke)
works only on supported grills, within 165–225°F; other models may differ;
the supervised trial uses the manufacturer-documented 165–225°F band for Ironwood XL activation.
See [Grill Fires](https://support.traeger.com/hc/en-us/articles/4407213071387-Grill-Fires).
Keep native safety alerts and physical supervision active.

The source-informed API mapping is from the MIT upstream
[Traeger-WiFire](https://github.com/johnvoipguy/Traeger-WiFire/tree/8971c5b21864b4aca9b27d2f1c50c8fc01a161c4)
(`traeger.py`, `climate.py`, `switch.py`). Code isolates the fixed write endpoint
in `worker/control-transport.js` with an exact typed operation allowlist. The
vendor API is unofficial and may change. Mock transport tests confirm request
shape and both switch directions; they do not establish physical device support.
Keep all auth credentials and owner-specific IDs out of public source.

## Owner workflow and explicit gates

1. Connect account and verify actual readings in native app. The displayed
   Super Smoke and Keep Warm indicators are reported On/Off/Unknown from
   the timestamped observation; they are not optimistically toggled.
2. Runtime feature flag `WIFIRE_SUPERVISED_CONTROL=enabled` must **separately**
   be specifically authorized for a supervised real-hardware trial; absent,
   false or any other value refuses all writes. Merge/deployment approval is
   not approval to enable the trial. Existing live monitoring continues.
3. Select the account-owned grill. Confirm a connected probe for Keep Warm ON; standalone exact chamber temperature, Super Smoke on/off and Keep Warm OFF do not need a probe.
   Choose exactly one adjustment: temperature (Fahrenheit, 5°F increments),
   Super Smoke or Keep Warm (explicit on/off), or Start normal shutdown cycle. For Keep Warm OFF, the server derives the expected previous setpoint from corroborated grill state and displays it. Choose **Prepare exact adjustment**.
   This obtains fresh passive telemetry and creates a five-minute proposal;
   no physical command is sent. Prepare replaces any unconsumed prior
   proposal for that grill. If the state already matches, nothing is posted.
4. Verify the exact displayed proposal, native controller/app state, model
   feature support, grill condition, required probe (if any) and alerts. Stay physically onsite.
   For Keep Warm ON, food must be fully cooked or removed and holding/resume
   conditions must be safe; check the additional confirmation box for Keep Warm.
   For direct chamber temperature, Super Smoke, Keep Warm OFF or normal shutdown, click **Authorize this exact proposal** once to explicitly confirm onsite native checks and the displayed proposal. Only the authenticated same-origin
   browser route can approve. MCP agents may prepare/status/revoke, never
   approve themselves. Authorization is for one proposal, not a cook or
   standing grant.
5. Click **Apply authorized adjustment** or explicitly direct the agent to
   apply the exact approved proposal. An atomic single-use claim enforces
   expiry, concurrent action exclusion and two-minute minimum dwell for cooking changes. Normal shutdown is exempt only from dwell after a resolved prior attempt. It
   acquires a second fresh state *before* sending one request, refusing if
   native settings changed or state/clock/limits are not trustworthy.
6. Wait for independent passive read-back. Verified means the setting/flag
   matched in a later device timestamp; it is not continuous verification
   of physical temperature, safety or future behavior. Compare the native
   application/controller. If no matching read-back or network timeout,
   outcome is **uncertain**: no automatic retry. All further proposals
   blocked until owner checks native state onsite and acknowledges.
7. Revoke an unconsumed approval using the dashboard or tool. Once claimed,
   revocation cannot reverse a command already being processed. Native
   controller remains authoritative; use it to correct a setting or perform
   appropriate native shutdown. Disconnect cancels unconsumed proposals.

## Trial envelope for cooking-setting changes

- Manual Cook only; not starting, preheating, custom cooking, cooling or
  offline. Current source unit must be Fahrenheit. Require trustworthy
  epoch device clock near receipt, advancing between preparation/preflight
  and readback, trustworthy effective device/model limits and known switch flags.
- For Keep Warm ON and probe-guided sessions, the connected selected probe must report plausibly; standalone exact chamber temperature, Super Smoke and Keep Warm OFF do not require a probe. Connected chamber and
  setpoint must be available. Reject recognized positive fault indications,
  substantial chamber/setpoint discrepancy or known pellet level ≤15%.
  Absence of mapped fault indication is not proof that no faults exist.
- Ironwood XL setpoint envelope 165–500°F inside independently established model/device limits; direct
  temperature change exact owner-approved setpoint anywhere within that envelope, Keep Warm off. Automatic session steps remain limited to 10°F. No raising above
  or lowering below trial envelope. If Super Smoke is on, stay within
  165–225°F until explicitly disabled.
- Super Smoke may be enabled only in the documented Ironwood XL 165–225°F band with
  Keep Warm off and native model support independently confirmed.
- Keep Warm and Super Smoke cannot be intentionally combined. When resuming
  from Keep Warm, the requested native resume temperature must match known
  reported previous setpoint, a recent verified enable proposal's baseline, or corroborated contiguous actual cook history; it must fall within the trial/model bounds. Otherwise use native
  controller, not the experimental adapter.
- No actual grill write if source time/model limit evidence is absent; that is
  a deliberate safety refusal. An HTTP 2xx is merely acknowledgement.
- While Keep Warm is on, estimated cook completion is suppressed. A
  change in reported Super Smoke state resets the recent heating fit.

## Audit and acceptance

The additive migration `0002_control_plans.sql` creates owner/grill-scoped
single-action proposals, immutable requested operation/baseline, expiration,
status, attempt time and sanitized outcome. Active states are unique per
owner/grill; atomically claim before post. No token or command string stored.
Possible states: pending, approved, executing, verified, rejected (no post),
uncertain (possibly sent), cancelled, acknowledged. Expired pending/approved
plans are presented as expired and cannot execute. Historical data stays intact.

Unit tests use synthetic time, SQLite, injected readback and mock transport.
Test all directions and negative cases, concurrent requests, stale clock,
missing probe/limits, unauthorized access, expiry, revoked approval, native
override, minimum dwell, uncertain response and no retries. Browser fixture
tests assert indicators and same-origin control route. Live trial must be
separate from cooking a meal: operator onsite, native control manually
preheats, selects validated state and approves a small 5°F setpoint change;
compare readback and native controller. Then, only at manufacturer-permitted
temperatures and with no raw food relying on holding mode, explicitly
exercise each supported setting on/off in separate proposals. If any check
fails, disarm and use native controls. Leave runtime disabled after the
trial pending acceptance. Never test by changing an active meal without
specific owner authorization.

## Missing native limit fields: exact model corroboration

Some firmware returns zero or absent temperature metadata. This is not a
usable device limit. The adapter now keeps `reported_min_f` and
`reported_max_f` as actually reported and separately computes effective
`min_f`/`max_f`, recording `limit_source`, model name and manufacturer URL.
The initial reviewed profile is the exact Ironwood XL model:
[Traeger Ironwood XL specifications](https://www.traeger.com/pellet-grills/ironwood-xl)
document 165–500°F. An authenticated account inventory model name exactly
matching this catalog entry establishes identity. If the inventory omits
its model name, an onsite owner can confirm the exact Ironwood XL model for
one proposal using the native product/label; it never substitutes for a
different returned inventory name. No fuzzy matching, nickname match or
generic factory default.

Any positive native limits still intersect (can only narrow) the documented
range; contradictory, malformed, negative or conflicting model information
fails closed. The documented Ironwood XL 165–500°F direct envelope, 10°F maximum automatic session step,
5°F increments, active manual mode, advancing timestamps, a connected selected
probe when needed, runtime gate, exact browser authorization, atomic claim, dwell and
readback remain unchanged. This resolves missing/zero metadata without
asserting a nonexistent device-reported range. A model profile is not
evidence of successful physical write.

The one-shot browser uses a single exact authorization gesture for chamber temperature and Super Smoke, and a combined authorize-and-apply action is available. Keep Warm and uncertain outcome acknowledgement retain an explicit checkbox. A distinct bounded
cook authorization is in [cook sessions](COOK_SESSION.md); don't confuse
session approval with unlimited controller authority or real-time monitoring.

## Local error and help feedback

The private page and proposal widget show errors next to the related actions and
field-specific i disclosures. A disabled button explains its prerequisite; after
failed requests verify native state and check proposal status, never blindly
resend. See [dashboard troubleshooting](DASHBOARD_HELP.md).

### Slower device clock during live preflight

A fresh MQTT delivery may carry the previous device timestamp. The controller passively waits up to 65 seconds for a strictly newer, non-retained device frame before a write. It still checks freshness, native settings, authorization and expiry; a timeout or repeated timestamp fails closed without sending a command. The dwell interval is recorded at the actual submission attempt. The session surfaces the sanitized reason for a refusal rather than a generic error. This is not a command retry or an unattended control path.

Preflight uses short, independent passive MQTT subscriptions with six-second backoff, bounded by ten reads and a 65-second sample-acceptance window (an in-flight read may finish after the deadline, but that sample is rejected). A short-lived upstream socket no longer requires another owner approval; only the read path repeats. A newer valid device timestamp remains mandatory, and no command is retried. Authentication, subscription and unknown failures fail closed.

Exact direct chamber temperature changes require a single explicit onsite authorization for the displayed setpoint, not approval of incremental steps. The 165–500°F model range and intersected device limits remain; automatic cook checkpoints retain the bounded 10°F policy.

For a native-entered Keep Warm hold, the resume candidate uses the same grill’s recent observations: two agreeing distinct manual-cook controller timestamps before the hold with a valid contiguous transition and no gap over 10 minutes, within the last hour. This is corroboration, not continuous observation or certainty of the native resume setpoint. The owner reviews that candidate and native state before authorizing. If the observed resumed setpoint differs, do not send another command until independently reconciled. To set a different temperature after hold, first verify the Keep Warm OFF result, then prepare and authorize the exact direct target.

## Native normal shutdown trial

Traeger documents the app-initiated [normal shutdown cycle](https://support.traeger.com/hc/en-us/articles/4407213153563-How-to-Shut-Down-Your-Traeger-Pellet-Grill): the fan continues through cooldown. Leave the grill plugged in and verify cycle completion natively. Pinned upstream `traeger.py` maps the shutdown method to the fixed token 17, used only by the typed transport for `kind=shutdown,value=true`. No hard power switch, inversion, restart or ignition is exposed. The user must be onsite and approve the specific proposal in the private dashboard. The active mode must be Manual Cook and device telemetry recent and advancing, exact reviewed Ironwood XL model, no mapped fault. Shutdown does not require a probe, pellet level, cooking setpoint, or known switch flags: those are not needed to stop heating. An already cooling, shutdown, idle or sleeping grill receives no command (not proof of completed cooldown). A pending/active cook session must be stopped before a separate write. Atomic exclusion of unresolved or executing commands remains; no automatic retries. Only a fresh post-write Cool Down or Shutdown mode confirms that the cycle started or reached native shutdown; an HTTP acknowledgement or unavailable telemetry does not. Report mode in the sanitized audit. Offline fixture tests cover token, authorization, repeat prevention, absent probe, post-cook dwell, delayed verification and unknown state. Real hardware acceptance is not yet claimed.
