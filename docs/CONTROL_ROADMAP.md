# Supervised cooking control — trial implemented, automation future

The repository goal includes adjusting temperatures and settings to meet
a user-specified serving time and flavor preference. The supervised one-shot
trial code is implemented and **disabled by default**. One small temperature
change and independent readback succeeded; switch and session hardware
acceptance remain outstanding.
See [supervised controls](SUPERVISED_CONTROLS.md). No unattended or closed-loop
control is available. A source merge is not authorization for a physical action.

## Stage gates

| Stage | Intended capability | Exit criteria |
| --- | --- | --- |
| 0 — current | Read account inventory, telemetry and local history | All mock/static tests pass; passive reads do not send device commands |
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

Temperature, Super Smoke and Keep Warm have gated typed trial proposals. Probe/timer writes, shutdown, unbounded control remain unavailable. Finite slow supervised sessions are implemented but disabled by default, pending hardware and scheduler acceptance. A separate exact onsite sear proposal can request >350°F up to the reviewed model/native limit; no scheduled sear is enabled. See [cook sessions](COOK_SESSION.md).

## Command interface requirements for future per-cook autonomy

Autonomous control tools would require strict input schemas and bounded output types;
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


## Background execution independent of the app

The account's encrypted token, reading tools and D1 samples are owned by the
server. An authenticated cloud automation can collect measurements while the
browser and native app are closed (provided the grill is online and the
authorized connection remains valid). The inline/PiP dashboard is only a
presentation of that data. Do not rely on iframe timers for background control.

The available personal cloud task cadence may be limited or delayed; 30-minute
sampling can document slow cooks but cannot serve as the sole closed-loop
controller or real-time safety monitor. A finer autonomous plan requires a
separately validated background scheduler/service and deterministic policy
execution, not a chatbot being continuously awake. If the service misses a
deadline or loses telemetry, suspend **all further writes** and let the native
controller continue its last authorized setting; alert the owner and require
physical supervision. Never assume that loss of data means the fire is out.
Traeger's manufacturer safety guidance is at
[Grill Fires](https://support.traeger.com/hc/en-us/articles/4407213071387-Grill-Fires)
and [WiFIRE Lost Connection](https://support.traeger.com/hc/en-us/articles/4416217484443-WiFIRE-Grill-Lost-Connection).

A planned control session should have owner, device, validated probe, UTC start
and expiry, desired serving time, target food temperature, bounded chamber
range, change-step and dwell limits, supported settings, fresh-state limit,
manual takeover and audit data. Do not implement a write/default mode or
persistent global authorization before independent dry-run and supervised
hardware acceptance. The local grill and operator remain the authorities;
no automation replaces manufacturer safeguards or presence near the grill.

## Dashboard usability

Field-level information disclosures and clear refusal/readiness text improve
setup without expanding physical control or declaring unverified hardware accepted.
See [dashboard troubleshooting](DASHBOARD_HELP.md).

The cook chooses the internal target independently of USDA advisory guidelines.
The single session authorization and compact help do not broaden automatic
control or remote-start capabilities. The separate sear pathway requires
its own exact onsite proposal and independent hardware acceptance.
