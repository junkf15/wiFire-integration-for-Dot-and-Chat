# Human-readable source and Notepad++ guide

All maintained code is organized into named sections, indented consistently,
and commented at the function and logical-block level. Comments describe input
types, output types, side effects, failure conditions and why important
validation exists. Detailed explanations live in Markdown rather than repeating
every line's obvious syntax. Generated package-lock and previously applied SQL
migrations are not reformatted manually.

## Notepad++ / GitHub

Open the files with UTF-8 encoding and the matching language mode (JavaScript for
.js/.mjs, JSON for .json, YAML for .yml, Bash shell for .sh, Python for .py, SQL for
.sql, Markdown for .md). Select a Notepad++ theme with syntax colors, enable line
numbers and fold functions/sections as desired. Colors are supplied by the editor,
not stored as formatting in source files. GitHub automatically syntax-highlights
recognized extensions and fenced language blocks in Markdown.

The checked-in .editorconfig provides four-space indentation for handwritten
source, LF line endings, UTF-8 and final newline. Package-lock uses generated
two-space indentation; do not manually change its content. Keep Markdown
examples in language-tagged code fences.

## Where to begin

1. README.md for status and quickstart.
2. docs/ARCHITECTURE.md for data flow, component overview and design decisions.
3. worker/index.js for annotated runtime behavior.
4. MCP.md and mcp/tool-contract.json for agent interaction and response schemas.
5. docs/DATA_MODEL.md and docs/SECURITY.md for field mapping and trust boundaries.
6. docs/DEPLOYMENT.md and docs/TESTING.md for reproducibility and acceptance.
7. docs/CONTROL_ROADMAP.md for planned supervised device features.

When editing, preserve the distinction between documentation of current behavior
and proposals. Do not silently turn a commented plan into a real tool. Keep
source and contract updated in one PR; documentation parity tests detect drift.

## Guide and diagnostic copy

Keep field guidance in `worker/dashboard-help.js` synchronized with the server
constraints and [dashboard help](DASHBOARD_HELP.md). Use explicit safe messages
that identify the failed condition and what the owner can do. Never insert
provider payloads into HTML or enable an action merely to suppress an error.

Keep the help circle compact and keyboard/touch accessible. Food temperature
targets are cook-provided numeric values; never introduce USDA recipe limits
into UI attributes, MCP schema or server validation.
