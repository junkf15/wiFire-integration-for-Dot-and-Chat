/**
 * One owner authorization per finite, physically supervised cook. A cloud
 * task may call step; no dependency on a browser remaining open. This is an
 * advisory/slow supervisory controller, not real-time grill safety logic.
 * It never ignites, shuts down or executes arbitrary raw commands.
 */
import { forecastCook } from "./cook-analytics.js";
import { controlAction, ControlRefusal } from "./supervised-control.js";

const MIN_STEP_MS=25*60000;
const MAX_SESSION_MS=6*3600000;
const within=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b;
const temp=n=>Number.isInteger(n)&&n%5===0&&within(n,165,350);
const failure=m=>new ControlRefusal(m);

/**
 * Validate immutable authorization envelope. The user approves the entire
 * plan once. Timed mode is deliberately selected if no probe exists; it
 * uses an owner-approved recipe setpoint and cannot infer doneness.
 */
export function parseCookSpec(args,now=Date.now()){
    const {grill_id,mode,probe_channel,target_f,finish_at,expires_at,min_f,max_f,timed_setpoint_f,allow_smoke,allow_warm,prefer_smoke,confirmed_model}=args;
    const finish=Date.parse(finish_at),expiry=Date.parse(expires_at);
    if(!["probe","timed"].includes(mode)||typeof grill_id!=="string"||!grill_id||
        !temp(min_f)||!temp(max_f)||min_f>max_f|| !Number.isFinite(finish)||!Number.isFinite(expiry)||
        finish<=now||expiry<finish||expiry>now+MAX_SESSION_MS)
        throw failure("Choose a valid cook mode, 165–350°F temperature envelope and future finish/expiry (max 6 hours).");
    if(mode==="probe"&&(typeof probe_channel!=="string"||!probe_channel||probe_channel.length>100||!within(target_f,145,205)))
        throw failure("Probe mode needs a confirmed probe and owner-selected target of 145–205°F; independently verify recipe food safety.");
    if(mode==="timed"&&(!temp(timed_setpoint_f)||!within(timed_setpoint_f,min_f,max_f)))
        throw failure("Timed mode requires an explicitly approved recipe chamber setpoint within the envelope.");
    if(typeof allow_smoke!=="boolean"||typeof allow_warm!=="boolean"||typeof prefer_smoke!=="boolean"|| (prefer_smoke&&!allow_smoke)||(allow_warm&&min_f>165))
        throw failure("Explicit mode permissions required.");
    if(confirmed_model!==undefined&&confirmed_model!==null&&confirmed_model!=="Ironwood XL")throw failure("Choose a supported exact confirmed model.");
    return {grill_id,mode,probe_channel:mode==="probe"?probe_channel:null,target_f:mode==="probe"?target_f:null,
        finish_ms:finish,expires_ms:expiry,min_f,max_f,timed_setpoint_f:mode==="timed"?timed_setpoint_f:null,
        allow_smoke,allow_warm,prefer_smoke,confirmed_model:confirmed_model??null};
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
    if(!s?.connected||s.mode!=="Manual Cook"||s.reported_units!=="F"||
        !within(now-receipt,-1000,30000)||!within(now-device,-10000,120000)||obs?.reported_fault!==false||
        !Number.isFinite(obs?.min_f)||!Number.isFinite(obs?.max_f)||obs.min_f>=obs.max_f||
        !within(s.setpoint_f,spec.min_f,spec.max_f)||!within(s.setpoint_f,obs.min_f,obs.max_f)||
        !within(s.grill_f, s.setpoint_f-65,s.setpoint_f+65)|| (Number.isFinite(s.pellets_pct)&&s.pellets_pct<=15)||
        typeof s.reported_settings?.super_smoke!=="boolean"||typeof s.reported_settings?.keep_warm!=="boolean")
        throw failure("Live state is not ready for the authorized cook. Check on-site native controller.");
    if(spec.mode==="probe"){
        const probe=(s.probes??[]).find(p=>p.channel===spec.probe_channel);
        if(!probe?.connected||!within(probe.temperature_f,32,250))throw failure("Approved probe unavailable; cook paused.");
    }
}

/**
 * A deterministic, conservative one-step policy; no unconstrained LLM
 * temperatures. Authorized directives take priority, then smoke preference,
 * then timing. ±10°F max, 5°F increments, 15-minute ETA deadband.
 */
