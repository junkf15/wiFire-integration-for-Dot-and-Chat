# Live acceptance and next-cook checklist

Do not publish private account IDs, grill names, telemetry or recipe details in
this public repository. The following acceptance record describes capabilities,
not a private cook log.

## What the initial in-use trial established

| Function | Evidence | Status |
| --- | --- | --- |
| Private sign-in and authenticated inventory | Owner connected; matched physical grill | Accepted on tested account |
| Passive telemetry and history | Owner matched live readings in native app; successive samples persisted | Accepted on tested grill |
| Additional probe | After physical probe connection was corrected, live readings recovered | Accepted for observed channels; placement still operator's responsibility |
| Chamber adjustment | One explicitly approved small temperature change; owner confirmed and delayed independent telemetry matched | One physical write accepted |
| Basic dashboard | Owner opened private dashboard and gave usability feedback | Working on tested phone; host-specific inline persistence not verified |
| Finite cook authorization | Draft creation, runtime enablement and UI changes tested; no active session executed | Hardware acceptance pending |
| High-temperature sear | Owner's requested setpoint exceeded the old conservative 350°F cap; no command was sent | New exact one-shot pathway fixture-tested; hardware pending |
| Super Smoke / Keep Warm | Telemetry indicators reported; no physical switch trial | Hardware pending |
| Weather and forecast | Conditional forecast uses sampled readings; no weather or independent end-of-cook validation captured | Partial; not a validated readiness forecast |

## Before the next cook

1. Review and merge the change; run CI. Deploy the exact reviewed revision to
   the existing owner-private Site. Preserve encrypted connection and history.
2. Use native controls to begin the cook onsite. Verify the model, native
   alarms, current state, fuel and fresh probe readings (if present).
3. Read the dashboard and compare with native readings. If testing a specific
   setting, enable only its reviewed trial flag for the finite onsite test.
4. Test a small exact adjustment first. Confirm actual readback, not just API
   acknowledgment; exercise native override, expiry and stop/revoke.
5. Try each planned switch direction separately when supported and appropriate;
   do not enable automatic switch changes before verified acceptance.
6. Validate single-click session authorization, a live checkpoint, manual
   override and stop. Test timed mode separately and never assert doneness
   based only on elapsed time. Checkpoint scheduling is not real-time control.
7. If searing is desired, stop the automatic session first. Prepare a separate
   exact owner-approved setpoint above 350°F within the verified model/native
   limit; verify stable manual state, known fuel, connected probe and both
   flags off. Confirm observed setpoint once; never retry an uncertain change.
   Monitor onsite with native controls and use native controls to end searing.
8. End the session when cooking ends. Disarm runtime trial flags; confirm
   connection and retained measurements. Native shutdown remains separate.

No fixture or CI result substitutes for actual hardware acceptance. Preserve
the ownership boundary, existing history, failure reasons and exact command
audit; keep private cook metadata out of the public source.
