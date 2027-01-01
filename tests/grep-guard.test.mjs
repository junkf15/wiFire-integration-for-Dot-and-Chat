/**
 * Offline regression tests. Inputs are synthetic fixtures; outputs are assertions.
 * No real Traeger access, account data or credential is used by this test file.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const root = resolve(".");
const guard = join(root, "scripts/check-source.sh");
const source = readFileSync(join(root, "worker/index.js"), "utf8");
const transport = readFileSync(join(root, "worker/control-transport.js"), "utf8");
const widget = readFileSync(join(root, "worker/chat-widget.js"), "utf8");
const manifest = readFileSync(join(root, ".openai/hosting.json"), "utf8");
/**
 * Materialize a temporary copy of the production source and public manifest.
 * @param {string} extra - Synthetic suspicious source snippet appended to fixture.
 * @param {string} manifestText - Optional replacement manifest fixture.
 * @returns {object} spawnSync result (exit status and captured stdout/stderr).
 * Temporary test files are removed even if the guard rejects them.
 */
function runFixture(extra, manifestText = manifest) {
    const dir = mkdtempSync(join(tmpdir(), "wifire-grep-"));
    try {
        mkdirSync(join(dir, "worker"));
        mkdirSync(join(dir, ".openai"));
        writeFileSync(join(dir, "worker/index.js"), source + "\n" + extra);
        writeFileSync(join(dir, "worker/chat-widget.js"), widget);
        writeFileSync(join(dir, "worker/control-transport.js"), transport);
        writeFileSync(join(dir, ".openai/hosting.json"), manifestText);
        return spawnSync("bash", [guard, dir], { encoding: "utf8" });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
// Purpose: Run the real grep script against a temporary copy of clean production sources; expect success.
test("grep gates accept only the narrow supervised transport", () => {
    assert.equal(runFixture("").status, 0);
});
// Purpose: For each injected fixture, expect the guard to fail and never echo the actual suspicious line.
for (const [name, bad] of [
    ["unapproved shutdown token", 'function fake(){return "17";}'],
    ["ignition token", 'function fake(){return "10";}'],
    ["command endpoint", 'fetch("/commands");'],
    ["TLS bypass", "const insecure={rejectUnauthorized:false};"],
    ["literal password", 'const auth={PASSWORD:"fixture-password"};'],
    ["single-quoted password", "const auth={PASSWORD:'fixture-password'};"],
    ["private deployment address", 'const url="https://fixture.private.chatgpt.site";'],
    ["private key marker", 'const key="-----BEGIN PRIVATE KEY-----";'],
]) {
    test("grep gate rejects " + name + " without echoing matching text", () => {
        const res = runFixture(bad);
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /FAIL:/);
        assert.ok(!res.stderr.includes(bad));
    });
}
// Purpose: Replace the public placeholder with a synthetic private project identifier; expect the grep gate to fail.
test("grep gate prevents real Site project ID from replacing public placeholder", () => {
    assert.notEqual(
        runFixture(
            "",
            manifest.replace("REPLACE_WITH_YOUR_PRIVATE_SITE_PROJECT_ID", "appgprj_fixture123"),
        ).status,
        0,
    );
});
