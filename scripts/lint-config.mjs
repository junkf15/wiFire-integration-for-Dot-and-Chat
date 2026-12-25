/**
 * Cross-language configuration and embedded-UI lint.
 * Reads the repository JSON, workflow YAML and actual browser JavaScript.
 * Output: diagnostics and a nonzero process exit on schema/parser/lint failure.
 * No network or real grill is touched.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ESLint } from "eslint";
import { load } from "js-yaml";
import worker from "../worker/index.js";
import { WIDGET_HTML } from "../worker/chat-widget.js";

// Validate the configuration files without treating YAML's 'on' as a YAML 1.1 boolean.
for (const path of ["package.json", "package-lock.json", ".openai/hosting.json"]) {
    const obj = JSON.parse(await readFile(path, "utf8"));
    assert.ok(obj && typeof obj === "object", path);
}
// Verify both YAML syntax and high-value workflow invariants.
const workflow = load(await readFile(".github/workflows/ci.yml", "utf8"));
assert.ok(workflow.on?.pull_request !== undefined || Object.hasOwn(workflow.on, "pull_request"));
assert.equal(workflow.permissions.contents, "read");
assert.ok(workflow.jobs.checks.steps.length > 0);

// The page JS is embedded in a worker template literal; lint the actual script as browser JS too.
// Both the private webpage and the MCP App resource include a script literal.
// Lint each actual embedded script with the browser/Worker ESLint globals.
const eslint = new ESLint();
for (const [path,source] of [["worker/index.js",await (await worker.fetch(new Request("https://example.invalid/"),{})).text()],["worker/chat-widget.js",WIDGET_HTML]]) {
    const match = source.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, "Expected embedded browser script in " + path);
    const results = await eslint.lintText(match[1], { filePath: "worker/inline-ui.js" });
    const formatter = await eslint.loadFormatter("stylish");
    const formatted = await formatter.format(results);
    if (formatted) process.stdout.write(formatted);
    if (results.some((result) => result.errorCount || result.warningCount)) process.exitCode = 1;
}
console.log("JSON, workflow YAML and embedded browser JavaScript validated.");
