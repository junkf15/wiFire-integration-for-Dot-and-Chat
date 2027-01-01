/**
 * Supervised one-shot grill adjustments. Browser-only approval and an
 * explicit runtime trial enablement are separate from source/PR approval.
 * No autonomous control, remote start, arbitrary command, or blind retry.
 * Native Traeger controls and onsite supervision always take precedence.
 */
import { encodeAdjustment, submitAdjustment } from "./control-transport.js";
import { knownGrillModel, resolveModelLimits } from "./model-limits.js";

export class ControlRefusal extends Error {}

const EXPIRY_MS = 5 * 60000;
const DWELL_MS = 2 * 60000;
const fresh = n => typeof n === "number" && Number.isFinite(n);

/**
 * Produce a minimal safe metadata snapshot from upstream state. A source
 * device clock is accepted only if epoch seconds plausibly close to receipt.
 * Missing or invalid device limits/clock prevent real writes, not reads.
 */
export function controlObservation(raw, receipt, inventoryModel = null, confirmedModel = null) {
    const status = raw?.status ?? {}, limits = raw?.limits ?? {};
    const n = v => (typeof v === "number" || (typeof v === "string" && v.trim())) && Number.isFinite(Number(v)) ? Number(v) : null;
    const time = n(status.time);
    const deviceTime = time !== null && time > 1000000000 && Math.abs(time * 1000 - Date.parse(receipt)) <= 120000
        ? new Date(time * 1000).toISOString() : null;
    const faults = [status.error, status.error_code, status.fault].filter(v => v !== null && v !== undefined);
    const noReportedFault = faults.every(v => v === false || v === 0 || v === "0" || v === "");
    return { device_at: deviceTime,
        ...resolveModelLimits(limits.min_grill_temp,limits.max_grill_temp,n(status.units)===1,inventoryModel,confirmedModel),
        reported_fault: !noReportedFault };
}

/**
 * Validate proposal shape and bounds before obtaining a device observation.
 * Inputs: owner-selected grill, exact requested action, probe for Keep Warm ON or probe-guided sessions. For Keep Warm OFF the
 * prior native setpoint is inferred from verified state or supplied for comparison.
 * Output: immutable normalized local proposal. No external calls.
 */
export function parseAdjustment(args,timedSession=false) {
    const {grill_id, kind, value, probe_channel, resume_f, confirmed_model} = args;
    if (typeof grill_id !== "string" || !/^[\w.-]{1,128}$/.test(grill_id))
        throw new ControlRefusal("Choose a grill from the account inventory.");
    const validProbe=typeof probe_channel === "string" && probe_channel.length>0 && probe_channel.length<=100;
    // Standalone temperature and Super Smoke govern the chamber, rather than
    // a food endpoint. Keep Warm ON retains its connected-probe requirement.
    if (!timedSession && kind==="keep_warm" && value===true && !validProbe)
        throw new ControlRefusal("Select a connected probe explicitly. Enter the exact channel from live probe cards (1–100 characters).");
    try { encodeAdjustment(kind,value); } catch { throw new ControlRefusal("Unsupported supervised adjustment. Choose Temperature (165–500°F in 5°F steps), Super Smoke/Keep Warm with On or Off, or Shutdown with true."); }
    if (kind === "keep_warm" && value === false && resume_f!==undefined && resume_f!==null &&
        (!Number.isInteger(resume_f) || resume_f < 165 || resume_f > 500 || resume_f % 5 !== 0))
        throw new ControlRefusal("Confirm the expected native cooking temperature before resuming from Keep Warm: 165–500°F in 5°F steps, matching the native resume setting.");
    if(confirmed_model!==undefined&&confirmed_model!==null&&!knownGrillModel(confirmed_model))
        throw new ControlRefusal("Confirmed model is not in the manufacturer-verified trial catalog. Use a recognized account model or confirm Ironwood XL only if that is the exact native model.");
    return {grill_id, kind, value, probe_channel:timedSession||!validProbe?null:probe_channel, timed_only:timedSession, resume_f:kind==="keep_warm"&&!value?resume_f??null:null,
        confirmed_model:knownGrillModel(confirmed_model)?.model??null};
}

/**
 * Enforce a supervised conservative trial envelope, not a manufacturer
 * guarantee or food-safety monitor. Requires a verified fresh receipt and
 * advancing trustworthy device clock, manual cook and known model limits.
 * Always compare against actual state; never use historical cards.
 */
