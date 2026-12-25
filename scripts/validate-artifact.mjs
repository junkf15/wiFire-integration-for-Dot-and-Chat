/**
 * Validate the actual generated Worker entry point, rather than only checking source.
 * Inputs: dist/server/index.js and dist/.openai/hosting.json produced by build.sh.
 * Output: success text or a failing assertion/parse error. No HTTP requests are made.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Resolve from this module so validation does not depend on the caller’s working directory.
const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const workerPath = resolve(projectRoot, "dist/server/index.js");
const manifestPath = resolve(projectRoot, "dist/.openai/hosting.json");

// Read both artifact components and parse the hosting manifest.
const [source, manifest] = await Promise.all([
    readFile(workerPath, "utf8"),
    readFile(manifestPath, "utf8"),
]);
JSON.parse(manifest);

// A data URL forces ESM parsing even though the generated output has no package.json.
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const workerModule = await import(moduleUrl);
assert.equal(
    typeof workerModule.default?.fetch,
    "function",
    `${pathToFileURL(workerPath)} must export default.fetch`,
);

console.log("Artifact is valid ESM and exports default.fetch");
