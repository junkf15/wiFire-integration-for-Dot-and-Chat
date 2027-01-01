/**
 * One owner authorization per finite, physically supervised cook. A cloud
 * task may call step; no dependency on a browser remaining open. This is an
 * advisory/slow supervisory controller, not real-time grill safety logic.
 * It never ignites, shuts down or executes arbitrary raw commands.
 */
import { forecastCook } from "./cook-analytics.js";
import { controlAction, ControlRefusal } from "./supervised-control.js";

const MIN_STEP_MS=10*60000;
const MAX_STEP_GAP_MS=40*60000;
const MAX_SESSION_MS=6*3600000;
const within=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b;
const temp=n=>Number.isInteger(n)&&n%5===0&&within(n,165,500);
const failure=m=>new ControlRefusal(m);

/**
 * Validate immutable authorization envelope. The user approves the entire
 * plan once. Timed mode is deliberately selected if no probe exists; it
 * uses an owner-approved recipe setpoint and cannot infer doneness.
 */
export function parseCookSpec(args,now=Date.now()){
    const {grill_id,mode,probe_channel,target_f,finish_at,expires_at,min_f,max_f,timed_setpoint_f,timed_stages,allow_smoke,allow_warm,prefer_smoke,confirmed_model}=args;
    const finish=Date.parse(finish_at),expiry=Date.parse(expires_at);
    // Reject one condition at a time with the field, requirement and remedy.
    // Messages contain only fixed text; no credentials, raw telemetry or exceptions.
    if(!["probe","timed"].includes(mode)||typeof grill_id!=="string"||!grill_id)
        throw failure("Choose a grill and Cook mode: Probe guided or Timed recipe.");
    if(!temp(min_f))throw failure("Allowed minimum must be 165–500°F in 5°F steps. Enter a valid minimum.");
    if(!temp(max_f))throw failure("Allowed maximum must be 165–500°F in 5°F steps. Enter a valid maximum.");
    if(min_f>max_f)throw failure("Allowed minimum exceeds maximum. Lower the minimum or raise the maximum.");
    if(!Number.isFinite(finish)||finish<=now)
        throw failure("Desired cook completion must be a valid future date/time before resting.");
    if(!Number.isFinite(expiry)||expiry<finish||expiry>now+MAX_SESSION_MS)
        throw failure("Authorization ends must be at or after the desired finish and within 6 hours from now. Choose a shorter authorization.");
    if(mode==="probe"&&(typeof probe_channel!=="string"||!probe_channel||probe_channel.length>100))
        throw failure("Probe mode needs a confirmed probe channel (1–100 characters). Enter the exact connected channel from the probe cards, or select Timed recipe if no probe is available.");
    // The food target is a recipe preference chosen by the cook, not a USDA
    // threshold enforced by software. A finite numeric input is the only
    // target constraint; chamber, live sensor and write limits remain separate.
    if(mode==="probe"&&!Number.isFinite(target_f))
        throw failure("Enter a numeric probe target in °F.");
    if(mode==="timed"&&(!temp(timed_setpoint_f)||!within(timed_setpoint_f,min_f,max_f)))
        throw failure("Timed mode requires a recipe setpoint of 165–500°F in 5°F steps, within the allowed range. Correct the setpoint or envelope.");
    // Optional recipe stage transitions are absolute owner-approved times.
    // A no-probe recipe can progress without inventing a core temperature.
    // Limit stage count and reject unordered, out-of-envelope or late stages.
    const stages=[];
    if(timed_stages!==undefined&&timed_stages!==null){
        if(mode!=="timed"||!Array.isArray(timed_stages)||timed_stages.length>8)
            throw failure("Timed stages are available only in timed mode (up to eight).");
        let preceding=now;
        for(const stage of timed_stages){
            const start=Date.parse(stage?.start_at);
            if(!Number.isFinite(start)||start<=preceding||start>=finish||
                !temp(stage?.setpoint_f)||!within(stage.setpoint_f,min_f,max_f))
                throw failure("Timed stages must have increasing future start times before finish and setpoints within the approved range.");
            stages.push({start_ms:start,setpoint_f:stage.setpoint_f});
            preceding=start;
        }
    }
    if(typeof allow_smoke!=="boolean"||typeof allow_warm!=="boolean"||typeof prefer_smoke!=="boolean")
        throw failure("Explicit mode permissions required. Set each smoke and warm permission to on or off.");
    if(prefer_smoke&&!allow_smoke)
        throw failure("Prefer Super Smoke requires Allow Super Smoke. Uncheck preference or explicitly authorize the verified feature.");
    if(allow_warm&&min_f>165)
        throw failure("Keep Warm permission requires Allowed minimum of 165°F. Lower the minimum or uncheck Allow Keep Warm.");
    if(confirmed_model!==undefined&&confirmed_model!==null&&confirmed_model!=="Ironwood XL")
        throw failure("Choose a supported exact confirmed model. Use the recognized account model or select Ironwood XL only if verified onsite.");
    return {grill_id,mode,probe_channel:mode==="probe"?probe_channel:null,target_f:mode==="probe"?target_f:null,
        finish_ms:finish,expires_ms:expiry,min_f,max_f,timed_setpoint_f:mode==="timed"?timed_setpoint_f:null,
        timed_stages:stages,allow_smoke,allow_warm,prefer_smoke,confirmed_model:confirmed_model??null};
}

