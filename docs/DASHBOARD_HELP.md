# Dashboard help and troubleshooting

Every editable dashboard field has a nearby compact circular **i** (16-pixel visible circle, larger touch area). Tap it on a
phone, or focus the disclosure with Tab and open with Enter/Space. It
opens ordinary readable text, not a hover-only tooltip. The widget has
the same help for the fields it exposes; cook activation remains on the
private dashboard. The disclosed ranges describe integration constraints,
not proof of food safety or supported limits for every Traeger model.

## Finite cook: inputs and constraints

| Entry | What to enter |
| --- | --- |
| Grill | One from your connected inventory |
| Confirmed model | Recognized account model, or Ironwood XL only if verified onsite |
| Mode | Probe guided or Timed recipe |
| Probe channel | Exact connected channel (1–100 characters), reading 32–250°F; required only in probe mode |
| Probe target | Any finite numeric °F target chosen by the cook; not a chamber setting |
| Timed recipe setpoint | 165–500°F, multiples of 5, within envelope and native limits |
| Finish | Future local date/time before rest |
| Authorization ends | Local date/time at or after finish, no more than six hours from now |
| Min/max | 165–500°F, multiples of 5, min ≤ max; include native current setpoint and timed recipe setpoint |
| Allow Super Smoke | Optional; separate hardware acceptance required, 165–225°F Ironwood XL range |
| Prefer Super Smoke | Only when Allow Super Smoke is checked |
| Allow Keep Warm | Optional; separate hardware acceptance and min 165°F; explicit independently verified holding/resume direction |
| Authorize cook | Review the displayed plan or enter your own settings; tap once while onsite |

Prepare makes a draft, not a physical change. The preview includes probe
or timed recipe, confirmed model, range, finish, expiry and switch
permissions. Editing inputs changes the primary button to Prepare & authorize cook.
That single explicit action prepares the exact owner-selected settings
and activates them if the runtime is enabled and live checks pass. A
saved draft populates the actual settings rather than unrelated defaults.
No food target range is enforced; USDA recommendations remain guidance. Stop prevents future automatic writes but does not shut down the
grill. The owner must be onsite. Independent thermometer verification and
native alerts remain required.

## What went wrong? What should I do?

Errors appear next to the cook/proposal actions (screen-reader alert) and
in the page status. A persistent readiness explanation tells you why a
button is disabled. Check current cook plan/proposal status to recover
after a failed request. Never blindly retry an uncertain adjustment.

| Visible issue | Remedy |
| --- | --- |
| Missing or invalid input | Open the nearby i; correct that exact field and prepare again |
| Current setpoint outside envelope | Check current native setpoint; use a safe range including it |
| Mode not Manual Cook / units not F | Start locally, verify native mode and units; never remote ignite |
| Unknown/stale device reading | Verify WiFIRE connection, check native controller, refresh live |
| Device limits unknown | Verify exact model; choose a supported fallback only if correct |
| Chamber far from setpoint, fault, or low pellets | Inspect and resolve onsite; allow stabilization and refresh |
| Probe unavailable | Verify exact channel/connection; intentionally prepare a timed plan if no probe |
| Unverified switch | Uncheck feature and preference, or arrange separate onsite hardware acceptance |
| Runtime disabled | Ask the integration owner to enable this particular finite cook or trial; refresh status. Code merge or draft preparation does not enable writes |
| Ready to authorize | Tap Authorize cook once; do not look for an additional checkbox |
| Inputs changed or authorization expired | Enter corrected values and authorize the new exact plan |
| Native settings changed | Use native app, prepare again; no silent override |
| Prior adjustment uncertain / in progress | Verify native state and status, reconcile or acknowledge only when appropriate; no resend |
| Network, sign-in, service error | Check connection/sign-in and current plan/proposal status; verify native state before attempting another write |
| Checkpoint paused / expired | Read its recorded reason; check native controller before authorizing a new cook |

The single-adjustment proposal needs a confirmed connected probe for Keep Warm ON, but not for standalone chamber temperature, Super Smoke or Keep Warm OFF. It requires a specific setpoint, 165–500°F in 5°F steps, or On/Off; Keep Warm OFF infers and displays a corroborated previous setpoint, or refuses if it is unknown. Five-minute proposal expiry and native state gates still
apply. Existing approvals cannot bypass the runtime or write restrictions.

History: blank end means now; 1–168 hours; inferred cook window; optional
32–300°F forecast target is display-only. Weather: both latitude
(−90 to 90) and longitude (−180 to 180) required to enable optional
modeled weather, rounded to 0.1°. Historical observations are never
presented as live readings.

## Implementation and verification

Shared static field guidance lives in `worker/dashboard-help.js`.
Server refusals are sanitized fixed-text reasons with a remedy, never
raw provider exceptions or credentials. Browser transport and parse
failures get a recovery message. No schema or database migration is
required. Mock browser tests exercise the actual embedded script and
server tests exercise finite-cook validation with synthetic samples;
they do not prove real-device control or a particular phone host.

Choose **Start normal shutdown cycle** under supervised adjustment. Probe, temperature and switch fields are disabled; review the exact proposal and authorize once while onsite. A native Cool Down or Shutdown indication verifies the command, not that the grill is cool. Keep power connected and check the controller until the native cycle completes.

A timed cook can include optional staged setpoints prepared from the chat recipe. The complete stage schedule and next eligible checkpoint appear in the exact plan preview. One active session allows in-range conversation directions and resume-plan with no additional browser approvals, but does not itself start a cloud schedule. A first confirmed no-post passive timestamp failure defers one checkpoint; repeated failure pauses.

### Accessing authorization directly from CookIQ

The private dashboard is account-wide, not restricted to the originating chat.
An authenticated tool response provides a browser URL; the approval URL opens
the correct panel. On opening, the page reads the current saved authorization
before loading history, so a history failure does not prevent the owner from
reviewing a valid proposal. The owner must review the exact current plan before
clicking the authorization button; opening a link never initiates a physical
write. If the old proposal has expired, prepare a new exact one rather than
attempting to apply it. The in-chat widget also provides a private dashboard
link; when host navigation is unavailable, use the URL printed in chat.
