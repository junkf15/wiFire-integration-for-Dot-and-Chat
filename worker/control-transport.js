/**
 * Narrow, experimental Traeger write adapter, adapted from the MIT upstream
 * traeger.py/switch.py (pinned commit documented in README and LICENSE).
 * No generic token or URL is accepted from clients. Only these four explicit
 * settings may be requested. The caller must already hold a single-use,
 * owner-approved proposal and a fresh verified state. An HTTP response is NOT
 * evidence of a changed grill. Never retry an ambiguous write.
 */
const COMMAND_ORIGIN = "https://mobile-iot-api.iot.traegergrills.io";

/**
 * Convert a typed, validated operation into its only supported token.
 * Inputs: literal operation and value (Fahrenheit integer or boolean).
 * Output: upstream token; throws on anything else, including ignition,
 * timer, arbitrary string, MQTT refresh or custom program.
 */
export function encodeAdjustment(kind, value) {
    if (kind === "temperature" && Number.isInteger(value) && value >= 165 &&
        value <= 500 && value % 5 === 0) return "11," + value;
    if (kind === "super_smoke" && typeof value === "boolean") return value ? "20" : "21";
    if (kind === "keep_warm" && typeof value === "boolean") return value ? "18" : "19";
    // Native orderly cooldown only; false never restarts or cancels shutdown.
    if (kind === "shutdown" && value === true) return "17";
    throw new Error("Unsupported supervised adjustment.");
}

/**
 * Submit exactly one HTTPS request, with fixed endpoint and no redirect.
 * Inputs: inventory-verified identifier, private bearer, typed proposal,
 * injectable transport. Output: true only if HTTP acknowledgement received.
 * Throw generic error on ambiguous failure; don't expose provider body/token.
 */
export async function submitAdjustment(grillId, token, kind, value, fetcher = fetch) {
    if (typeof grillId !== "string" || !/^[\w.-]{1,128}$/.test(grillId) ||
        typeof token !== "string" || !token) throw new Error("Invalid private transport context.");
    const command = encodeAdjustment(kind, value);
    const response = await fetcher(COMMAND_ORIGIN + "/things/" + encodeURIComponent(grillId) + "/commands", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ command }),
        redirect: "error",
        signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) throw new Error("Traeger did not acknowledge the adjustment.");
    return true;
}