/** Compact native settings fingerprint; changed external state pauses. */
export function fingerprint(s){
    return {setpoint_f:s?.setpoint_f,super_smoke:s?.reported_settings?.super_smoke,keep_warm:s?.reported_settings?.keep_warm};
}
const same=(a,b)=>a?.setpoint_f===b?.setpoint_f&&a?.super_smoke===b?.super_smoke&&a?.keep_warm===b?.keep_warm;

/**
 * Validate fresh connected manual-cook state, independent of forecast.
 * Timed mode doesn't require a probe. A lost approved probe never silently
 * transitions a probe-driven session into timed mode.
 */
function verifyLive(spec,s,now){
    const device=Date.parse(s?.control_observation?.device_at),receipt=Date.parse(s?.received_at);
    const obs=s?.control_observation;
    // Keep every original gate, but identify the first failed condition and
    // tell the owner what to check rather than guessing from historical cards.
    if(!s?.connected)throw failure("Grill is not connected. Check WiFIRE on the native controller and read live temperatures.");
    if(s.mode!=="Manual Cook")throw failure("Grill is not in Manual Cook. Start the cook locally and confirm Manual Cook in the native app; remote ignition is not supported.");
    if(s.reported_units!=="F")throw failure("Grill must report Fahrenheit. Check native temperature units.");
    if(!within(now-receipt,-1000,30000)||!within(now-device,-10000,120000))
        throw failure("Fresh device time is unavailable. Check WiFIRE connection and native controller, then read live temperatures again.");
    if(obs?.reported_fault!==false)throw failure("Grill fault state is not clear. Inspect and resolve any native alerts before preparing another cook.");
    if(!Number.isFinite(obs?.min_f)||!Number.isFinite(obs?.max_f)||obs.min_f>=obs.max_f)
        throw failure("Device temperature limits are unknown. Confirm the exact supported model in the dashboard; otherwise use native controls.");
    if(!within(s.setpoint_f,spec.min_f,spec.max_f))
        throw failure("Current native setpoint is outside the requested cook range. Choose an envelope that includes the current setpoint, or adjust it safely on the native controller.");
    if(spec.min_f<obs.min_f||spec.max_f>obs.max_f)
        throw failure("Requested cook range exceeds effective device/model limits. Choose a range within the reported limits.");
    if(!within(s.setpoint_f,obs.min_f,obs.max_f))
        throw failure("Native setpoint is outside effective device limits. Check model and native settings before continuing.");
    if(!within(s.grill_f,s.setpoint_f-65,s.setpoint_f+65))
        throw failure("Chamber temperature is unavailable or more than 65°F from the setpoint. Let the grill stabilize and read live again.");
    if(Number.isFinite(s.pellets_pct)&&s.pellets_pct<=15)
        throw failure("Pellets are at or below 15%. Refill safely onsite and recheck the native hopper indicator.");
    if(typeof s.reported_settings?.super_smoke!=="boolean"||typeof s.reported_settings?.keep_warm!=="boolean")
        throw failure("Super Smoke or Keep Warm telemetry is unknown. Check both native indicators and refresh live readings.");

    if(spec.mode==="probe"){
        const probe=(s.probes??[]).find(p=>p.channel===spec.probe_channel);
        if(!probe?.connected||!within(probe.temperature_f,32,250))throw failure("Approved probe unavailable or outside 32–250°F. Check the exact channel and connection on the native controller; prepare a new timed plan only if intentionally cooking without a probe.");
    }
}