export function validateAdjustment(plan, snapshot, now = Date.now(), baseline = null) {
    const obs = snapshot?.control_observation ?? {};
    const flags = snapshot?.reported_settings ?? {};
    const t = Date.parse(snapshot?.received_at), device = Date.parse(obs.device_at);
    // Orderly shutdown never heats the grill and must not depend on food,
    // pellet level, switch flags, or a cooking setpoint. Use only fresh
    // authenticated telemetry for the specific reviewed Ironwood XL model.
    if(plan.kind==="shutdown"){
        if(plan.value!==true||plan.session_id||!snapshot?.connected||obs.model!=="Ironwood XL"||
            obs.reported_fault!==false||!fresh(t)||t>now+1000||now-t>30000||
            !fresh(device)||device>now+10000||now-device>120000)
            throw new ControlRefusal("Shutdown trial needs the exact Ironwood XL and fresh fault-free native state. Use the native shutdown control if unavailable.");
        if(baseline&&(obs.model!==baseline.control_observation?.model||
            device<=Date.parse(baseline.control_observation?.device_at)))
            throw new ControlRefusal("Device clock did not advance or model changed. Use native shutdown.");
        if(["Cool Down","Shutdown","Sleeping","Idle"].includes(snapshot.mode))return true;
        if(snapshot.mode!=="Manual Cook"||(baseline&&snapshot.mode!==baseline.mode))
            throw new ControlRefusal("Shutdown trial requires active Manual Cook. Use the native shutdown control for other modes.");
        return false;
    }
    if (!snapshot?.connected || snapshot.mode !== "Manual Cook" || snapshot.reported_units !== "F" ||
        !fresh(t) || t > now + 1000 || now - t > 30000 ||
        !fresh(device) || device > now + 10000 || now - device > 120000 ||
        !fresh(snapshot.grill_f) || !fresh(snapshot.setpoint_f) ||
        obs.reported_fault !== false || !["device","device_and_manufacturer","manufacturer_inventory_model","manufacturer_owner_confirmed_model"].includes(obs.limit_source) || !fresh(obs.min_f) || !fresh(obs.max_f) ||
        obs.min_f >= obs.max_f || obs.min_f > snapshot.setpoint_f || obs.max_f < snapshot.setpoint_f)
        throw new ControlRefusal("Manual cook, fresh device clock, Fahrenheit, plausible actual/setpoint and trustworthy device or manufacturer-verified model limits are required. Check native manual mode, units, fault alerts and exact supported model; read live temperatures again.");
    // Use the reviewed Ironwood XL range, intersected with native limits,
    // with no known low hopper or pre-existing major chamber/setpoint swing.
    // Exact direct setpoints are distinct from bounded automatic session steps.
    if (snapshot.setpoint_f < 165 || snapshot.setpoint_f > 500 ||
        Math.abs(snapshot.grill_f-snapshot.setpoint_f) > 65 ||
        (fresh(snapshot.pellets_pct) && snapshot.pellets_pct <= 15))
        throw new ControlRefusal("Grill state is outside the supervised trial envelope. Check setpoint 165–500°F, actual chamber within 65°F, and known pellet level above 15%; correct onsite and refresh.");
    const probe = (snapshot.probes ?? []).find(p=>p.channel===plan.probe_channel);
    // Standalone chamber temperature and smoke changes do not need food-temperature evidence.
    // A probe-guided session must still retain its specific approved probe.
    const requiresProbe=!plan.timed_only&&((plan.kind==="keep_warm"&&plan.value===true)||!!plan.session_id);
    if (requiresProbe && (!probe?.connected || !fresh(probe.temperature_f) || probe.temperature_f < 32 ||
        probe.temperature_f > 250))
        throw new ControlRefusal("The selected probe must be connected and plausible (32–250°F). Check the exact probe channel and seating in the native controller.");
    if (typeof flags.super_smoke !== "boolean" || typeof flags.keep_warm !== "boolean")
        throw new ControlRefusal("Smoke and Keep Warm indicators must both be confirmed by telemetry. Check native settings and refresh live readings.");
    // Any intervening native adjustment invalidates the prepared plan.
    if (baseline && (snapshot.setpoint_f !== baseline.setpoint_f ||
        flags.super_smoke !== baseline.reported_settings.super_smoke ||
        flags.keep_warm !== baseline.reported_settings.keep_warm ||
        obs.model !== baseline.control_observation.model || obs.min_f !== baseline.control_observation.min_f || obs.max_f !== baseline.control_observation.max_f ||
        device <= Date.parse(baseline.control_observation.device_at)))
        throw new ControlRefusal("State changed or device clock did not advance. Prepare a new proposal.");
    if (plan.kind === "temperature") {
        if (flags.keep_warm || !Number.isInteger(plan.value) || plan.value%5!==0 || plan.value<165 || plan.value>500 || plan.value < obs.min_f || plan.value > obs.max_f)
            throw new ControlRefusal("Exact temperature must be within 165–500°F and effective device limits, with Keep Warm off. Use the native controller to resume first if needed.");
        // Session logic retains its tighter 10°F per-checkpoint rule and
        // authorization envelope. This is not relaxed by the direct path.
        if(plan.session_id&&Math.abs(plan.value-snapshot.setpoint_f)>10)
            throw new ControlRefusal("Automatic session temperature changes are limited to 10°F per checkpoint.");
        if (flags.super_smoke && (plan.value < (obs.model==="Ironwood XL"?165:185) || plan.value > 225))
            throw new ControlRefusal("Turn Super Smoke off before leaving the model-supported range (165–225°F on Ironwood XL).");
    } else if (plan.kind === "super_smoke" && plan.value) {
        // Traeger documents 165–225°F for Ironwood XL Super Smoke.
        // Other models retain the stricter 185°F lower bound until identified.
        if (flags.keep_warm || snapshot.setpoint_f < (obs.model==="Ironwood XL"?165:185) || snapshot.setpoint_f > 225)
            throw new ControlRefusal("Super Smoke requires Keep Warm off and model-supported setpoint (165–225°F on Ironwood XL).");
    } else if (plan.kind === "keep_warm") {
        if (flags.super_smoke) throw new ControlRefusal("Turn Super Smoke off first.");
        if (!plan.value && flags.keep_warm && (!Number.isInteger(plan.resume_f)||plan.resume_f%5!==0||plan.resume_f<165||plan.resume_f>500||plan.resume_f < obs.min_f || plan.resume_f > obs.max_f))
            throw new ControlRefusal("Expected resume temperature outside reported model limits.");
    }
    return plan.kind==="temperature" ? snapshot.setpoint_f===plan.value : flags[plan.kind]===plan.value;
}

