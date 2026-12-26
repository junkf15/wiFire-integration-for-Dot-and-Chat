# Recorded cook analytics and conditional finish forecasts

## User workflow

Both the private webpage and the in-chat widget (if supported by the host)
display chamber, setpoint and every connected probe in Fahrenheit against
the actual Worker receipt time. Points are observed samples. Solid segments
are guides between adjacent valid readings; gaps over 45 minutes and
missing probe values break the line. Dashed lines denote reported setpoints
or model trajectories. No temperature is synthesized as a measurement.

1. Select an account-owned grill. Refresh cook history, not live telemetry,
   to inspect previously recorded samples.
2. Choose a history end date/time and lookback (1–168 hours). Blank end
   means now. The browser queries a 24-hour window by default; the chat
   widget initially receives up to 120 recent samples, then queries up to
   600 in a selected interval on **Refresh log**. Use narrower intervals
   when the response reaches the 600-sample limit.
3. Select an inferred cook window. Active reported modes are Igniting,
   Preheating, Manual Cook and Custom Cook; an observed non-active mode
   or a gap exceeding 90 minutes splits a window. These are inferred from
   samples, not an authoritative start/stop signal. Actual cook time may
   extend before/after the observed window. Two short back-to-back cooks
   without intermediate data might appear as one; pick a narrower time range.
4. Optional display-only target override in °F; otherwise use each probe's
   reported target. This is a calculation input only and never changes the
   Traeger alarm or setpoint.
5. Compare the observed duration, sample count and arithmetic sample means
   of available outdoor temperature and relative humidity between inferred
   windows. Missing weather is not zero. Means are **sample-weighted**, not
   time-weighted, and the observed span is not a validated full cook duration.

## Thermal model

For a single meat probe, assume an effective first-order energy transfer model:

```text
dT_meat/dt = k × (T_chamber − T_meat)

T_meat(t) = T_chamber − (T_chamber − T_0) × exp(−k × t)

k_i = ln[(C_i − T_i) / (C_i − T_(i+1))] / Δt_hours

time_to_target = ln[(T_set − T_0) / (T_set − T_target)] / k
```

**Inputs:** recent, connected readings with receipt time, actual chamber
temperature and probe measurements; latest reported setpoint, reported
target or optional override, and clock. For each positive heating interval
use the mean observed chamber temperature C_i as its approximate constant
boundary; estimate k_i (1/hour). The median of valid k_i is a robust
effective heating coefficient, not a measured meat material property.
Intervals shorter than three minutes are excluded. At least three readings
over 20 minutes, two positive intervals, and a growing probe are required.
The trailing 90-minute fit stops at a missing/disconnected probe, gap
over 45 minutes, non-cook mode or setpoint change exceeding 10°F. Suppress
forecasts for stagnant/falling/abrupt probe trends, stale data over 45 minutes,
historical/closed windows, target already reached, invalid or unreachable
target, or a projection beyond 12 hours.

**Outputs:** forecast as-of timestamp, probe channel/observed value/target,
effective k, conditional finish timestamp, sensitivity range and plotted
25-point temperature trajectory. Project at the latest reported setpoint.
The instantaneous heating rate decreases as the difference between chamber
and meat temperatures shrinks. For irregular chamber conditions this is an
approximation; use the measured chamber for estimation and the setpoint only
for the assumed future. Compute sensitivity with the span of observed k_i,
expanded to at least ±25% of the median. This is not a statistical
confidence interval or a calibrated probability. Recalculate after new
samples; changing the setpoint discards incompatible training history.

**Interpretation:** different cuts, mass, shape, placement, evaporative stalls,
fat rendering, lid openings, pellet supply, and actual vs assumed chamber
temperatures make real meat more complicated than a lumped heat-transfer
model. Ambient weather is metadata only; it is not yet an empirically
calibrated predictor. Forecasts are time to a **probe target**, not time
to safe doneness, end of rest, serving, or permission to remove food. Keep
the native grill alerts and onsite supervision; use a separate thermometer
and appropriate food-safety guidance. No unattended or closed-loop control
is implemented.

## Outdoor conditions

Owner may enable on the private dashboard or use
`configure_weather_capture` for an account-listed grill. Type approximate
decimal-degree coordinates (e.g. a city center). Coordinates are rounded
to 0.1° server-side before storing/sending; do not submit private address,
GPS precision, owner ID, Traeger credentials, grill ID or telemetry to the
weather provider. Only the rounded latitude/longitude and fixed weather
field choices go to the provider's HTTPS endpoint. Disable to stop future
enrichment; already recorded weather remains in historical samples.

Weather uses [Open-Meteo current model data](https://open-meteo.com/en/docs)
at 2 m: outdoor temperature in Fahrenheit and relative humidity in percent.
Current model fields are estimated, not actual on-site sensor observations.
Persist source and model valid time alongside each successful grill sample
if enabled. A bad response, unavailable configuration, timeout, invalid
units or valid time >45 minutes from sample receipt produces null weather,
never failure or fabricated readings in the grill log. Old samples remain
as recorded; no retrospective weather value is represented as an original
observation. The free endpoint is for personal noncommercial usage; commercial
deployments must arrange suitable licensing.

## Verification and next steps

Synthetic tests recover an exact exponential curve, ensure predicted
temperature increments decrease, validate target override, fit reset and stale
conditions, test query date bounds, weather validation and owner isolation.
The same shared JS executes in the webpage, chat widget and analysis tool.
Real cook forecasts need validation against actual observed target-crossing
times over multiple cuts, sizes, probe placements and weather conditions.
Retrospective error metrics and trained ambient corrections are future work.

The history window, inferred cook and display-only forecast target now include
touch/keyboard i help. These fields do not change physical settings. See
[dashboard help](DASHBOARD_HELP.md).