/**
 * A deterministic, conservative one-step policy; no unconstrained LLM
 * temperatures. Authorized directives take priority, then smoke preference,
 * then timing. ±10°F max, 5°F increments, 15-minute ETA deadband.
 */
export function chooseCookAction(spec,snapshot,samples,now,direction=null){
    const flags=snapshot.reported_settings, current=snapshot.setpoint_f;
    // The reviewed Ironwood XL supports Super Smoke all the way down to 165°F.
    const smokeMin=snapshot.control_observation?.model==="Ironwood XL"?165:185;
    if(now>=spec.finish_ms)return {reason:"Estimated finish deadline reached; verify food with thermometer",complete:true};
    if(spec.mode==="probe"){
        const probe=(snapshot.probes??[]).find(p=>p.channel===spec.probe_channel&&p.connected);
        if(probe&&probe.temperature_f>=spec.target_f)return {reason:"Probe target reached; verify doneness independently",complete:true};
    }
    if(direction){
        if(direction.kind==="keep_warm"&&!spec.allow_warm)return {reason:"Keep Warm not authorized"};
        if(direction.kind==="super_smoke"&&!spec.allow_smoke)return {reason:"Super Smoke not authorized"};
        if(direction.kind==="keep_warm"&&direction.value===true&&!direction.food_verified)
            return {reason:"Owner must verify food doneness before holding"};
        if(direction.kind==="temperature"){
            if(!temp(direction.value)||!within(direction.value,spec.min_f,spec.max_f))return {reason:"Direction exceeds authorized range"};
            if(flags.keep_warm)return {reason:"Resume from Keep Warm first"};
            const value=current+Math.sign(direction.value-current)*Math.min(10,Math.abs(direction.value-current));
            if(flags.super_smoke&&(value<smokeMin||value>225))return spec.allow_smoke?{kind:"super_smoke",value:false,reason:"Disable smoke before changing range"}:{reason:"Smoke mode restricts temperature"};
            // A temperature direction remains the chosen target until replaced or resumed.
            return value===current?{reason:"Holding explicit owner setpoint"}:{kind:"temperature",value,reason:"Explicit authorized direction"};
        }
        if(direction.kind==="super_smoke"&&direction.value===true&&!within(current,smokeMin,225))
            return chooseCookAction({...spec,prefer_smoke:true},snapshot,samples,now,null);
        if(flags[direction.kind]===direction.value){
            if(direction.kind==="super_smoke")return chooseCookAction({...spec,prefer_smoke:direction.value},snapshot,samples,now,null);
            return {reason:"Direction already satisfied",direction_done:true};
        }
        return {...direction,reason:"Explicit authorized setting direction",direction_done:direction.kind!=="super_smoke"};
    }
    if(flags.keep_warm)return {reason:"Holding; no automatic heating changes"};
    let desired;
    if(spec.mode==="probe"){
        const probe=(snapshot.probes??[]).find(p=>p.channel===spec.probe_channel&&p.connected);
        if(!probe)return {reason:"Probe unavailable",pause:true};
        if(probe.temperature_f>=spec.target_f)return {reason:"Probe target reached; verify doneness independently",complete:true};
        const f=forecastCook(samples,now,spec.target_f).find(x=>x.channel===spec.probe_channel);
        if(!f?.eta||!Number.isFinite(f.k_per_hour))return {reason:"Waiting for reliable stable-setpoint forecast"};
        const error=(f.eta-spec.finish_ms)/60000;
        if(Math.abs(error)<=15)return {reason:"Within forecast tolerance"};
        const remaining=(spec.finish_ms-now)/3600000;
        const decay=Math.exp(-f.k_per_hour*remaining);
        if(!Number.isFinite(decay)||1-decay<.01)return {reason:"Insufficient time; verify schedule manually"};
        desired=(spec.target_f-probe.temperature_f*decay)/(1-decay);
    }else{
        // The owner-approved timed recipe setpoint is not derived from
        // nonexistent core temperature. Completion means elapsed time only.
        desired=(spec.timed_stages??[]).filter(stage=>stage.start_ms<=now).at(-1)?.setpoint_f??spec.timed_setpoint_f;
    }
    desired=Math.max(spec.min_f,Math.min(spec.max_f,5*Math.round(desired/5)));
    desired=current+Math.sign(desired-current)*Math.min(10,Math.abs(desired-current));
    if(flags.super_smoke&&(desired<smokeMin||desired>225)){
        return spec.allow_smoke?{kind:"super_smoke",value:false,reason:"Disable smoke before moving outside range"}:{reason:"Smoke mode restricts temperature"};
    }
    if(!flags.super_smoke&&spec.allow_smoke&&spec.prefer_smoke&&within(current,smokeMin,225)&&within(desired,smokeMin,225))
        return {kind:"super_smoke",value:true,reason:"Authorized smoke preference"};
    return desired===current?{reason:"Hold authorized setpoint"}:{kind:"temperature",value:desired,reason:spec.mode==="timed"?"Timed recipe setpoint":"Bounded finish-time forecast adjustment"};
}