/**
 * Find a corroborated resume setpoint from this same grill's recent manual
 * cook history. Every used sample must be connected, fault-free, within
 * the clock tolerance, and contiguous with no gap over ten minutes. At
 * least two distinct pre-hold device observations must agree. A missing,
 * conflicting or stale record is not a known resume value.
 * @returns {number|null} Observed preceding chamber setpoint, never guessed.
 */
export function inferResumeFromHistory(snapshot,history){
    const t=Date.parse(snapshot?.received_at),device=Date.parse(snapshot?.control_observation?.device_at);
    const validTemp=n=>Number.isInteger(n)&&n%5===0&&n>=165&&n<=500;
    const good=s=>s?.grill_id===snapshot.grill_id&&s.connected===true&&s.mode==="Manual Cook"&&s.reported_units==="F"&&s.control_observation?.reported_fault===false&&validTemp(s.setpoint_f)&&typeof s.reported_settings?.keep_warm==="boolean"&&s.reported_settings?.super_smoke===false&&Number.isFinite(Date.parse(s.received_at))&&Number.isFinite(Date.parse(s.control_observation?.device_at))&&Math.abs(Date.parse(s.received_at)-Date.parse(s.control_observation.device_at))<=120000;
    if(!good(snapshot)||snapshot.reported_settings.keep_warm!==true||!Array.isArray(history))return null;
    const ordered=history.filter(s=>s?.grill_id===snapshot.grill_id&&Date.parse(s.received_at)<=t&&t-Date.parse(s.received_at)<=3600000).sort((a,b)=>Date.parse(b.received_at)-Date.parse(a.received_at));
    let newerTime=t,newerDevice=device,newer=snapshot,prior=null;
    for(const s of ordered){
        const time=Date.parse(s.received_at),clock=Date.parse(s.control_observation?.device_at);
        if(!good(s)||newerTime-time>600000||clock>newerDevice)return null;
        if(clock===newerDevice){
            if(s.setpoint_f!==newer.setpoint_f||s.reported_settings.keep_warm!==newer.reported_settings.keep_warm)return null;
            continue;
        }
        if(newerDevice-clock>600000)return null;
        if(s.reported_settings.keep_warm){
            if(prior!==null||s.setpoint_f!==snapshot.setpoint_f)return null;
        }else{
            if(prior!==null)return s.setpoint_f===prior?prior:null;
            prior=s.setpoint_f;
        }
        newerTime=time;newerDevice=clock;newer=s;
    }
    return null;
}