export function chooseCookAction(spec,snapshot,samples,now,direction=null){
    const flags=snapshot.reported_settings, current=snapshot.setpoint_f;
    if(direction){
        if(direction.kind==="keep_warm"&&!spec.allow_warm)return {reason:"Keep Warm not authorized"};
        if(direction.kind==="super_smoke"&&!spec.allow_smoke)return {reason:"Super Smoke not authorized"};
        if(direction.kind==="keep_warm"&&direction.value===true&&!direction.food_verified)
            return {reason:"Owner must verify food doneness before holding"};
        if(direction.kind==="temperature"){
            if(!temp(direction.value)||!within(direction.value,spec.min_f,spec.max_f))return {reason:"Direction exceeds authorized range"};
            if(flags.keep_warm)return {reason:"Resume from Keep Warm first"};
            const value=current+Math.sign(direction.value-current)*Math.min(10,Math.abs(direction.value-current));
            if(flags.super_smoke&&(value<185||value>225))return spec.allow_smoke?{kind:"super_smoke",value:false,reason:"Disable smoke before changing range"}:{reason:"Smoke mode restricts temperature"};
            return value===current?{reason:"Direction already satisfied",direction_done:true}:{kind:"temperature",value,reason:"Explicit authorized direction",direction_done:value===direction.value};
        }
        if(flags[direction.kind]===direction.value)return {reason:"Direction already satisfied",direction_done:true};
        return {...direction,reason:"Explicit authorized setting direction",direction_done:true};
    }
    if(flags.keep_warm)return {reason:"Holding; no automatic heating changes"};
    if(now>=spec.finish_ms)return {reason:"Estimated finish deadline reached; verify food with thermometer",complete:true};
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
        desired=spec.timed_setpoint_f;
    }
    desired=Math.max(spec.min_f,Math.min(spec.max_f,5*Math.round(desired/5)));
    desired=current+Math.sign(desired-current)*Math.min(10,Math.abs(desired-current));
    if(flags.super_smoke&&(desired<185||desired>225)){
        return spec.allow_smoke?{kind:"super_smoke",value:false,reason:"Disable smoke before moving outside range"}:{reason:"Smoke mode restricts temperature"};
    }
    if(!flags.super_smoke&&spec.allow_smoke&&spec.prefer_smoke&&within(current,185,225)&&within(desired,185,225))
        return {kind:"super_smoke",value:true,reason:"Authorized smoke preference"};
    return desired===current?{reason:"Hold authorized setpoint"}:{kind:"temperature",value:desired,reason:spec.mode==="timed"?"Timed recipe setpoint":"Bounded finish-time forecast adjustment"};
}

