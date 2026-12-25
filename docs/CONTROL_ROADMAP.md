# Supervised cooking control — future requirements, not implemented

The repository goal includes adjusting temperatures and settings to meet a
user-specified serving time and flavor preference. The current 0.1 adapter is
read-only to the grill. It cannot operate the grill, change any setting, turn on
Super Smoke or Keep Warm, shut down, or implement automated closed-loop control.

Do not treat the following roadmap as an existing MCP tool, deployment feature,
standing approval, or license to submit physical device commands.

## Stage gates

| Stage | Intended capability | Exit criteria |
| --- | --- | --- |
| 0 — current | Read account inventory, telemetry and local history | All mock/static tests pass; no device commands exposed |
| 1 — hardware read acceptance | Verified fresh, plausible measurements on an owned grill | Stable app comparison, real timestamps/gaps, documented read failures and disconnect behavior |
| 2 — advisory planner | Predict time-to-target and recommend supervised manual adjustments | Backtests over independent observations, explicit uncertainty and stale-data handling; no write path |
| 3 — supervised commands | Explicitly authorized, bounded adjustments during a specific cook | Separate design/PR, tested bounds/expiry/authorization/dry runs and supervised real-hardware approval |
| 4 — optional bounded automation | User-approved per-cook objective and control envelope | Demonstrated read-back, override, fault behavior, conservative time horizon, auditable safety review |

### Planned command categories

- **Chamber temperature:** proposed bounded setpoint adjustments, never an
  arbitrary command string.
- **Probe alert / target or cooking timer:** only verified supported devices or
  channels, and distinguish target from measured probe temperature.
- **Super Smoke:** only model-supported and manufacturer-permitted setpoint
  range; determine capability and prerequisites first, report actual read-back.
- **Keep Warm:** only with owner authorization, prerequisite state and verified
  allowed operating conditions; never substitute it for food-safety holding rules.
- **Shutdown:** separate deliberate owner command if ever implemented, with
  appropriate native shutdown-cycle semantics and confirmed read-back.
- **Ignition:** no remote ignition capability or plan; physical start remains
  with the operator.

These categories are descriptive only; no raw command codes or endpoints are
published as runnable MCP methods in this release.

## Command interface requirements before implementation

Future control tools must publish strict input schemas and bounded output types;
design separate approval for each new side-effect class. A cook session would
need a specific grill, confirmed probe, user-provided desired finish time (with
timezone), target food temperature, permitted setpoints, duration/expiry, and
specific allowed settings. A control request must fail closed outside that
session or after expiry, and never grant indefinite authority.

Every real adjustment needs measured state and time, validation of model/feature
capability, fresh plausible sensor data, a bounded rate of change, a minimum
dwell between adjustments, valid session token, user override, and read-back.
Expected future response **design**, not current contract: requested change,
accepted/rejected, observed state, read-back timestamp, uncertainty, and reason
for refusal. An accepted API request is not confirmation of physical action.

Maintain a durable per-cook audit trail of proposed and executed actions, limits,
acknowledgements, read-back, user override and failures. Do not store raw tokens.
The user should be able to revoke authority immediately in the native app or
local UI, with physical control always authoritative.

## Safety and failure handling

Loss of connectivity, unavailable/disconnected or implausible probe data,
device fault, overshoot, model capability uncertainty, stale/retained data and
expired authorization must suspend automatic writes rather than issue blind
commands. Do not interpret absence of telemetry as safe shutdown. Never rely on
an AI assistant or scheduled sampling as a safety monitor; native Traeger alarms,
independent thermometer, manufacturer instructions and physical supervision
remain essential. User must be present and explicitly approve separate real
hardware control trials. Review uncertain safety requirements with the
manufacturer before permitting any operation.

Cooking finish-time prediction is probabilistic. User-selected doneness and
serving time are preferences, not guarantees or substitutes for food safety.
Sensor placement, cut geometry, ambient temperature, lid opening, grill setpoint
and resting all change the forecast. Prefer measured observations, conservative
uncertainty and candid reports of a late finish over unsafe acceleration.
