# WiFIRE Cook Monitor (experimental)
Canonical development repository for a private ChatGPT MCP adapter ported from [Traeger-WiFire](https://github.com/johnvoipguy/Traeger-WiFire), upstream commit `8971c5b21864b4aca9b27d2f1c50c8fc01a161c4`. MIT copyright notice retained. This is not affiliated with or endorsed by Traeger. The upstream APIs are unofficial, may change, and live hardware operation is not verified by mock tests.

## Current status

The adapter is deployed privately, with real MQTT readings confirmed in the native app. The supervised-control feature provides source-informed temperature, Super Smoke and Keep Warm proposals, **disabled by default; one temperature trial was physically verified, switch writes are not yet verified**. Actual writes require a separately enabled trial and an exact onsite owner-approved single-use proposal. Finite supervised cook-session code is available but disabled by default and not hardware-accepted; see the session guide. The private deployment is intentionally separate from this public source repository.

## Design
- Auth: upstream Cognito USER_PASSWORD_AUTH; connection setup by the owner in a private site. Never send a password to ChatGPT or write it to source. Password only used to authenticate and discarded. Store refresh/ID tokens as AES-GCM ciphertext with owner identity as associated data; encryption key in a native runtime secret. Re-authentication required if challenge or refresh fails. No account-wide information or signed MQTT URL returned as tool results. Do not deploy any open/public audience.
- MQTT: obtains short-lived signed URL from the upstream WiFIRE API; validates exact AWS regional IoT hostname and TLS; subscribes to only the account's requested grill. Passive telemetry does not send commands. In particular, upstream command 90 is intentionally omitted; if passive telemetry is unsupported, report timeout. MQTT retained frames never treated as current.
- Logs: D1 SQLite, scoped by Sites authenticated owner, temperature samples only. A live read records one sample; this is not continuous or retrospective logging. Schedule sampling only after actual read verification and keep Traeger alerts active.
- MCP: list_grills, get_live_snapshot, get_cook_history, get_cook_analysis, configure_weather_capture, open_cook_dashboard, connection_status, get_grill_adjustment, prepare_grill_adjustment, apply_grill_adjustment, revoke_grill_adjustment. No ignition, probe-target, generic command or unbounded autonomous control. Single-use supervised temperature, switch and normal shutdown proposals are supported; apply is disabled by default.
- To develop: Node 20+; run `node --test tests/worker.test.mjs`, `bash scripts/build.sh`, `node scripts/validate-artifact.mjs`. Deploy only on an owner-private host using the supported Sites workflow, D1 binding DB, ordered SQL migration, and secret AUTH_ENCRYPTION_KEY (32 random bytes base64, do not commit). Change the project ID when creating your own Site. With external hosting, replace the Sites identity trust boundary with equivalent authenticated gateway.
- For a live acceptance test: user securely signs in through private connection UI; verify one account-owned grill matches actual app; compare measured temperatures and timestamp with the app; verify offline/disconnected states, unit conversion, good and bad auth, reconnect and at least three consecutive fresh readings. Note actual latency. Only then schedule log collection.
- Finite supervised control: per-cook authorization with a fixed maximum duration, target time, device/food-safe bounds, independent probe confirmation, freshness and plausibility rules, ramp rate and dwell limits, local user override/physical supervision, read-back verification and complete audit log. Never remotely ignite or rely on assistant as emergency/safety system. Loss of connectivity or probe readings must suspend control, not enforce blind writes. Hardware fault/shutdown/overshoot and food-temperature safety require independent local alarms.
- Source references: upstream `custom_components/traeger/traeger.py`, `sensor.py`, `climate.py`, `const.py`, `tests/test_pellet_level_sensor.py`. Upstream code is not a direct Sites runtime dependency; the relevant auth/telemetry pieces were adapted into Worker ESM.

## Pull request quality gates

Use a feature branch and open a pull request; the repository owner provides final merge approval. CI runs on all pushes and PRs and can be run manually. It has no deployment step, production credentials, networked grill tests, or automatic merge.

From a fresh checkout (Node 22 LTS, Bash, Python 3):

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run lint
npm run grep
npm test
npm run check:schema
npm run build
npm run validate
```

JavaScript uses ESLint's recommended rules, including the script embedded in the UI. JSON and workflow YAML are parsed; shell scripts receive Bash syntax checks and the SQLite migration is actually executed against an in-memory DB with synthetic owners. Grep rules reject obvious hard-coded secret patterns, private deployment identifiers, insecure TLS configuration, and generic command endpoints outside the one strictly allowlisted transport module. Negative fixture tests verify the grep rules fail as expected. These checks are guardrails, not a comprehensive security audit or evidence of live device interoperability. A separate real-device acceptance test is still required before enabling physical control.

## Documentation index

| Guide | What it covers |
| --- | --- |
| [MCP.md](MCP.md) | Agent-facing tools, exact parameters, responses, error handling and current unavailable controls |
| [Machine-readable MCP tool contract](mcp/tool-contract.json) | Actual discovery schemas and annotations, documented output schemas and examples |
| [Architecture](docs/ARCHITECTURE.md) | Data flow, source sections and design decisions |
| [Cook analytics](docs/COOK_ANALYTICS.md) | Inferred cook windows, charts, ambient metadata, conditional temperature-difference forecast and limitations |
| [Data model](docs/DATA_MODEL.md) | Sensor mapping, units, status codes, missing values and immutable database migration |
| [Security](docs/SECURITY.md) | Identity, authentication, token storage, threat model and failure boundaries |
| [Deployment](docs/DEPLOYMENT.md) | Local build, private hosted configuration and safe contribution workflow |
| [Testing](docs/TESTING.md) | CI jobs, fixture coverage and separate live-device acceptance checklist |
| [Dashboard help & troubleshooting](docs/DASHBOARD_HELP.md) | Field help, validation ranges, disabled-button reasons, safe recovery |
| [Cook session](docs/COOK_SESSION.md) | Single authorization, probe-guided or timed recipe logic, slow cloud checkpoints, override and delayed readback |
| [Supervised controls](docs/SUPERVISED_CONTROLS.md) | Exact proposal, owner approval, trial gates and acceptance |
| [Control roadmap](docs/CONTROL_ROADMAP.md) | Future supervised control requirements and explicit current limits |
| [Editor guide](docs/EDITOR_GUIDE.md) | Human-readable comments, style and Notepad++ syntax highlighting |

See [AGENTS.md](AGENTS.md) for repository-specific instructions. The canonical
published discovery schema is returned by tools/list; keep the machine-readable
contract synchronized with it. The adapter exposes only gated one-shot supervised trial operations, disabled by default. No autonomous control operations are part of the MCP contract.

## Connected browser dashboard

After connecting, the privately authenticated browser page now opens a cook
dashboard. A saved connection restores the account inventory and recent stored
sample on reload; the page requests a single new sample automatically when
connecting for the first time with exactly one grill. If there are multiple
grills, choose one before using **Read live temperatures**. The live-read button
records a successful connected sample; **Refresh cook log** reads stored history
only. The display distinguishes newly received telemetry from historical samples
and explicitly labels a previous value as not current when a live request fails.
All temperatures display in Fahrenheit; receipt times are rendered in the
viewer's local timezone. This page does not provide continuous polling or
physical control. Native alarms and supervision remain required.

The first private hardware acceptance step (authenticated inventory, a
non-retained live snapshot and persisted history) succeeded on 25 December 2026.
The owner confirmed the first reported temperatures matched the native app; full
multi-sample acceptance, model-specific characterization and offline tests remain. This dashboard itself has been tested with synthetic fixtures,
not deployed or validated on that device.


## In-chat dashboard and background monitoring

Invoke the WiFIRE plugin in an authorized private chat and ask to open the cook
dashboard. The dedicated MCP render tool loads the same owner-scoped server
history across chats. Where the host supports it, click **Keep visible (PiP)**
to request a floating view; on mobile/unsupported hosts it may remain inline
or open fullscreen. This is subject to host support and must be verified after
deployment. An iframe is not an always-running process; optionally refresh
stored log while visible or tap **Read live** for a new sample. The server still
supports separately scheduled cloud reads even when native Traeger and ChatGPT
views are closed. Additional reported smoke, keep-warm and timer setting states
are source-informed and nullable; no grill controls have been enabled.

Cloud task cadence and reliability must not be confused with the Traeger
controller's local safety logic. For future control, a dedicated supervised
per-cook policy would require explicit arming, verified fast/fresh feedback and
read-back, bounded settings and a loss-of-connection stop-write rule; see the
[control roadmap](docs/CONTROL_ROADMAP.md). No unattended heating or emergency
control is implemented.

## Cook history and estimated target time

The dashboard plots all valid probe channels, actual grill temperature and
setpoint for each selected inferred cook window; historic date/interval queries
support comparison. A dashed projection fits a recent first-order temperature
difference model, with an explicit sensitivity range and stale/stall guards.
Optional owner-enabled outside weather adds approximate modeled temperature
and humidity to subsequent captured samples. The forecast is time to the probe
target, not verified doneness; read [cook analytics](docs/COOK_ANALYTICS.md).
Chart and forecast change no device setting. Weather and forecast feature hardware/host
acceptance is pending; the chart and model have been tested using fixtures.

### Supervised control preview

Both dashboards show reported Super Smoke and Keep Warm flags as On, Off or
Unknown. The private dashboard can prepare, authorize and apply one exact
temperature or switch proposal only after a separately approved live trial
is enabled. The in-chat resource allows preparation/status, not approval.
The owner retains native control, and every real write requires advancing
device telemetry and later readback. See [supervised controls](docs/SUPERVISED_CONTROLS.md).

## Bounded cook sessions

User approves one finite onsite plan with a single Authorize cook click, either confirmed-probe guided or a
timed recipe without a probe. The cook chooses the numeric internal target;
USDA guidance is advisory, never a recipe lockout. A separately scheduled checkpoint can manage
an approved chamber envelope (up to 10°F per step), plus separately
hardware-verified permitted switches and explicit directions. No self-running
browser dependency, no universal doneness claim for timed cooks. All session
runtime capability flags are off by default, awaiting separate actual hardware
and cadence acceptance. See [cook sessions](docs/COOK_SESSION.md).

### Dashboard field help and failure reporting

Tap the circular **i** beside any editable field for expected values and limits.
Plan/authorization failures display the cause and recovery step next to the control;
disabled actions explain the missing prerequisite. See [Dashboard help](docs/DASHBOARD_HELP.md).

**Live preflight:** the controller waits passively for a newer device sample when MQTT repeats its previous timestamp. If no valid new frame arrives, the session pauses with the specific refusal and no command is sent. See [supervised controls](docs/SUPERVISED_CONTROLS.md).

**Super Smoke:** a standalone exact on/off proposal does not require a meat probe. Owner onsite approval, live chamber, setpoint, model, fault/flags, valid range, and independent read-back still apply.

**Direct chamber setpoint:** exact supervised changes within 165–500°F and effective model limits do not require a meat probe or incremental setpoint ramp; the owner must authorize the displayed proposal onsite. Automatic cook checkpoint bounds are unchanged.

**Keep Warm OFF:** probe-free resume proposal uses corroborated previous chamber temperature, shown for exact owner approval. Once the native resume is independently verified, a different direct temperature can be requested separately.

**Normal shutdown cycle:** choose Start normal shutdown cycle (or prepare kind `shutdown`, value `true`). Exact onsite approval is required. Native Cool Down or Shutdown mode must be independently reported after the command; this verifies entry into the cycle, not that the grill is cool. Leave power connected until native cooldown completes. Shutdown has no probe or setpoint dependency, cannot ignite, and is not a cook-session action. Offline tests pass; real shutdown hardware acceptance remains pending. See [Traeger shutdown instructions](https://support.traeger.com/hc/en-us/articles/4407213153563-How-to-Shut-Down-Your-Traeger-Pellet-Grill) and [supervised controls](docs/SUPERVISED_CONTROLS.md).

**Full-cook release candidate:** prepare a single bounded conversation-derived probe or timed plan; optional timed recipe stages, persistent explicit owner directions, resume-plan action, 15-minute scheduled checkpoint target, and one-time onsite browser authorization. Runtime approval and actual onsite supervision still required. See [complete cook acceptance checklist](docs/COOK_SESSION.md#tomorrows-live-acceptance-checklist). No claim of end-to-end hardware acceptance until the real trial.

### CookIQ and other ChatGPT projects

The deployed application is one owner-private Site and one connected WiFIRE
Cook Monitor app, not separate dashboards for each project. In a supported
project chat, select **+ → Apps → WiFIRE Cook Monitor** (or mention it by name),
then ask to open the cook dashboard. The tool reads the same owner's saved
cook session and telemetry regardless of the chat used to invoke it. If a chat
was opened before an update, start a new chat in that project so the host can
load the refreshed tool list. The owner-private dashboard URL also works in a
standalone browser while signed into the owner's account. ChatGPT may require
its own permission for an app invocation or external-project access. The
server does not self-approve those prompts, make the Site public, or assign
the plugin to another user to bypass them. See
[Projects in ChatGPT](https://help.openai.com/en/articles/10169521-projects-in-chatgpt).

The Ironwood XL's documented range is 165–500°F; Super Smoke is available
165–225°F. Earlier 350°F and 185°F trial restrictions are removed for the
reviewed model. Device-reported narrower limits, fresh telemetry, native
override, an owner-approved cook envelope and uncertain-write blocking remain.
See [Traeger Ironwood XL](https://www.traeger.com/pellet-grills/ironwood-xl)
and [Super Smoke](https://support.traeger.com/hc/en-us/articles/4407213220507-Super-Smoke).

### Project chat authorization

The app is available in authorized project chats via the WiFIRE Cook Monitor
app picker. Set the production environment variable `WIFIRE_DASHBOARD_ORIGIN`
to the verified HTTPS owner-private Site origin (no credentials, route, query,
or fragment). Do not commit account-specific origins to this repository.
On tool preparation, show the returned approval URL in the same chat; opening
it merely loads the correct owner-scoped panel. Review once and verify active
session status before requesting bounded cook control. See MCP.md for details.
