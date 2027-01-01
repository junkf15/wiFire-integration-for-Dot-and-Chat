/**
 * Tests of the supervised control boundary. Synthetic account, SQLite
 * database, injected device state and transport. Never calls real Traeger.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolveModelLimits } from "../worker/model-limits.js";
import { encodeAdjustment, submitAdjustment } from "../worker/control-transport.js";
import { controlObservation, parseAdjustment, validateAdjustment, verifiedReadback, controlAction, inferResumeFromHistory } from "../worker/supervised-control.js";

const start=Date.parse("2026-01-01T12:00:00Z"), owner="fixture-owner", grill="fixture-grill";
const request={grill_id:grill,kind:"temperature",value:230,probe_channel:"p0"};
const sample=(t,extra={})=>({
    grill_id:grill,connected:true,mode:"Manual Cook",reported_units:"F",
    received_at:new Date(t).toISOString(),grill_f:225,setpoint_f:225,pellets_pct:50,
    probes:[{channel:"p0",connected:true,temperature_f:100,target_f:145}],
    reported_settings:{super_smoke:false,keep_warm:false,timer_seconds_remaining:null},
    control_observation:{device_at:new Date(t).toISOString(),min_f:165,max_f:500,limit_source:"device",model:null,reported_fault:false},
    ...extra,
});
/** D1-compatible fixture wraps a real in-memory SQLite statement. */
function fixture(enabled=true,hasProbe=true){
    const db=new DatabaseSync(":memory:");
    db.exec(readFileSync(new URL("../drizzle/0002_control_plans.sql",import.meta.url),"utf8"));
    const env={WIFIRE_SUPERVISED_CONTROL:enabled?"enabled":"disabled",DB:{prepare(sql){
        return {bind(...args){const stmt=db.prepare(sql);return {
            first:async()=>stmt.get(...args)??null,
            run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}}),
        };}};
    }}};
    let time=start,setpoint=225,mode="Manual Cook",flags={super_smoke:false,keep_warm:false},ambiguous=false,swallow=false,reads=0,nativeResume=null,history=[];
    const sent=[];
    const deps={now:()=>time,readFresh:async()=>{
        time+=2000;reads++;
        return {snapshot:sample(time,{mode,setpoint_f:setpoint,grill_f:setpoint,control_observation:{...sample(time).control_observation,model:"Ironwood XL"},...(!hasProbe?{probes:[]}:{}),reported_settings:{...flags,timer_seconds_remaining:null}}),auth:{idToken:"fixture-bearer"}};
    },readHistory:async()=>history,submit:async(id,token,kind,value)=>{
        sent.push({id,token,kind,value});
        if(ambiguous)throw Error("Ambiguous timeout");
        if(!swallow){
            if(kind==="shutdown")mode="Cool Down";
            else if(kind==="temperature")setpoint=value;
            else {flags={...flags,[kind]:value};if(kind==="keep_warm"&&!value&&nativeResume!==null)setpoint=nativeResume;}
        }
        return true;
    }};
    const call=(action,args,who=owner,browser=false)=>controlAction(action,{grill_id:grill,...args},who,env,deps,browser);
    return {call,sent,env,advance:ms=>{time+=ms;},override:v=>{setpoint=v;},nativeWarm:(hold,resume,h)=>{setpoint=hold;nativeResume=resume;history=h;flags={super_smoke:false,keep_warm:true};},fail:()=>{ambiguous=true;},ignoreWrite:()=>{swallow=true;},nativeMode:v=>{mode=v;},readCount:()=>reads,db};
}
const approve=(f,id)=>f.call("approve",{plan_id:id,onsite:true,native_checked:true,exact_change:true},owner,true);

