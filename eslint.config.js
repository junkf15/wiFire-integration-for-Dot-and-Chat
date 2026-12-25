/**
 * ESLint flat configuration, consumed by npm run lint.
 * Inputs: tracked JavaScript and virtual embedded browser script.
 * Output: lint findings (non-zero exit on errors/warnings), not a code transformation.
 */
import js from "@eslint/js";
import globals from "globals";

export default [
    // Generated artifacts and installed dependencies are not handwritten source.
    { ignores: ["dist/**", "node_modules/**"] },
    // Apply recommended correctness rules to every JS module.
    js.configs.recommended,
    {
        // Worker and browser code have Web Platform globals, not Node-only globals.
        files: ["worker/**/*.js"],
        languageOptions: {
            globals: { ...globals.browser, ...globals.worker, ...globals.serviceworker },
        },
        rules: { "no-empty": ["error", { allowEmptyCatch: true }] },
    },
    {
        // Node-run scripts/tests have Node globals.
        files: ["scripts/**/*.mjs", "tests/**/*.mjs", "eslint.config.js"],
        languageOptions: { globals: globals.node },
    },
];