/**
 * Verify read-back against actual typed state after submission. Require a
 * later device timestamp, correct operation, plausible manual state. For
 * Keep Warm both the flag and reported resume temperature (on disable) are
 * checked. Never claim that a verified flag proves food temperature.
 */
export function verifiedReadback(plan, before, after, now = Date.now()) {
    try {
        // Only an advancing native Cool Down or Shutdown state confirms
        // this command; offline or sleeping alone is not proof of completion.
        if(plan.kind==="shutdown"){
            const received=Date.parse(after?.received_at),device=Date.parse(after?.control_observation?.device_at);
            return after?.connected===true&&["Cool Down","Shutdown"].includes(after.mode)&&
                after.control_observation?.model===before.control_observation?.model&&
                after.control_observation?.reported_fault===false&&fresh(received)&&received<=now+1000&&now-received<=30000&&
                fresh(device)&&device>Date.parse(before.control_observation?.device_at)&&Math.abs(now-device)<=120000;
        }
        if (!after?.connected || after.mode !== "Manual Cook" || after.reported_units !== "F" ||
            !fresh(after.grill_f) || !fresh(after.setpoint_f) || after.setpoint_f<165 || after.setpoint_f>500 ||
            after.control_observation?.reported_fault !== false ||
            after.control_observation?.model!==before.control_observation?.model ||
            after.control_observation?.min_f!==before.control_observation?.min_f ||
            after.control_observation?.max_f!==before.control_observation?.max_f ||
            !fresh(Date.parse(after.received_at)) || now-Date.parse(after.received_at)>30000 ||
            !fresh(Date.parse(after.control_observation?.device_at)) ||
            Date.parse(after.control_observation.device_at)<=Date.parse(before.control_observation.device_at) ||
            Math.abs(now-Date.parse(after.control_observation.device_at))>120000) return false;
        const beforeFlags=before.reported_settings,afterFlags=after.reported_settings;
        if(plan.kind==="temperature")return after.setpoint_f===plan.value&&afterFlags?.super_smoke===beforeFlags.super_smoke&&afterFlags?.keep_warm===beforeFlags.keep_warm;
        if(afterFlags?.[plan.kind]!==plan.value)return false;
        if(plan.kind==="super_smoke")return after.setpoint_f===before.setpoint_f&&afterFlags.keep_warm===beforeFlags.keep_warm;
        if(afterFlags.super_smoke!==false)return false;
        return plan.value ? [165,180,before.setpoint_f].includes(after.setpoint_f) : after.setpoint_f===plan.resume_f;
    } catch { return false; }
}

/**
 * Return safe plan metadata only. Never serialize a bearer, signed URL, raw
 * MQTT payload or any other private upstream account state.
 */
function publicPlan(row, enabled, now) {
    if (!row) return {enabled, plan:null};
    const plan = JSON.parse(row.proposal), baseline = JSON.parse(row.baseline);
    return {enabled, plan:{id:row.plan_id,status:["pending","approved"].includes(row.status)&&row.expires_ms<=now?"expired":row.status,
        expires_at:new Date(row.expires_ms).toISOString(),requested:plan,
        baseline:{received_at:baseline.received_at,mode:baseline.mode,setpoint_f:baseline.setpoint_f,reported_settings:baseline.reported_settings,control_observation:baseline.control_observation},
        result:row.result?JSON.parse(row.result):null}};
}

/**
 * Fixed, owner-scoped command service. Dependencies are injected so tests
 * run entirely offline. Browser approval is not exposed through MCP.
 *
 * readFresh(grill) returns {snapshot, auth} from authorized passive telemetry.
 * All DB operations bind the gateway owner and grill; plan data is immutable.
 */