function summary(row,enabled,now){
    if(!row)return {enabled,session:null};
    return {enabled,session:{id:row.session_id,status:row.status==="active"&&now>=row.expires_ms?"expired":row.status,
        spec:JSON.parse(row.spec),expected:row.expected?JSON.parse(row.expected):null,
        direction:row.directive?JSON.parse(row.directive):null,last_step_at:row.last_step_ms?new Date(row.last_step_ms).toISOString():null,result:row.result?JSON.parse(row.result):null}};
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
            throw failure("Clear the separate one-shot proposal first.");
        if(spec.allow_smoke&&env.WIFIRE_VERIFIED_SUPER_SMOKE!=="yes")throw failure("Super Smoke writes require separately verified hardware acceptance.");
        if(spec.allow_warm&&env.WIFIRE_VERIFIED_KEEP_WARM!=="yes")throw failure("Keep Warm writes require separately verified hardware acceptance.");
        const prior=await latest();
        if(prior?.status==="active"&&prior.expires_ms>now)throw failure("Stop the active cook before replacing authorization.");
        await env.DB.prepare("UPDATE cook_sessions SET status='stopped' WHERE user_id=? AND grill_id=? AND status IN ('draft','active')").bind(owner,id).run();
        const sessionId=crypto.randomUUID();
        await env.DB.prepare("INSERT INTO cook_sessions(user_id,grill_id,session_id,created_ms,expires_ms,status,spec,expected) VALUES(?,?,?,?,?,'draft',?,?)")
            .bind(owner,id,sessionId,now,spec.expires_ms,JSON.stringify(spec),JSON.stringify(fingerprint(snapshot))).run();
        return result(await latest());
    }
    const row=await exact();
    if(!row)throw failure("Exact cook session required.");
    const spec=JSON.parse(row.spec), expected=JSON.parse(row.expected);
    const update=async(status,message)=>env.DB.prepare("UPDATE cook_sessions SET status=?,result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status IN ('draft','active')").bind(status,JSON.stringify({message}),owner,id,row.session_id).run();
    if(action==="stop"){
        await update("stopped","Owner stopped future writes; native grill remains at last setting.");
        return result(await exact());
    }
    if(!enabled)throw failure("Session control runtime disabled; no physical write.");
    if(row.expires_ms<=now)throw failure("Cook authorization expired.");
    if(action==="activate"){
        if(!browser||args.authorize!==true||row.status!=="draft")throw failure("Owner must authorize the exact finite cook once on the private dashboard.");
        const {snapshot}=await deps.readFresh(id,spec.confirmed_model);
        verifyLive(spec,snapshot,deps.now?.()??Date.now());
        if(!same(expected,fingerprint(snapshot)))throw failure("Native settings changed; prepare again.");
        await env.DB.prepare("UPDATE cook_sessions SET status='active' WHERE user_id=? AND grill_id=? AND session_id=? AND status='draft' AND expires_ms>?").bind(owner,id,row.session_id,now).run();
        return result(await exact());
    }
    if(row.status!=="active")throw failure("Cook session not active.");
    if(action==="direction"){
        const {kind,value,food_verified,resume_f}=args;
        if(kind==="temperature"&&(!temp(value)||!within(value,spec.min_f,spec.max_f)))throw failure("Direction outside approved range.");
        if(kind==="super_smoke"&&(!spec.allow_smoke||typeof value!=="boolean"))throw failure("Super Smoke not authorized.");
        if(kind==="keep_warm"&&(!spec.allow_warm||typeof value!=="boolean"||
            (value===true&&food_verified!==true)||(value===false&&(!temp(resume_f)||!within(resume_f,spec.min_f,spec.max_f)))))throw failure("Hold/resume requires authorized mode and independently verified food or resume temperature.");
        if(!["temperature","super_smoke","keep_warm"].includes(kind))throw failure("Unknown direction.");
        await env.DB.prepare("UPDATE cook_sessions SET directive=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({kind,value,food_verified:food_verified===true,resume_f:resume_f??null}),owner,id,row.session_id).run();
        return result(await exact());
    }
    if(action!=="step")throw failure("Unsupported cook session operation.");
    // Claim at most one step per 30 min. A missed scheduled deadline pauses,
    // rather than catching up with stacked writes. User may reauthorize.
    if(now-(row.last_step_ms??row.created_ms)>60*60000){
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
            await env.DB.prepare("UPDATE cook_sessions SET result=?,directive=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({message:decision.reason}),decision.direction_done?null:row.directive,owner,id,row.session_id).run();return result(await exact());
        }
        // Internal-only authority callback is re-read immediately before post.
        // Caller cannot supply session IDs or authorization through tool input.
        const sessionDeps={...deps,sessionId:row.session_id,timedMode:spec.mode==="timed",
            authorizeSession:async(plan,before)=>{
                const current=await exact(), at=deps.now?.()??Date.now();
                if(current?.status!=="active"||current.directive!==row.directive||at>=current.expires_ms||env.WIFIRE_SESSION_CONTROL!=="enabled"||
                    plan.session_id!==row.session_id||plan.grill_id!==id||plan.probe_channel!==spec.probe_channel||
                    plan.confirmed_model!==spec.confirmed_model||before&&!same(JSON.parse(current.expected),fingerprint(before)))
                    throw failure("Cook authorization no longer applies.");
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
            await env.DB.prepare("UPDATE cook_sessions SET expected=?,directive=?,result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify(next),decision.direction_done?null:row.directive,JSON.stringify({message:decision.reason,adjustment:applied.plan}),owner,id,row.session_id).run();
        }else if(applied.plan?.status==="uncertain"){
            // Remain active solely to reconcile next read; unknown write is
            // never retried, and no additional action until exact evidence.
            await env.DB.prepare("UPDATE cook_sessions SET result=? WHERE user_id=? AND grill_id=? AND session_id=? AND status='active'").bind(JSON.stringify({message:"Waiting for delayed readback; no retry",adjustment:applied.plan}),owner,id,row.session_id).run();
        }else await update("paused","Adjustment refused; check native controller.");
    }catch(e){await update("paused",e instanceof ControlRefusal?e.message:"Cook checkpoint failed; no further writes. Verify native controller.");}
    return result(await exact());
}
