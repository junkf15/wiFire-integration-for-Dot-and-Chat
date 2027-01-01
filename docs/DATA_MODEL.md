# Data model and telemetry mapping

Source of mapping: upstream MIT-licensed `custom_components/traeger/traeger.py`,
`sensor.py`, `climate.py`, `const.py`, pinned commit
`8971c5b21864b4aca9b27d2f1c50c8fc01a161c4`. Upstream APIs and firmware are
unofficial and can change. These mappings are source-informed, not live-validated
for every Traeger model.

## Raw-to-normalized mapping

| Upstream path | Public field | Units, validity or conversion |
| --- | --- | --- |
| Inventory `things[].thingName` | `grill_id` | 1–128 word/dot/hyphen characters only |
| Inventory `things[].friendlyName` | `name` | Limited to 100 characters; default "Traeger grill" |
| `status.connected` | `connected` | true, 1 or "1" → true; otherwise false |
| `status.units` | `reported_units` | 0 → C; 1 → F; otherwise null |
| `status.system_status` | `mode` | Code mapping below; invalid/absent → Unknown |
| `status.grill` | `grill_f` | Convert C→F (round to 0.1°F); -40…750 inclusive |
| `status.set` | `setpoint_f` | Convert C→F; 32…750 inclusive |
| `features.pellet_sensor_connected` + `status.pellet_level` | `pellets_pct` | Requires both grill connection and positive capability flag; 0…100 |
| `status.acc[].channel` or `uuid` | `probes[].channel` | String, max 100 chars |
| `status.acc[].con` | `probes[].connected` | Requires grill connected and positive accessory flag |
| `status.acc[].probe.get_temp` or `btprobe.get_temp` | `probes[].temperature_f` | -40…650, F after conversion |
| `status.acc[].probe.set_temp` or `btprobe.set_temp` | `probes[].target_f` | 32…300, F after conversion |
| Worker clock | `received_at` | ISO UTC receipt time, not device timestamp |

Numeric strings are accepted only if nonblank and finite. Unknown units or
out-of-range values are null. These wide sanity filters are not grill operating
limits, validated food safety bounds, or permission to set a temperature.

Mode mapping:

| Code | Reported mode |
| ---: | --- |
| 2 | Sleeping |
| 3 | Idle |
| 4 | Igniting |
| 5 | Preheating |
| 6 | Manual Cook |
| 7 | Custom Cook |
| 8 | Cool Down |
| 9 | Shutdown |
| 99 | Offline |
| Other / absent | Unknown |

Bluetooth accessories may vary by firmware. The current mapper accepts accessory
entries of type `probe` or those containing `btprobe`; uses `probe` object
first if both exist. The upstream Bluetooth implementation has model-dependent
unit handling; validate against the native app before relying on it.

## Database schema, documented without altering applied migration

The SQL in `drizzle/0000_wifire.sql` is immutable once deployed. Do not change its
whitespace or comments retroactively: migration identity/checksum may matter.
Use a new ordered migration for any schema change.

### connections

| Column | SQLite type/constraints | Purpose |
| --- | --- | --- |
| user_id | TEXT PRIMARY KEY | Verified gateway owner ID |
| encrypted_auth | TEXT NOT NULL | Base64 IV + AES-GCM ciphertext |
| updated_at | TEXT NOT NULL | UTC when token bundle written |

An upsert replaces only the same owner's token row. Credential plaintext is not
persisted. A disconnect deletes this owner's row; it does not remove samples.

### samples

| Column | SQLite type/constraints | Purpose |
| --- | --- | --- |
| id | INTEGER PRIMARY KEY AUTOINCREMENT | Local sequence identifier |
| user_id | TEXT NOT NULL | Verified owner, required in history query |
| grill_id | TEXT NOT NULL | Account-owned provider ID |
| observed_at | TEXT NOT NULL | Worker receipt timestamp, UTC |
| payload | TEXT NOT NULL | Complete normalized snapshot serialized JSON |

Index `samples_owner_grill_time(user_id, grill_id, observed_at)` supports scoped
lookback queries. The adapter inserts only when `connected=true`. History uses
parameterized owner, grill ID, earliest and latest UTC time, latest 600 rows, then returns
ascending time order. Current schema does not deduplicate observation timestamps
or automatically expire old samples. Retention/frequency are future design
decisions, not implemented settings. The history API is not a full database export.

