import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ESLint } from "eslint";
import { load } from "js-yaml";

// Validate the configuration files without treating YAML's 'on' as a YAML 1.1 boolean.
for (const path of ["package.json", "package-lock.json", ".openai/hosting.json"]) {
  const obj = JSON.parse(await readFile(path, "utf8"));
  assert.ok(obj && typeof obj === "object", path);
}
const workflow = load(await readFile(".github/workflows/ci.yml", "utf8"));
assert.ok(workflow.on?.pull_request !== undefined || Object.hasOwn(workflow.on, "pull_request"));
assert.equal(workflow.permissions.contents, "read");
assert.ok(workflow.jobs.checks.steps.length > 0);

// The page JS is embedded in a worker template literal; lint the actual script as browser JS too.
const worker = await readFile("worker/index.js", "utf8");
const match = worker.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(match, "Expected embedded connection-page script");
const eslint = new ESLint();
const results = await eslint.lintText(match[1], { filePath: "worker/inline-ui.js" });
const formatter = await eslint.loadFormatter("stylish");
const formatted = await formatter.format(results);
if (formatted) process.stdout.write(formatted);
if (results.some(result => result.errorCount || result.warningCount)) process.exitCode = 1;
console.log("JSON, workflow YAML and embedded browser JavaScript validated.");