test("Typed transport emits only four typed adjustments; no raw or ignition token",async()=>{
    assert.equal(encodeAdjustment("temperature",230),"11,230");
    assert.equal(encodeAdjustment("super_smoke",true),"20");
    assert.equal(encodeAdjustment("super_smoke",false),"21");
    assert.equal(encodeAdjustment("keep_warm",true),"18");
    assert.equal(encodeAdjustment("keep_warm",false),"19");
    assert.equal(encodeAdjustment("shutdown",true),"17");
    for(const [kind,value] of [["temperature",231],["temperature",505],["temperature","225"],["keep_warm","true"],["raw","17"],["ignite",true],["shutdown",false],["shutdown","17"]])
        assert.throws(()=>encodeAdjustment(kind,value),/Unsupported/);
    let calls=0;
    await submitAdjustment(grill,"fixture-bearer","temperature",230,async(url,opt)=>{
        calls++;assert.equal(url,"https://mobile-iot-api.iot.traegergrills.io/things/fixture-grill/commands");
        assert.equal(opt.method,"POST");assert.equal(opt.redirect,"error");
        assert.deepEqual(JSON.parse(opt.body),{command:"11,230"});
        return new Response(null,{status:204});
    });
    assert.equal(calls,1);
    await assert.rejects(submitAdjustment("../bad","token","temperature",230,async()=>{calls++;}),/Invalid/);
    assert.equal(calls,1);
});

test("Observation clock, explicit limits and faults remain distinguishable",()=>{
    assert.equal(controlObservation({status:{time:start/1000},limits:{min_grill_temp:165,max_grill_temp:500}},new Date(start).toISOString()).device_at,new Date(start).toISOString());
    assert.equal(controlObservation({status:{time:123}},new Date(start).toISOString()).device_at,null);
    assert.equal(controlObservation({status:{error_code:5}},new Date(start).toISOString()).reported_fault,true);
});

test("Reject stale, offline, unverified clock, missing probe/capability, incompatible feature and oversized setpoint",()=>{
    const p=parseAdjustment(request);
    assert.equal(validateAdjustment(p,sample(start),start),false);
    for(const bad of [
        {connected:false},{mode:"Idle"},{mode:"Igniting"},{reported_units:"C"},{received_at:new Date(start-60000).toISOString()},
        {control_observation:{device_at:null,min_f:165,max_f:500,reported_fault:false}},
        {control_observation:{device_at:new Date(start).toISOString(),min_f:165,max_f:500,reported_fault:true}},
        {control_observation:{device_at:new Date(start).toISOString(),min_f:null,max_f:500,reported_fault:false}},
        {pellets_pct:10},{grill_f:400},{reported_settings:{super_smoke:null,keep_warm:false}},
        {reported_settings:{super_smoke:false,keep_warm:true}}
    ])assert.throws(()=>validateAdjustment(p,sample(start,bad),start));
    assert.equal(validateAdjustment(parseAdjustment({...request,value:275}),sample(start),start),false);
    assert.throws(()=>validateAdjustment({...parseAdjustment({...request,value:275}),session_id:"fixture-session"},sample(start),start),/10°F per checkpoint/);
    const smoke=parseAdjustment({...request,kind:"super_smoke",value:true});
    assert.throws(()=>validateAdjustment(smoke,sample(start,{setpoint_f:275,grill_f:275}),start),/165–225/);
    assert.equal(parseAdjustment({...request,kind:"keep_warm",value:false}).resume_f,null);
    assert.throws(()=>parseAdjustment({...request,kind:"keep_warm",value:false,resume_f:505}),/resum/);
    assert.throws(()=>validateAdjustment(p,sample(start+2000,{setpoint_f:220}),start+2000,sample(start)),/State changed/);
    assert.throws(()=>validateAdjustment(p,sample(start),start,sample(start)),/clock did not advance/);
});

test("Disabled runtime or absent owner browser approval cannot physically write",async()=>{
    const f=fixture(false);const p=(await f.call("prepare",request)).plan;
    assert.equal(p.status,"pending");
    await assert.rejects(approve(f,p.id),/disabled/);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/disabled/);
    assert.equal(f.sent.length,0);
    const g=fixture();const q=(await g.call("prepare",request)).plan;
    await assert.rejects(g.call("approve",{plan_id:q.id,onsite:true,native_checked:true,exact_change:true}),/private dashboard/);
    await assert.rejects(g.call("apply",{plan_id:q.id}),/approved/);
    await assert.rejects(approve(g,"another-id"),/No matching/);
    await assert.rejects(g.call("approve",{plan_id:q.id,onsite:true,native_checked:true,exact_change:true},"other-owner",true),/No matching/);
    assert.equal(g.sent.length,0);
});