## Sample-data and estimation rules

- Same probe channel and same grill must be compared across readings.
- Retained MQTT packets are ignored; non-retained reception does not prove a
  particular physical sample age. Use receipt time and native app cross-check.
- Never use a change in alarm target as a measured meat temperature.
- Missing data or a disconnected probe is not zero and must not be filled in by AI.
- If an ETA is requested, present observed trend, elapsed/sample gap and
  confidence limits qualitatively; changing grill setpoint, lid opening,
  cut geometry and sensor placement make extrapolation uncertain.
- Screenshots or handwritten readings, if separately available, should be
  labeled with source and observation time; they are not inserted by current MCP.


## Additional reported settings (read-only)

| Raw input | Output field | Interpretation |
| --- | --- | --- |
| status.smoke (otherwise settings.smoke) | reported_settings.super_smoke | true/1/"1" → on; false/0/"0" → off; otherwise null |
| status.keepwarm (otherwise settings.keepwarm) | reported_settings.keep_warm | same explicit boolean rules; absent is unknown |
| status.cook_timer_end and status.time | reported_settings.timer_seconds_remaining | finite positive timer endpoint/clock; nonnegative remaining seconds within 0–86400, otherwise null |

These are source-informed read paths from upstream switch/sensor mappings.
They may not be available on all models, and require native-app comparison.
A disconnected grill returns null for these fields. Older stored JSON will lack
this optional object, so readers must tolerate omission. No schema migration is
necessary because normalized snapshots are stored as JSON. These fields report
state, not an acknowledged command or permission to change it.

## Optional weather metadata (migration 0001)

The separate `weather_config` table keys coarse latitude and longitude by
verified owner and grill ID. Enable, status, and disable operate only on the
authenticated owner's account inventory and never change physical settings.
The additive migration does not modify earlier rows. When configured,
a successful connected sample may include `weather`:

- `source`: Open-Meteo current model.
- `valid_at`: UTC model valid time.
- `temperature_f`: valid modeled outdoor temperature.
- `relative_humidity_pct`: valid modeled RH.

Null/omitted weather is unavailable or not captured. Coordinates do not
appear in the sample payload; prior samples are not backfilled. Cook windows
and forecasts are computed from selected samples on demand, not stored as
observed values. See [model and comparison rules](COOK_ANALYTICS.md).

## Supervised control metadata (migration 0002)

Snapshot optional `control_observation` gives plausible epoch device time,
reported Fahrenheit min/max (null on unknown/Celsius) and mapped fault
indication. Unknown fields fail closed for trials; not proof of safety.
`control_plans` is owner/grill/plan-scoped, with a single active proposal
index, immutable proposal/baseline JSON, expiry, status, attempt time and
sanitized outcome. No credential or raw command token persists.

Raw temperature limits and effective model range are distinguished by
`reported_min_f`, `reported_max_f`, `min_f`, `max_f`, `limit_source`,
`model` and `manufacturer_url`. Account inventory may additionally return
manufacturer model name/number (not serial number). For documented exact
Ironwood XL only, zero/missing limits may be supplemented with the published
rated range, never overriding a positive genuine device bound or mismatching
inventory identity.

Cook authorization migration 0003: cook_sessions records exact finite spec,
owner/grill/session ID, state, last expected native settings fingerprint,
queued explicit owner direction, atomic checkpoint time and latest result.
No credential data. Individual writes continue using control_plans audit
(owner/grill and internal session binding). Stop/expiry does not shut down.

Field help, browser readiness and sanitized validation messages do not modify
the stored schema. Existing cook/adjustment result messages remain authoritative
recorded outcomes; UI alerts are transient presentation only.

Supervised shutdown audit includes native `mode` in proposal baseline and observed/reconciled result (Cool Down or Shutdown). No schema migration required; these are additional fields within existing JSON.

Cook-session JSON spec now optionally includes normalized timed stage entries (`start_ms`, `setpoint_f`); result may expose `preflight_deferred`, and status computes `next_checkpoint_at`. Old sessions default to constant timed setpoint. Existing directive JSON remains compatible; temperature/smoke directions persist until replaced or cleared. No migration.
