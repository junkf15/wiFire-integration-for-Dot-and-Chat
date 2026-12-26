/**
 * Verify the checked-in agent contract against the implementation without
 * touching a real Traeger. Inputs: actual offline tools/list and JSON examples.
 * Outputs: assertions for exact discovery parity and documented example shape.
 * The helper below checks the subset of JSON Schema used by this contract;
 * it is a documentation test, not a runtime input validator or a full validator.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker/index.js";

const contract = JSON.parse(
    readFileSync(new URL("../mcp/tool-contract.json", import.meta.url), "utf8"),
);

/**
 * Verify one documented example against the small subset of schema keywords
 * used in the contract. Inputs: schema, synthetic value, optional field path.
 * Output: nothing on success; readable assertion on mismatch.
 */
function checkShape(schema, value, path = "$") {
    if (schema.$ref) {
        const prefix = "#/$defs/";
        assert.ok(schema.$ref.startsWith(prefix), "Only local contract definitions are supported");
        const definition = contract.$defs[schema.$ref.slice(prefix.length)];
        assert.ok(definition, path + ": missing schema definition");
        return checkShape(definition, value, path);
    }

    // Validate scalar type and exact literal/enumeration constraints first.
    if (Object.hasOwn(schema, "const")) assert.deepEqual(value, schema.const, path);
    if (schema.enum) assert.ok(schema.enum.includes(value), path + ": enum mismatch");
    if (schema.type) {
        const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        assert.ok(
            types.includes(actual) || (types.includes("integer") && Number.isInteger(value)),
            path + ": type mismatch",
        );
    }

    // Validate recursive object and array shapes; check numeric bounds if relevant.
    if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const property of schema.required ?? [])
            assert.ok(Object.hasOwn(value, property), path + ": missing " + property);
        for (const [property, field] of Object.entries(value)) {
            if (schema.properties?.[property])
                checkShape(schema.properties[property], field, path + "." + property);
            else
                assert.notEqual(
                    schema.additionalProperties,
                    false,
                    path + ": unexpected " + property,
                );
        }
    }
    if (Array.isArray(value)) {
        if (schema.maxItems !== undefined) assert.ok(value.length <= schema.maxItems, path);
        if (schema.items)
            value.forEach((item, i) => checkShape(schema.items, item, path + "[" + i + "]"));
    }
    if (typeof value === "number") {
        if (schema.minimum !== undefined) assert.ok(value >= schema.minimum, path);
        if (schema.maximum !== undefined) assert.ok(value <= schema.maximum, path);
    }
    if (schema.format === "date-time")
        assert.ok(typeof value === "string" && Number.isFinite(Date.parse(value)), path);
}

test("documented MCP tool names, arguments and annotations exactly match discovery", async () => {
    // Build a synthetic local request, no owner or upstream credentials are needed to enumerate schema.
    const response = await worker.fetch(
        new Request("https://example.test/mcp", {
            method: "POST",
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        }),
        {},
    );
    const actual = (await response.json()).result.tools;
    // Omit documentation-only fields from comparison: discovery remains authoritative.
    // Output schema is documentation-only for legacy data tools; the render
    // tool advertises its output schema and UI metadata explicitly.
    const fields = ["name", "title", "description", "inputSchema", "annotations", "_meta"];
    const project = (tool) =>
        Object.fromEntries(
            fields.filter((key) => Object.hasOwn(tool, key)).map((key) => [key, tool[key]]),
        );
    const documented = contract.tools.map(project);
    assert.deepEqual(documented, actual.map(project));
    const ui = actual.find((tool) => tool.name === "open_cook_dashboard");
    assert.deepEqual(
        contract.tools.find((tool) => tool.name === ui.name).outputSchema,
        ui.outputSchema,
    );
});

test("every tool has a valid illustrative input and output, with no invented controls", () => {
    const names = contract.tools.map((tool) => tool.name);
    assert.deepEqual(names.sort(), [
        "apply_grill_adjustment",
        "configure_weather_capture",
        "connection_status",
        "get_cook_analysis",
        "get_cook_history",
        "get_cook_session",
        "get_grill_adjustment",
        "get_live_snapshot",
        "list_grills",
        "open_cook_dashboard",
        "prepare_cook_session",
        "prepare_grill_adjustment",
        "reconcile_grill_adjustment",
        "revoke_grill_adjustment",
        "set_cook_direction",
        "step_cook_session",
        "stop_cook_session",
    ]);
    for (const tool of contract.tools) {
        assert.ok(tool.sideEffects);
        assert.ok(tool.upstreamActivity);
        checkShape(tool.inputSchema, tool.exampleArguments, tool.name + ".arguments");
        checkShape(tool.outputSchema, tool.exampleDecodedResult, tool.name + ".result");
    }
    assert.ok(
        contract.unavailableOperations.every((operation) => !names.includes(operation.operation)),
    );
    assert.equal(contract.errorExample.isError, true);
});