test("Exact approved plan submits once and verifies later independent read-back",async()=>{
    const f=fixture();const p=(await f.call("prepare",request)).plan;
    assert.equal((await approve(f,p.id)).plan.status,"approved");
    const r=await f.call("apply",{plan_id:p.id,kind:"temperature",value:350});
    assert.equal(r.plan.status,"verified");
    assert.deepEqual(f.sent.map(({kind,value})=>({kind,value})),[{kind:"temperature",value:230}]);
    assert.equal(r.plan.result.observed.setpoint_f,230);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
    assert.equal(f.sent.length,1);
    const next=(await f.call("prepare",{...request,value:235})).plan;
    await approve(f,next.id);
    await assert.rejects(f.call("apply",{plan_id:next.id}),/minimum dwell/);
    assert.equal(f.sent.length,1);
});

test("Expiry, revoke and intervening native override all block a write",async()=>{
    const f=fixture();let p=(await f.call("prepare",request)).plan;
    await approve(f,p.id);f.advance(301000);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/expired/);
    p=(await f.call("prepare",request)).plan;
    await approve(f,p.id);await f.call("revoke",{plan_id:p.id});
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
    p=(await f.call("prepare",request)).plan;
    await approve(f,p.id);f.override(220);
    assert.equal((await f.call("apply",{plan_id:p.id})).plan.status,"rejected");
    assert.equal(f.sent.length,0);
});

test("An HTTP timeout or nonmatching readback remains uncertain, no retry, blocks future requests until onsite acknowledgment",async()=>{
    for(const why of ["timeout","no-effect"]){
        const f=fixture();const p=(await f.call("prepare",request)).plan;
        await approve(f,p.id);
        if(why==="timeout")f.fail();else f.ignoreWrite();
        assert.equal((await f.call("apply",{plan_id:p.id})).plan.status,"uncertain");
        assert.equal(f.sent.length,1);
        await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
        await assert.rejects(f.call("prepare",request),/uncertain/);
        await assert.rejects(f.call("acknowledge",{plan_id:p.id,onsite:true,native_checked:true}),/private dashboard/);
        assert.equal((await f.call("acknowledge",{plan_id:p.id,onsite:true,native_checked:true},owner,true)).plan.status,"acknowledged");
        assert.equal(f.sent.length,1);
    }
});

test("Both switch directions verify only expected feedback; Keep Warm resume setpoint is checked",()=>{
    const before=sample(start);
    const smoke=parseAdjustment({...request,kind:"super_smoke",value:true});
    assert.equal(verifiedReadback(smoke,before,sample(start+2000,{reported_settings:{super_smoke:true,keep_warm:false}}),start+2000),true);
    assert.equal(verifiedReadback(smoke,before,sample(start+2000,{reported_settings:{super_smoke:true,keep_warm:true}}),start+2000),false);
    const warm=parseAdjustment({...request,kind:"keep_warm",value:false,resume_f:225});
    assert.equal(verifiedReadback(warm,before,sample(start+2000,{reported_settings:{super_smoke:false,keep_warm:false}}),start+2000),true);
    assert.equal(verifiedReadback(warm,before,sample(start+2000,{setpoint_f:250,reported_settings:{super_smoke:false,keep_warm:false}}),start+2000),false);
    assert.equal(verifiedReadback(warm,before,before,start),false);
});

test("Synthetic supervised switch on/off sequence uses one exact action per fresh approval",async()=>{
    const f=fixture();
    for(const [kind,value] of [["super_smoke",true],["super_smoke",false],["keep_warm",true],["keep_warm",false]]){
        const p=(await f.call("prepare",{...request,kind,value,...(kind==="keep_warm"&&!value?{resume_f:225}:{})})).plan;
        await approve(f,p.id);
        assert.equal((await f.call("apply",{plan_id:p.id})).plan.status,"verified");
        f.advance(121000);
    }
    assert.deepEqual(f.sent.map(({kind,value})=>[kind,value]),[["super_smoke",true],["super_smoke",false],["keep_warm",true],["keep_warm",false]]);
});

test("Concurrent requests cannot consume an approved proposal twice",async()=>{
    const f=fixture(),p=(await f.call("prepare",request)).plan;
    await approve(f,p.id);
    const results=await Promise.allSettled([f.call("apply",{plan_id:p.id}),f.call("apply",{plan_id:p.id})]);
    assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(f.sent.length,1);
});