export async function controlAction(action, args, owner, env, deps, browserApproval = false) {
    const sessionAuthority=typeof deps.authorizeSession==="function"&&typeof deps.sessionId==="string";
    const enabled = sessionAuthority?env.WIFIRE_SESSION_CONTROL==="enabled":env.WIFIRE_SUPERVISED_CONTROL === "enabled";
    const now=deps.now?.()??Date.now();
    const id=args.grill_id;
    if (!owner || typeof id!=="string" || !/^[\w.-]{1,128}$/.test(id))
        throw new ControlRefusal("Authenticated owner and valid grill required.");
    // A status read never calls upstream or enables controls.
    const latest = () => env.DB.prepare("SELECT * FROM control_plans WHERE user_id=? AND grill_id=? ORDER BY created_ms DESC LIMIT 1").bind(owner,id).first();
    const exact = () => env.DB.prepare("SELECT * FROM control_plans WHERE user_id=? AND grill_id=? AND plan_id=?").bind(owner,id,args.plan_id).first();
    if (action==="status") return publicPlan(await latest(),enabled,now);
    if(!sessionAuthority && env.WIFIRE_SESSION_CONTROL==="enabled" && ["prepare","approve","apply"].includes(action)){
        const active=await env.DB.prepare("SELECT 1 FROM cook_sessions WHERE user_id=? AND grill_id=? AND status='active' AND expires_ms>?").bind(owner,id,now).first();
        if(active)throw new ControlRefusal("Stop the active cook session before a separate one-shot trial.");
    }
    if (action==="prepare") {
        const plan=parseAdjustment(args,sessionAuthority&&deps.timedMode===true);
        if(sessionAuthority){
            if(plan.kind==="shutdown")throw new ControlRefusal("Shutdown is not a cook-session direction.");
            plan.session_id=deps.sessionId;
        }
        const previous=await latest();
        if (previous && ["executing","uncertain"].includes(previous.status))
            throw new ControlRefusal("Prior adjustment outcome is uncertain or in progress. Check native controller before clearing.");
        const {snapshot}=await deps.readFresh(id,plan.confirmed_model);
        const preparedAt=deps.now?.()??Date.now();
        if(plan.kind==="keep_warm" && !plan.value && snapshot.reported_settings?.keep_warm===true){
            // Some controllers retain the native resume setpoint during hold.
            // Otherwise use our verified enable baseline or corroborated
            // contiguous history from the same grill. No guessed setpoint.
            const previousPlan=previous?.proposal?JSON.parse(previous.proposal):null;
            const previousBaseline=previous?.baseline?JSON.parse(previous.baseline):null;
            const priorEnable=previous?.status==="verified"&&previousPlan?.kind==="keep_warm"&&previousPlan.value===true&&preparedAt-previous.attempt_ms<=3600000?previousBaseline?.setpoint_f:null;
            const observed=snapshot.setpoint_f>180?snapshot.setpoint_f:priorEnable??inferResumeFromHistory(snapshot,await deps.readHistory?.(id));
            if(!Number.isInteger(observed)||observed<165||observed>500||observed%5!==0)
                throw new ControlRefusal("The previous cooking setpoint cannot be established from recent grill telemetry. Use the native controller to exit Keep Warm.");
            if(plan.resume_f!==null&&plan.resume_f!==observed)
                throw new ControlRefusal("Requested resume temperature does not match the observed previous setpoint. First authorize the actual native resume temperature, then request a separate exact setpoint if needed.");
            plan.resume_f=observed;
        }
        if (validateAdjustment(plan,snapshot,preparedAt)) return {enabled,plan:null,note:plan.kind==="shutdown"?"Native mode already indicates inactive or cooling; no command sent. Check the controller for actual cooldown completion.":"Already at requested setting. No command necessary."};
        // Replacing an unconsumed proposal revokes it. An atomic unique
        // partial index prevents a concurrent second active proposal.
        await env.DB.prepare("UPDATE control_plans SET status='cancelled' WHERE user_id=? AND grill_id=? AND status IN ('pending','approved')").bind(owner,id).run();
        const planId=crypto.randomUUID();
        await env.DB.prepare("INSERT INTO control_plans(user_id,grill_id,plan_id,created_ms,expires_ms,status,proposal,baseline) VALUES(?,?,?,?,?,'pending',?,?)")
            .bind(owner,id,planId,preparedAt,preparedAt+EXPIRY_MS,JSON.stringify(plan),JSON.stringify(snapshot)).run();
        return publicPlan(await latest(),enabled,preparedAt);
    }
    if (typeof args.plan_id !== "string") throw new ControlRefusal("Exact proposal ID required.");
    const row=await exact();
    if(!row)throw new ControlRefusal("No matching owner proposal.");
    if(action==="revoke"){
        await env.DB.prepare("UPDATE control_plans SET status='cancelled' WHERE user_id=? AND grill_id=? AND plan_id=? AND status IN ('pending','approved')").bind(owner,id,row.plan_id).run();
        return publicPlan(await exact(),enabled,now);
    }
    if(action==="reconcile"){
        // A delayed independent observation can resolve an acknowledged
        // write without retry. Unknown transport outcome stays uncertain.
        const prior=row.result?JSON.parse(row.result):null;
        if(row.status!=="uncertain"||!fresh(row.attempt_ms)||now-row.attempt_ms>45*60000||!(prior?.acknowledged===true||prior?.message?.startsWith("Write acknowledgement received")))
            return publicPlan(row,enabled,now);
        const plan=JSON.parse(row.proposal), before=prior.preflight??JSON.parse(row.baseline);
        const {snapshot:after}=await deps.readFresh(id,plan.confirmed_model);
        if(Date.parse(after.received_at)>Date.parse(prior.observed?.received_at??before.received_at)&&
            verifiedReadback(plan,before,after,deps.now?.()??Date.now())){
            const reconciled={received_at:after.received_at,mode:after.mode,setpoint_f:after.setpoint_f,reported_settings:after.reported_settings};
            await env.DB.prepare("UPDATE control_plans SET status='verified',result=? WHERE user_id=? AND grill_id=? AND plan_id=? AND status='uncertain'")
                .bind(JSON.stringify({...prior,reconciled,message:plan.kind==="shutdown"?"Native cooldown/shutdown mode verified on delayed read-back. Leave power connected until the cycle finishes.":"Delayed fresh read-back matches acknowledged request. No command resent."}),owner,id,row.plan_id).run();
        }
        return publicPlan(await exact(),enabled,deps.now?.()??Date.now());
    }
    if(action==="acknowledge"){
        if(!browserApproval || args.onsite!==true || args.native_checked!==true ||
            !(row.status==="uncertain" || (row.status==="executing" && now>row.expires_ms+60000)))
            throw new ControlRefusal("Check native controller onsite and acknowledge the uncertain outcome in the private dashboard.");
        await env.DB.prepare("UPDATE control_plans SET status='acknowledged' WHERE user_id=? AND grill_id=? AND plan_id=? AND status IN ('uncertain','executing')").bind(owner,id,row.plan_id).run();
        return publicPlan(await exact(),enabled,now);
    }
    if(!enabled)throw new ControlRefusal("Supervised hardware trial disabled. Ask the integration owner to enable a specific verified onsite trial; check proposal status again before applying.");
    if(row.expires_ms<=now)throw new ControlRefusal("Proposal expired. Prepare a new one.");
    if(action==="approve"){
        const plan=JSON.parse(row.proposal);
        const delegated=sessionAuthority&&plan.session_id===deps.sessionId;
        if(delegated)await deps.authorizeSession(plan,null);
        // Direct proposals require the browser confirmation; session-owned
        // proposals can only be approved by the server's finite session guard.
        if(row.status!=="pending" || (!delegated&&(plan.session_id||!browserApproval || args.onsite!==true || args.native_checked!==true ||
            args.exact_change!==true)))
            throw new ControlRefusal("Owner must review exact change onsite and confirm native support in private dashboard.");
        const updated=await env.DB.prepare("UPDATE control_plans SET status='approved' WHERE user_id=? AND grill_id=? AND plan_id=? AND status='pending' AND expires_ms>?").bind(owner,id,row.plan_id,now).run();
        if(updated.meta?.changes!==1)throw new ControlRefusal("Proposal no longer pending.");
        return publicPlan(await exact(),enabled,now);
    }
    if(action!=="apply" || row.status!=="approved")throw new ControlRefusal("Exact, unexpired owner-approved proposal required.");
    const plan=JSON.parse(row.proposal), baseline=JSON.parse(row.baseline);
    if(plan.session_id){
        if(!sessionAuthority||plan.session_id!==deps.sessionId)throw new ControlRefusal("Session plan cannot be applied outside its authorized session.");
        await deps.authorizeSession(plan,null);
    }else if(sessionAuthority)throw new ControlRefusal("Separate one-shot plan not authorized by cook session.");
    // Claim a single-use lock before any physical action. Deny if any earlier
    // execution is unresolved or any attempt was within the dwell period.
    const claimed=await env.DB.prepare("UPDATE control_plans SET status='executing',attempt_ms=? WHERE user_id=? AND grill_id=? AND plan_id=? AND status='approved' AND expires_ms>? AND NOT EXISTS (SELECT 1 FROM control_plans p WHERE p.user_id=? AND p.grill_id=? AND p.plan_id<>? AND (p.status IN ('executing','uncertain') OR p.attempt_ms>?))")
        .bind(now,owner,id,row.plan_id,now,owner,id,row.plan_id,plan.kind==="shutdown"?now+1:now-DWELL_MS).run();
    if(claimed.meta?.changes!==1)throw new ControlRefusal("Another adjustment, unresolved outcome or minimum dwell blocks this request. Wait at least two minutes and check proposal/native status; never resend an uncertain command.");
    let status,result,mayHaveSent=false,acknowledged=false,preflight=null;
    try {
        // Require a later device frame, not just a later MQTT receipt. The
        // live reader waits passively; validation below still fails closed.
        const {snapshot,auth}=await deps.readFresh(id,plan.confirmed_model,baseline.control_observation.device_at);
        const checkNow=deps.now?.()??Date.now();
        if(checkNow>=row.expires_ms || validateAdjustment(plan,snapshot,checkNow,baseline))
            throw new ControlRefusal("Proposal expired or setting already changed. No command sent.");
        // An attempt logged before the actual post protects against ambiguous
        // timeouts. No automatic retry regardless of provider response.
        // Dwell starts at the actual submission attempt, not the earlier
        // claim made before waiting for a new device observation.
        await env.DB.prepare("UPDATE control_plans SET attempt_ms=? WHERE user_id=? AND grill_id=? AND plan_id=? AND status='executing'")
            .bind(checkNow,owner,id,row.plan_id).run();
        if(plan.session_id)await deps.authorizeSession(plan,snapshot);
        if((deps.now?.()??Date.now())>=row.expires_ms)throw new ControlRefusal("Proposal expired before submission. No command sent.");
        preflight=snapshot; mayHaveSent=true;
        await (deps.submit??submitAdjustment)(id,auth.idToken,plan.kind,plan.value);
        acknowledged=true;
        const {snapshot:after}=await deps.readFresh(id,plan.confirmed_model);
        status=verifiedReadback(plan,snapshot,after,deps.now?.()??Date.now())?"verified":"uncertain";
        result={acknowledged:true,preflight:snapshot,message:status==="verified"?(plan.kind==="shutdown"?"Native cooldown/shutdown mode verified. Leave power connected and let the cycle finish.":"Requested setting independently reported after the write. Check native controller."):"Write acknowledgement received, but matching fresh read-back not confirmed. Check native controller; no retry.",
            observed:{received_at:after.received_at,mode:after.mode,setpoint_f:after.setpoint_f,reported_settings:after.reported_settings}};
    }catch(e){
        status=mayHaveSent?"uncertain":"rejected";
        // Only locally defined refusal messages can be exposed, never raw
        // upstream exceptions or account/transport details.
        const reason=e instanceof ControlRefusal?e.message:"A newer device timestamp or valid preflight was unavailable.";
        result={acknowledged,preflight,message:mayHaveSent?"Write outcome uncertain. Check native controller onsite; no retry.":`Preflight failed; no device command sent. ${reason}`};
    }
    await env.DB.prepare("UPDATE control_plans SET status=?,result=? WHERE user_id=? AND grill_id=? AND plan_id=? AND status='executing'")
        .bind(status,JSON.stringify(result),owner,id,row.plan_id).run();
    return publicPlan(await exact(),enabled,deps.now?.()??Date.now());
}
