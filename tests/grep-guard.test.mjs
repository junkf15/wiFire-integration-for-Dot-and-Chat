import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const root = resolve(".");
const guard = join(root, "scripts/check-source.sh");
const source = readFileSync(join(root, "worker/index.js"), "utf8");
const manifest = readFileSync(join(root, ".openai/hosting.json"), "utf8");
function runFixture(extra, manifestText=manifest) {
  const dir = mkdtempSync(join(tmpdir(), "wifire-grep-"));
  try {
    mkdirSync(join(dir, "worker"));
    mkdirSync(join(dir, ".openai"));
    writeFileSync(join(dir, "worker/index.js"), source + "\n" + extra);
    writeFileSync(join(dir, ".openai/hosting.json"), manifestText);
    return spawnSync("bash", [guard, dir], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("grep gates accept current read-only source", () => {
  assert.equal(runFixture("").status, 0);
});
for (const [name, bad] of [
  ["command endpoint", 'fetch("/commands");'],
  ["TLS bypass", 'const insecure={rejectUnauthorized:false};'],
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
test("grep gate prevents real Site project ID from replacing public placeholder", () => {
  assert.notEqual(runFixture("", manifest.replace("REPLACE_WITH_YOUR_PRIVATE_SITE_PROJECT_ID", "appgprj_fixture123")).status, 0);
});