test("Ironwood XL exact verified catalog safely fills missing/zero limits, preserves raw values",()=>{
    const p=resolveModelLimits(null,0,true,"Ironwood XL");
    assert.deepEqual([p.reported_min_f,p.reported_max_f,p.min_f,p.max_f,p.limit_source],[null,0,165,500,"manufacturer_inventory_model"]);
    assert.equal(resolveModelLimits(null,0,true,null,"Ironwood XL").limit_source,"manufacturer_owner_confirmed_model");
    const intersect=resolveModelLimits(190,300,true,"Ironwood XL");
    assert.deepEqual([intersect.min_f,intersect.max_f,intersect.limit_source],[190,300,"device_and_manufacturer"]);
    assert.equal(resolveModelLimits(null,0,true,"Other model","Ironwood XL").max_f,null);
    assert.equal(resolveModelLimits(300,200,true,"Ironwood XL").max_f,null);
    assert.equal(resolveModelLimits(165,-1,true,"Ironwood XL").max_f,null);
    assert.equal(resolveModelLimits(null,0,false,"Ironwood XL").max_f,null);
    assert.equal(resolveModelLimits(null,0,true,"Ironwood").max_f,null);
    assert.equal(resolveModelLimits("bad",0,true,"Ironwood XL").max_f,null);
    const plan=parseAdjustment({...request,confirmed_model:"Ironwood XL",value:285});
    const snapshot=sample(start,{setpoint_f:275,grill_f:282,control_observation:{...p,device_at:new Date(start).toISOString(),reported_fault:false}});
    assert.equal(validateAdjustment(plan,snapshot,start),false);
    assert.equal(validateAdjustment({...plan,value:310},snapshot,start),false);
    assert.throws(()=>validateAdjustment({...plan,value:310,session_id:"fixture-session"},snapshot,start),/10°F per checkpoint/);
});

// Super Smoke is chamber control, not a probe-dependent food endpoint.
test("standalone Super Smoke toggles require exact approval but no meat probe",async()=>{
    const f=fixture(true,false);
    for(const value of [true,false]){
        const request={kind:"super_smoke",value};
        const p=(await f.call("prepare",request)).plan;
        assert.equal(p.requested.probe_channel,null);
        await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
        await approve(f,p.id);
        assert.equal((await f.call("apply",{plan_id:p.id})).plan.status,"verified");
        f.advance(121000);
    }
    assert.deepEqual(f.sent.map(({kind,value})=>[kind,value]),[["super_smoke",true],["super_smoke",false]]);
    for(const [kind,value] of [["keep_warm",true]]){
        await assert.rejects(f.call("prepare",{kind,value}),/connected probe/);
        await assert.rejects(f.call("prepare",{kind,value,probe_channel:"p0"}),/selected probe/);
    }
});

test("probe-free Super Smoke still checks chamber limits, faults, status, and probe-session scope",()=>{
    const plan=parseAdjustment({grill_id:grill,kind:"super_smoke",value:true});
    const noProbe=sample(start,{probes:[]});
    assert.equal(validateAdjustment(plan,noProbe,start),false);
    assert.throws(()=>validateAdjustment(plan,{...noProbe,setpoint_f:250,grill_f:250},start),/165–225/);
    assert.throws(()=>validateAdjustment(plan,{...noProbe,control_observation:{...noProbe.control_observation,reported_fault:true}},start),/Manual cook/);
    assert.throws(()=>validateAdjustment(plan,{...noProbe,reported_settings:{super_smoke:null,keep_warm:false}},start),/indicators/);
    assert.throws(()=>validateAdjustment({...plan,session_id:"fixture-session",probe_channel:"p0"},noProbe,start),/selected probe/);
});


test("standalone exact 180 to 350°F request needs no probe, submits once only after approval",async()=>{
    const f=fixture(true,false);f.override(180);
    const p=(await f.call("prepare",{kind:"temperature",value:350})).plan;
    assert.equal(p.requested.probe_channel,null);assert.equal(p.requested.value,350);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
    assert.equal(f.sent.length,0);await approve(f,p.id);
    assert.equal((await f.call("apply",{plan_id:p.id})).plan.status,"verified");
    assert.deepEqual(f.sent.map(({kind,value})=>[kind,value]),[["temperature",350]]);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
});

