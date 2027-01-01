/**
 * Static, shared field reference for the private dashboard and the MCP widget.
 * Input: a known field key. Output: a keyboard/touch-operable information
 * disclosure. Only literal developer-authored strings enter HTML here.
 * These are integration limits, not a recipe or a device safety guarantee.
 */
const fields = {
    grill: ["Grill", "Select a grill from your own connected account. If none appears, reconnect your Traeger account."],
    model: ["Confirmed model", "Use the account model when recognized. Select Ironwood XL only if that is the exact model you verified on the native controller; other unknown models cannot use the fallback."],
    mode: ["Cook mode", "Probe guided uses a confirmed connected meat probe and target. Timed recipe uses an approved chamber setpoint without a probe; elapsed time does not prove doneness."],
    probe: ["Probe channel", "Required in probe mode and for standalone Keep Warm ON; not for standalone temperature, Super Smoke Keep Warm OFF or shutdown. Enter the exact channel shown in the probe cards, such as p0 or p1 (1–100 characters). It must be connected and read 32–250°F. Timed mode does not require one."],
    target: ["Probe target", "Enter your chosen internal food temperature in °F. USDA guidelines are advisory, not a software restriction. Not a chamber setting."],
    timed: ["Recipe setpoint", "165–500°F in 5°F steps, within the allowed minimum and maximum and effective model limits. Used only in timed mode."],
    stages: ["Timed recipe stages", "Optional; up to eight ordered start_at timestamps before finish, each setpoint_f in 5°F steps within the approved range. Normally prepared from the chat recipe; leave blank for a constant setpoint."],
    finish: ["Desired completion", "Required future date and time in your browser's local timezone. Enter the desired end of heating, before resting, not the serving time."],
    expiry: ["Authorization ends", "Required local date/time, at or after finish and no more than 6 hours from now. Expiry stops future adjustments, not the grill."],
    min: ["Allowed minimum", "165–500°F in 5°F steps; no higher than maximum. Include the current native setpoint and recipe setpoint if timed. Keep Warm permission requires 165°F minimum."],
    max: ["Allowed maximum", "165–500°F in 5°F steps; no lower than minimum. Include the current native setpoint and recipe setpoint if timed. Effective device/model limits may be narrower."],
    smoke: ["Allow Super Smoke", "Optional. Off unless you explicitly permit it and separate hardware acceptance is verified. Documented Ironwood XL band 165–225°F; Keep Warm must be off."],
    preferSmoke: ["Prefer Super Smoke", "Optional; requires Allow Super Smoke. The controller prefers it only when the authorized temperature and native settings permit it."],
    warm: ["Allow Keep Warm", "Optional; requires minimum 165°F and separately verified hardware acceptance. Holding requires a direct owner direction after independently verifying cooked food; never a substitute for cooking."],
    consent: ["Cook authorization", "Review the exact prepared plan, including model, probe or recipe, range, times and switch permissions. Tap Authorize once while onsite with native alerts active. A new or edited form is prepared and authorized in the same action."],
    kind: ["Adjustment", "Temperature, Super Smoke, Keep Warm or Start normal shutdown cycle (not power-off). A single proposal is local; no physical write until exact owner approval and enabled trial."],
    temp: ["Setpoint or resume temperature", "165–500°F in 5°F steps within effective model limits; a direct exact owner-approved setpoint may span that range. Automatic cook checkpoints retain their 10°F limit. Keep Warm OFF recovers the observed prior setpoint and shows it in the proposal for approval."],
    toggle: ["Switch state", "On or Off for Super Smoke or Keep Warm only. Super Smoke ON requires 165–225°F and Keep Warm off. Keep Warm requires Super Smoke off and independently verified cooked/removed food."],
    confirm: ["Single adjustment confirmation", "Tap Authorize for exact chamber temperature, Super Smoke Keep Warm OFF or normal shutdown after verifying native controller, model, settings and alerts onsite. Check the box for Keep Warm ON or uncertain outcomes. For shutdown leave the grill powered until its native cooldown finishes. A proposal expires after 5 minutes; verify the result before another write."],
    historyEnd: ["History end", "Optional local date/time. Blank means now; earlier dates show historical samples, not live telemetry."],
    historyHours: ["History hours", "Whole hours from 1 to 168; up to 600 stored samples are returned."],
    cookWindow: ["Cook window", "Select an inferred recorded cook from the chosen history interval. No cook appears until usable active readings exist."],
    forecast: ["Forecast target", "Optional 32–300°F display-only target. Blank uses reported probe targets. It cannot change the grill or establish safe doneness."],
    latitude: ["Latitude", "Optional weather capture requires both decimal coordinates: latitude −90 to 90 degrees. Rounded to 0.1° before storage; only coarse coordinates are shared for modeled weather."],
    longitude: ["Longitude", "Optional weather capture requires both decimal coordinates: longitude −180 to 180 degrees. Rounded to 0.1° before storage."],
    email: ["Traeger email", "Enter your Traeger account email (up to 254 characters). Only use this private account connection form."],
    password: ["Traeger password", "Enter your Traeger password (up to 1024 characters). It is not stored; accounts requiring MFA are not supported."],
};

/** Render a native disclosure next to its associated field (no JavaScript or hover required). */
export function fieldHelp(key) {
    const [label, description] = fields[key];
    return '<details class="field-help"><summary aria-label="Help: ' + label + '">i</summary><p>' + description + '</p></details>';
}

/** Shared responsive styles: usable with touch, keyboard, light/dark themes and screen readers. */
export const HELP_CSS = `
    .field-help { display:inline-block; vertical-align:middle; margin:0 0 0 3px; max-width:calc(100% - 6px); }
    /* Small visible circle, larger click area without a large visual border. */
    .field-help summary { display:inline-grid; position:relative; place-items:center; width:24px; height:24px; cursor:pointer; list-style:none; color:inherit; font-weight:600; font-size:11px; }
    .field-help summary::before { content:""; position:absolute; width:16px; height:16px; border:1px solid currentColor; border-radius:50%; opacity:.65; pointer-events:none; }
    .field-help summary::after { content:""; position:absolute; inset:-4px; }
    label:has(+ .field-help) { display:inline; }
    .field-help + input:not([type="checkbox"]), .field-help + select { display:block; }
    .field-help summary::-webkit-details-marker { display:none; }
    .field-help summary:focus-visible { outline:3px solid #bc6a36; outline-offset:2px; }
    .field-help p { max-width:44rem; margin:4px 0 8px; font-size:.9rem; font-weight:400; line-height:1.45; }
    .field-help[open] { display:block; }
    .action-error { border-left:4px solid #b34430; padding:10px; font-weight:600; overflow-wrap:anywhere; white-space:pre-wrap; }
    .action-error:empty { display:none; }
`;