function summary(row,enabled,now){
    if(!row)return {enabled,session:null};
    return {enabled,session:{id:row.session_id,status:row.status==="active"&&now>=row.expires_ms?"expired":row.status,
        spec:JSON.parse(row.spec),expected:row.expected?JSON.parse(row.expected):null,
        direction:row.directive?JSON.parse(row.directive):null,last_step_at:row.last_step_ms?new Date(row.last_step_ms).toISOString():null,next_checkpoint_at:row.status==="active"&&now<row.expires_ms?new Date(Math.min(row.expires_ms,Math.max(now,(row.last_step_ms??now-MIN_STEP_MS)+MIN_STEP_MS))).toISOString():null,result:row.result?JSON.parse(row.result):null}};
}

/**
 * Durable cook session service. Prepare/status/stop/direction are local.
 * Browser-only single activation confirms onsite supervision; only server
 * code can convey session authority to the one-shot control transport.
 * Runtime flag and hardware capability flags must be explicitly approved.
 */
export async function cookSessionAction(action,args,owner,env,deps,browser=false){
    const now=deps.now?.()??Date.now(),id=args.grill_id,enabled=env.WIFIRE_SESSION_CONTROL==="enabled";
    if(!owner||typeof id!=="string"||!/^[-\w.]{1,128}$/.test(id))throw failure("Authenticated grill required.");
    const latest=()=>env.DB.prepare("SELECT * FROM cook_sessions WHERE user_id=? AND grill_id=? ORDER BY created_ms DESC LIMIT 1").bind(owner,id).first();
    const exact=()=>env.DB.prepare("SELECT * FROM cook_sessions WHERE user_id=? AND grill_id=? AND session_id=?").bind(owner,id,args.session_id).first();
    const result=async row=>summary(row,enabled,deps.now?.()??Date.now());
    if(action==="status")return result(await latest());
    if(action==="prepare"){
        const spec=parseCookSpec(args,now);
        const {snapshot}=await deps.readFresh(id,spec.confirmed_model);
        verifyLive(spec,snapshot,deps.now?.()??Date.now());
        const adjustment=await controlAction("status",{grill_id:id},owner,env,deps);
        if(adjustment.plan?.status==="uncertain"){
            const reconciled=await controlAction("reconcile",{grill_id:id,plan_id:adjustment.plan.id},owner,env,deps);
            if(reconciled.plan?.status!=="verified")throw failure("Prior adjustment uncertain. Check native controller and acknowledge before arming a cook.");
        }else if(adjustment.plan&&["pending","approved","executing"].includes(adjustment.plan.status))
            throw failure("A separate one-shot proposal is pending or in progress. Check its status and revoke it if safe; verify native state before clearing an uncertain outcome.");
        if(spec.allow_smoke&&env.WIFIRE_VERIFIED_SUPER_SMOKE!=="yes")throw failure("Super Smoke writes require separately verified hardware acceptance. Uncheck Allow Super Smoke and Prefer Super Smoke, or arrange a separate onsite capability trial.");
        if(spec.allow_warm&&env.WIFIRE_VERIFIED_KEEP_WARM!=="yes")throw failure("Keep Warm writes require separately verified hardware acceptance. Uncheck Allow Keep Warm or arrange a separate onsite capability trial.");
        const prior=await latest();
        if(prior?.status==="active"&&prior.expires_ms>now)throw failure("Stop the active cook before replacing authorization.");
        await env.DB.prepare("UPDATE cook_sessions SET status='stopped' WHERE user_id=? AND grill_id=? AND status IN ('draft','active')").bind(owner,id).run();
        const sessionId=crypto.randomUUID();
        await env.DB.prepare("INSERT INTO cook_sessions(user_id,grill_id,session_id,created_ms,expires_ms,status,spec,expected) VALUES(?,?,?,?,?,'draft',?,?)")
            .bind(owner,id,sessionId,now,spec.expires_ms,JSON.stringify(spec),JSON.stringify(fingerprint(snapshot))).run();
        // Return the precise newly created draft, not another request's latest
        // row; an explicit browser authorization must use its exact ID.
        return result(await env.DB.prepare("SELECT * FROM cook_sessions WHERE user_id=? AND grill_id=? AND session_id=?").bind(owner,id,sessionId).first());
    }
    const row=await exact();
    if(!row)throw failure("Exact cook session required. Check current cook plan or prepare a new draft.");
    const spec=JSON.parse(row.spec), expected=JSON.parse(row.expected);
    const update=async(status,message)=>env.DB.prepare("UPDATE cook_sessions SET status=?,result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status IN ('draft','active')").bind(status,JSON.stringify({message}),owner,id,row.session_id).run();
    if(action==="stop"){
        await update("stopped","Owner stopped future writes; native grill remains at last setting.");
        return result(await exact());
    }
    if(!enabled)throw failure("Session control runtime disabled; no physical write. Ask the integration owner to enable this specific onsite cook, then check the current plan again.");
    if(row.expires_ms<=now)throw failure("Cook authorization expired. Prepare a new future cook plan and review it again.");
    if(action==="activate"){
        if(!browser||args.authorize!==true||row.status!=="draft")throw failure("Owner must authorize the exact finite cook once on the private dashboard.");
        const {snapshot}=await deps.readFresh(id,spec.confirmed_model);
        verifyLive(spec,snapshot,deps.now?.()??Date.now());
        if((deps.now?.()??Date.now())>=spec.finish_ms)throw failure("Cook finish time has passed; prepare a new plan.");
        if(!same(expected,fingerprint(snapshot)))throw failure("Native settings changed; prepare again.");
        await env.DB.prepare("UPDATE cook_sessions SET status='active' WHERE user_id=? AND grill_id=? AND session_id=? AND status='draft' AND expires_ms>?").bind(owner,id,row.session_id,now).run();
        return result(await exact());
    }
    if(row.status!=="active")throw failure("Cook session not active. Check its status; prepare and authorize a new plan if appropriate.");
    if(action==="direction"){
        const {kind,value,food_verified,resume_f}=args;
        if(kind==="resume_plan"){
            if(value!==true)throw failure("Resume plan requires true.");
            await env.DB.prepare("UPDATE cook_sessions SET directive=NULL WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(owner,id,row.session_id).run();
            return result(await exact());
        }
        if(kind==="temperature"&&(!temp(value)||!within(value,spec.min_f,spec.max_f)))throw failure("Direction outside approved range.");
        if(kind==="super_smoke"&&(!spec.allow_smoke||typeof value!=="boolean"))throw failure("Super Smoke not authorized.");
        if(kind==="keep_warm"&&(!spec.allow_warm||typeof value!=="boolean"||
            (value===true&&food_verified!==true)||(value===false&&(!temp(resume_f)||!within(resume_f,spec.min_f,spec.max_f)))))throw failure("Hold/resume requires authorized mode and independently verified food or resume temperature.");
        if(!["temperature","super_smoke","keep_warm"].includes(kind))throw failure("Unknown direction.");
        await env.DB.prepare("UPDATE cook_sessions SET directive=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({kind,value,food_verified:food_verified===true,resume_f:resume_f??null}),owner,id,row.session_id).run();
        return result(await exact());
    }
    if(action!=="step")throw failure("Unsupported cook session operation.");
    // Claim at most one step per 10 min; target a 15-minute schedule. A missed scheduled deadline pauses,
    // rather than catching up with stacked writes. User may reauthorize.
    if(now-(row.last_step_ms??row.created_ms)>MAX_STEP_GAP_MS){
        await update("paused","Background checkpoint missed; no further writes until owner reauthorizes.");
        return result(await exact());
    }
    const claim=await env.DB.prepare("UPDATE cook_sessions SET last_step_ms=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active' AND expires_ms>? AND (last_step_ms IS NULL OR last_step_ms<=?)").bind(now,owner,id,row.session_id,now,now-MIN_STEP_MS).run();
    if(claim.meta?.changes!==1)return result(await exact());
    try{
        const {snapshot}=await deps.readFresh(id,spec.confirmed_model);
        verifyLive(spec,snapshot,deps.now?.()??Date.now());
        // Resolve a previous acknowledged but delayed reading before any
        // new action. No retry or blind write on uncertain transport.
        const previous=await controlAction("status",{grill_id:id},owner,env,deps);
        if(previous.plan?.status==="uncertain"){
            const recovered=await controlAction("reconcile",{grill_id:id,plan_id:previous.plan.id},owner,env,deps);
            if(recovered.plan?.status!=="verified"||previous.plan.requested.session_id!==row.session_id){
                await update("paused","Prior adjustment requires native review.");return result(await exact());
            }
            // Reconciled actual settings are now the last verified state.
            const actual=recovered.plan.result.reconciled;
            await env.DB.prepare("UPDATE cook_sessions SET expected=?,result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({setpoint_f:actual.setpoint_f,super_smoke:actual.reported_settings.super_smoke,keep_warm:actual.reported_settings.keep_warm}),JSON.stringify({message:"Delayed readback verified; no additional command this checkpoint."}),owner,id,row.session_id).run();
            return result(await exact());
        }
        if(previous.plan&&["pending","approved","executing"].includes(previous.plan.status)){
            await update("paused","Unresolved separate adjustment; native review needed.");return result(await exact());
        }
        if(!same(expected,fingerprint(snapshot))){await update("paused","Native settings changed. No further automatic writes.");return result(await exact());}
        const samples=await deps.readHistory(id),direction=row.directive?JSON.parse(row.directive):null;
        const decision=chooseCookAction(spec,snapshot,samples,deps.now?.()??Date.now(),direction);
        if(decision.pause||decision.complete){await update(decision.pause?"paused":"completed",decision.reason);return result(await exact());}
        if(!decision.kind){
            await env.DB.prepare("UPDATE cook_sessions SET result=?,directive=CASE WHEN directive IS ? THEN ? ELSE directive END WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({message:decision.reason}),row.directive,decision.direction_done?null:row.directive,owner,id,row.session_id).run();return result(await exact());
        }
        // Internal-only authority callback is re-read immediately before post.
        // Caller cannot supply session IDs or authorization through tool input.
        // Reuse the just-read authorized snapshot once for internal prepare;
        // the actual apply still requires a strictly newer independent device
        // frame. This avoids a redundant third MQTT connection before write.
        let useInitial=true;
        const sessionDeps={...deps,sessionId:row.session_id,timedMode:spec.mode==="timed",
            readFresh:async(grillId,model,afterDeviceAt=null)=>{
                if(useInitial&&afterDeviceAt===null&&grillId===id&&model===spec.confirmed_model){
                    useInitial=false;return {snapshot,auth:null};
                }
                useInitial=false;return deps.readFresh(grillId,model,afterDeviceAt);
            },
            authorizeSession:async(plan,before)=>{
                const current=await exact(), at=deps.now?.()??Date.now();
                if(current?.status!=="active"||current.directive!==row.directive||at>=current.expires_ms||env.WIFIRE_SESSION_CONTROL!=="enabled"||
                    plan.session_id!==row.session_id||plan.grill_id!==id||plan.probe_channel!==spec.probe_channel||
                    plan.confirmed_model!==spec.confirmed_model||before&&!same(JSON.parse(current.expected),fingerprint(before)))
                    throw failure("Cook authorization no longer applies.");
                if(at>=spec.finish_ms)throw failure("Timed finish reached while waiting for fresh telemetry. No command sent; verify food onsite.");
                if(before&&spec.mode==="probe"&&(before.probes??[]).some(p=>p.channel===spec.probe_channel&&p.connected&&p.temperature_f>=spec.target_f))throw failure("Probe target reached during preflight. No command sent; verify food onsite.");
                if(plan.kind==="temperature"&&(!within(plan.value,spec.min_f,spec.max_f)||before&&Math.abs(plan.value-before.setpoint_f)>10))throw failure("Temperature outside authorized session.");
                if(plan.kind==="super_smoke"&&(!spec.allow_smoke||env.WIFIRE_VERIFIED_SUPER_SMOKE!=="yes"))throw failure("Super Smoke unverified or not authorized.");
                if(plan.kind==="keep_warm"&&(!spec.allow_warm||env.WIFIRE_VERIFIED_KEEP_WARM!=="yes"||!direction||direction.kind!=="keep_warm"||direction.value!==plan.value||plan.value&&!direction.food_verified))throw failure("Keep Warm not authorized or verified.");
            }};
        const prep=await controlAction("prepare",{grill_id:id,kind:decision.kind,value:decision.value,probe_channel:spec.probe_channel,confirmed_model:spec.confirmed_model,resume_f:decision.resume_f},owner,env,sessionDeps);
        if(!prep.plan)throw failure("No matching prepared adjustment.");
        await controlAction("approve",{grill_id:id,plan_id:prep.plan.id},owner,env,sessionDeps);
        const applied=await controlAction("apply",{grill_id:id,plan_id:prep.plan.id},owner,env,sessionDeps);
        const o=applied.plan?.result?.observed;
        if(applied.plan?.status==="verified"&&o){
            const next={setpoint_f:o.setpoint_f,super_smoke:o.reported_settings.super_smoke,keep_warm:o.reported_settings.keep_warm};
            await env.DB.prepare("UPDATE cook_sessions SET expected=?,directive=CASE WHEN directive IS ? THEN ? ELSE directive END,result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify(next),row.directive,decision.direction_done?null:row.directive,JSON.stringify({message:decision.reason,adjustment:applied.plan}),owner,id,row.session_id).run();
        }else if(applied.plan?.status==="uncertain"){
            // Remain active solely to reconcile next read; unknown write is
            // never retried, and no additional action until exact evidence.
            await env.DB.prepare("UPDATE cook_sessions SET result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({message:"Waiting for delayed readback; no retry",adjustment:applied.plan}),owner,id,row.session_id).run();
        }else{
            // Preserve the sanitized underlying refusal from the audit plan so
            // the owner can diagnose the issue without another approval loop.
            const message=applied.plan?.result?.message??"Adjustment refused; check native controller.";
            // A passive-read timeout before any post is not an uncertain
            // device write. Permit one later fresh checkpoint, never replay
            // the rejected proposal. Any intervening external setting or
            // second missed preflight pauses the session.
            const previousResult=row.result?JSON.parse(row.result):null;
            if(applied.plan?.status==="rejected"&&applied.plan.result?.acknowledged===false&&
                message.includes("A newer device timestamp or valid preflight was unavailable")&&previousResult?.preflight_deferred!==true){
                await env.DB.prepare("UPDATE cook_sessions SET result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({message:"Fresh preflight time unavailable. No command sent; await next scheduled fresh checkpoint.",preflight_deferred:true,adjustment:applied.plan}),owner,id,row.session_id).run();
            }else await update("paused",message);
        }
    }catch(e){await update("paused",e instanceof ControlRefusal?e.message:"Cook checkpoint failed; no further writes. Verify native controller.");}
    return result(await exact());
}