test("exact chamber control still limits model, range, smoke, hold and session probes",()=>{
    const p=parseAdjustment({grill_id:grill,kind:"temperature",value:350});
    const low=sample(start,{setpoint_f:180,grill_f:208,probes:[]});
    assert.equal(validateAdjustment(p,low,start),false);
    assert.throws(()=>validateAdjustment(p,{...low,reported_settings:{super_smoke:true,keep_warm:false}},start),/Super Smoke off/);
    assert.throws(()=>validateAdjustment(p,{...low,reported_settings:{super_smoke:false,keep_warm:true}},start),/Keep Warm off/);
    assert.throws(()=>validateAdjustment(p,{...low,control_observation:{...low.control_observation,max_f:340}},start),/device limits/);
    assert.throws(()=>parseAdjustment({grill_id:grill,kind:"temperature",value:505}),/Unsupported/);
    assert.throws(()=>validateAdjustment({...p,value:190,session_id:"fixture-session",probe_channel:"p0"},low,start),/selected probe/);
    assert.throws(()=>validateAdjustment({...p,session_id:"fixture-session",timed_only:true},low,start),/10°F per checkpoint/);
});


const holdSample=(t,sp,warm)=>sample(t,{setpoint_f:sp,grill_f:180,probes:[],reported_settings:{super_smoke:false,keep_warm:warm,timer_seconds_remaining:null}});
const resumeHistory=[holdSample(start-11*60000,180,false),holdSample(start-9*60000,180,false),holdSample(start-4*60000,165,true),holdSample(start-60000,165,true)];

test("probe-free Keep Warm OFF infers 180°F from corroborated actual history and verifies resume",async()=>{
    const f=fixture(true,false);f.nativeWarm(165,180,resumeHistory);
    const p=(await f.call("prepare",{kind:"keep_warm",value:false})).plan;
    assert.equal(p.requested.resume_f,180);assert.equal(p.requested.probe_channel,null);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
    await approve(f,p.id);const result=await f.call("apply",{plan_id:p.id});
    assert.equal(result.plan.status,"verified");assert.equal(result.plan.result.observed.setpoint_f,180);
    assert.deepEqual(f.sent.map(({kind,value})=>[kind,value]),[["keep_warm",false]]);
    // Once off is verified, standalone direct temperature can be prepared.
    f.advance(121000);const next=(await f.call("prepare",{kind:"temperature",value:350})).plan;
    await approve(f,next.id);assert.equal((await f.call("apply",{plan_id:next.id})).plan.status,"verified");
    assert.deepEqual(f.sent.map(({kind,value})=>[kind,value]),[["keep_warm",false],["temperature",350]]);
});

test("Keep Warm resume does not guess from sparse, conflicting, stale or invalid samples",async()=>{
    const now=holdSample(start,165,true);
    assert.equal(inferResumeFromHistory(now,resumeHistory),180);
    for(const history of [[],resumeHistory.slice(1),[holdSample(start-11*60000,225,false),...resumeHistory.slice(1)],
        [holdSample(start-40*60000,180,false),holdSample(start-30*60000,180,false),...resumeHistory.slice(2)],
        [...resumeHistory.slice(0,2),{...resumeHistory[2],mode:"Idle"},resumeHistory[3]]])assert.equal(inferResumeFromHistory(now,history),null);
    const f=fixture(true,false);f.nativeWarm(165,180,[]);
    await assert.rejects(f.call("prepare",{kind:"keep_warm",value:false}),/cannot be established/);
    f.nativeWarm(165,180,resumeHistory);
    await assert.rejects(f.call("prepare",{kind:"keep_warm",value:false,resume_f:200}),/does not match/);
    assert.equal(f.sent.length,0);
    await assert.rejects(f.call("prepare",{kind:"keep_warm",value:true}),/connected probe/);
});

