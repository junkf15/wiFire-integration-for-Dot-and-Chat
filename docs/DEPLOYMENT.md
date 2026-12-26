# Build, private deployment and reproducibility

This public repository is the source of truth. The owner's actual private
ChatGPT Sites deployment has different environment identity and secrets.
Never commit those values. Do not publish unmerged changes or create an
additional deployment for the same intended app unless explicitly authorized.

## Local setup

Prerequisites: Node.js 22 LTS (recent patch supporting ESLint 10), npm, Bash
(Git Bash or WSL on Windows), Python 3 for SQLite/AST checks. Production code
has no npm runtime dependency. Lint and esbuild dependencies are development-only and locked.

```sh
git clone https://github.com/junkf15/wiFire-integration-for-Dot-and-Chat.git
cd wiFire-integration-for-Dot-and-Chat
npm ci --ignore-scripts --no-audit --no-fund
npm run lint
npm run grep
npm test
npm run check:schema
npm run build
npm run validate
```

Output:

```text
dist/
    .openai/hosting.json
    server/index.js
    drizzle/0000_wifire.sql
```

The generated `dist` folder is ignored by Git. Do not edit it directly; modify the
canonical source and rebuild. Build bundles the Worker ESM entry point and static MCP App resource, then copies the hosting
template and ordered SQL. Build validation parses the manifest and imports the
Worker as ES module, checking the exported fetch handler.

## ChatGPT Sites staging/deployment steps

1. Confirm an approved merge in the canonical repo. Review CI results and
   preserve release/commit identity. Do not deploy a branch awaiting Junk's
   approval.
2. Use an owner-private Sites project. If creating an instance for a different
   owner, use their own project instead of another person's.
3. The public hosting manifest is a template. Replace
   `REPLACE_WITH_YOUR_PRIVATE_SITE_PROJECT_ID` in the private deployment checkout
   only, retain D1 binding `DB` and capability `mcp`. Do not write the deployed
   manifest or private URL back into the public repo.
4. Generate a cryptographically random 32-byte AES key, encode Base64, and
   configure it as native runtime secret `AUTH_ENCRYPTION_KEY` through the host.
   Do not print it, pass it through chat, store it in a public file or rotate an
   existing key gratuitously. Rotation would invalidate ciphertext; plan a
   reauthorization or explicit secure migration.
5. Provision the D1 binding and apply ordered migrations through the host.
   Preserve already applied migrations byte-for-byte. The blank local SQLite
   test is necessary but not proof of production migration success.
6. Build and validate the private checkout. Deploy only through the supported
   owner-private Sites workflow. Confirm publication and MCP provisioning.
7. Verify the MCP connection using discovery and `connection_status` before
   handing the setup link to the authorized owner.
8. The owner may then connect through the clearly labeled private setup UI.
   Run the live acceptance checklist in [TESTING.md](TESTING.md).
9. If no fresh data arrives or the service rejects the connection, report the
   actual failure. No synthetic fallback should be exposed as a measurement.

## Public contribution workflow

Branch from current main. Keep credential/identity changes out of the public
diff. Verify all local gates, open a PR with source rationale, tests, risks and
limitations, and wait for Junk's final merge approval. GitHub Actions CI never
deploys or auto-merges. The original Home Assistant project is a different repo;
do not submit upstream until the owner requests it after successful validation.
Preserve upstream MIT attribution and clearly distinguish the adapted Worker
from the original Home Assistant runtime.

## Cook analytics update

Apply ordered migration `0001_weather_config.sql` along with previous migrations;
do not modify existing migration or samples. Confirm existing encrypted
connection, history and live telemetry still work after deployment. Verify
optional weather capture with owner-approved coarse coordinates; weather provider
failure must not interrupt the grill log. Test one recent and one historical
window in the chart and confirm ETA is shown only for eligible active probes.

## Supervised trial release

Deploy additive migration 0002 unchanged and preserve 0000/0001, existing
encrypted tokens, history and owner-only audience. Leave
`WIFIRE_SUPERVISED_CONTROL` unset/disabled; changing it to enabled is a
separate specific real-hardware trial decision, never implied by source merge.
Verify passive live readings and indicators first. No commands in a deployment
smoke test. See [supervised controls](SUPERVISED_CONTROLS.md).

Cook session release applies additive ordered migration 0003. Do not enable
WIFIRE_SESSION_CONTROL or hardware verification flags during default deployment.
Existing monitoring continues. Confirm temperature-only session and independent
read-back/owner still onsite before separate runtime authorization. Keep
Super Smoke and Keep Warm acceptance flags disabled until separately verified.

## Cook-plan readiness

A disabled runtime is intentionally visible as a blocking prerequisite, not a
reason to enable control globally. Only enable a separately authorized onsite
cook/trial and refresh status. Field help and actionable refusal messages are
static/code changes and require no new environment variables or migration.

The revised user-selected target and single authorization UI require no new
configuration, migration or secret. Preserve the owner's runtime and expiry
state on deployment.