// Shutdown is an owner-initiated native cool-down, never a power cut or
// an autonomous session action. Check physical-mode evidence, not setpoint.
test("Shutdown works without probe and immediately after a confirmed adjustment",async()=>{
    const f=fixture(true,false);
    const prior=(await f.call("prepare",{kind:"temperature",value:230})).plan;
    await approve(f,prior.id);
    await f.call("apply",{plan_id:prior.id});
    const p=(await f.call("prepare",{kind:"shutdown",value:true,confirmed_model:"Ironwood XL"})).plan;
    assert.equal(p.requested.probe_channel,null);
    assert.equal(p.baseline.mode,"Manual Cook");
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
    await approve(f,p.id);
    const result=(await f.call("apply",{plan_id:p.id})).plan;
    assert.equal(result.status,"verified");
    assert.equal(result.result.observed.mode,"Cool Down");
    assert.deepEqual(f.sent.map(({kind,value})=>[kind,value]),[["temperature",230],["shutdown",true]]);
    await assert.rejects(f.call("apply",{plan_id:p.id}),/approved/);
    assert.equal((await f.call("prepare",{kind:"shutdown",value:true})).plan,null);
    assert.equal(f.sent.length,2);
});
test("Shutdown verifies only fresh explicit native cooldown states, independent of probe and setpoint",()=>{
    const plan=parseAdjustment({grill_id:grill,kind:"shutdown",value:true,confirmed_model:"Ironwood XL"});
    const obs={...sample(start).control_observation,model:"Ironwood XL"};
    const before=sample(start,{probes:[],setpoint_f:450,grill_f:550,pellets_pct:0,reported_settings:{super_smoke:null,keep_warm:true},control_observation:obs});
    assert.equal(validateAdjustment(plan,before,start),false);
    const later=start+2000;
    const after=sample(later,{mode:"Cool Down",setpoint_f:null,grill_f:null,probes:[],control_observation:{...obs,device_at:new Date(later).toISOString()}});
    assert.equal(verifiedReadback(plan,before,after,later),true);
    assert.equal(verifiedReadback(plan,before,{...after,mode:"Shutdown"},later),true);
    for(const bad of [{mode:"Sleeping"},{mode:"Idle"},{mode:"Manual Cook"},{connected:false},{control_observation:obs}]){
        assert.equal(verifiedReadback(plan,before,{...after,...bad},later),false);
    }
    assert.throws(()=>validateAdjustment({...plan,session_id:"fixture"},before,start),/Shutdown trial/);
    assert.throws(()=>validateAdjustment(plan,{...before,control_observation:{...obs,model:"Unknown"}},start),/Ironwood XL/);
    assert.throws(()=>validateAdjustment(plan,{...before,mode:"Igniting"},start),/Manual Cook/);
});
test("Shutdown acknowledgement without cooldown remains uncertain; only independent reconciliation, no repeat",async()=>{
    const f=fixture(true,false);const p=(await f.call("prepare",{kind:"shutdown",value:true})).plan;
    await approve(f,p.id);f.ignoreWrite();
    const r=(await f.call("apply",{plan_id:p.id})).plan;
    assert.equal(r.status,"uncertain");assert.equal(f.sent.length,1);
    await assert.rejects(f.call("prepare",{kind:"shutdown",value:true}),/uncertain/);
    f.nativeMode("Cool Down");
    const confirmed=(await f.call("reconcile",{plan_id:p.id})).plan;
    assert.equal(confirmed.status,"verified");assert.equal(confirmed.result.reconciled.mode,"Cool Down");assert.equal(f.sent.length,1);
});

test("Ironwood XL accepts native 165–500°F range and Super Smoke at 165°F, retaining native narrower limits",async()=>{
    const f=fixture(true,false);f.override(165);
    const smoke=(await f.call("prepare",{kind:"super_smoke",value:true,confirmed_model:"Ironwood XL"})).plan;
    assert.equal(smoke.requested.value,true);
    await approve(f,smoke.id);assert.equal((await f.call("apply",{plan_id:smoke.id})).plan.status,"verified");
    f.advance(121000);
    const off=(await f.call("prepare",{kind:"super_smoke",value:false,confirmed_model:"Ironwood XL"})).plan;
    await approve(f,off.id);await f.call("apply",{plan_id:off.id});
    f.advance(121000);
    const p=(await f.call("prepare",{kind:"temperature",value:500,confirmed_model:"Ironwood XL"})).plan;
    await approve(f,p.id);assert.equal((await f.call("apply",{plan_id:p.id})).plan.status,"verified");
    assert.equal(encodeAdjustment("temperature",500),"11,500");
    assert.throws(()=>validateAdjustment(parseAdjustment({...request,value:500}),sample(start,{control_observation:{...sample(start).control_observation,max_f:450}}),start),/device limits/);
    const s=parseAdjustment({...request,kind:"super_smoke",value:true});
    assert.throws(()=>validateAdjustment(s,sample(start,{setpoint_f:165,grill_f:165}),start),/model-supported/);
});
