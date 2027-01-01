/** Synthetic session authorization, timed/probe logic and actual SQLite
 * claims using offline mock transport only. Never sends a physical command. */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { parseCookSpec, chooseCookAction, cookSessionAction } from "../worker/cook-session.js";
import { controlAction } from "../worker/supervised-control.js";
const start=Date.parse("2026-01-01T12:00:00Z"),hour=3600000,owner="fixture-owner",grill="fixture-grill";
const params={grill_id:grill,mode:"timed",finish_at:new Date(start+3*hour).toISOString(),expires_at:new Date(start+4*hour).toISOString(),min_f:165,max_f:300,timed_setpoint_f:250,allow_smoke:false,allow_warm:false,prefer_smoke:false,confirmed_model:"Ironwood XL"};
function state(t,set=225,probes=[]){
    return{grill_id:grill,connected:true,mode:"Manual Cook",reported_units:"F",received_at:new Date(t).toISOString(),setpoint_f:set,grill_f:set,pellets_pct:55,probes,reported_settings:{super_smoke:false,keep_warm:false,timer_seconds_remaining:null},control_observation:{device_at:new Date(t).toISOString(),min_f:165,max_f:500,limit_source:"manufacturer_owner_confirmed_model",model:"Ironwood XL",reported_fault:false}};
}
function fixture(enabled=true,probe=false){
    const db=new DatabaseSync(":memory:");
    for(const name of ["0002_control_plans.sql","0003_cook_sessions.sql"])db.exec(readFileSync(new URL("../drizzle/"+name,import.meta.url),"utf8"));
    const env={WIFIRE_SESSION_CONTROL:enabled?"enabled":"disabled",DB:{prepare(sql){return{bind(...a){const st=db.prepare(sql);return{first:async()=>st.get(...a)??null,run:async()=>({meta:{changes:Number(st.run(...a).changes)}})};}};}}};
    let time=start,set=225,hasProbe=probe,uncertain=false,flags={super_smoke:false,keep_warm:false};
    const sent=[],history=[];
    const deps={now:()=>time,readFresh:async()=>{
        time+=2000;const snapshot=state(time,set,hasProbe?[{channel:"p0",connected:true,temperature_f:100,target_f:145}]:[]);
        snapshot.reported_settings={...flags,timer_seconds_remaining:null};history.push(snapshot);
        return {snapshot,auth:{idToken:"fixture-token"}};
    },readHistory:async()=>history,submit:async(id,token,kind,value)=>{sent.push({id,kind,value});if(uncertain)throw Error("unknown");if(kind==="temperature")set=value;else flags={...flags,[kind]:value};return true;}};
    return{env,deps,sent,advance:ms=>{time+=ms;},override:v=>{set=v;},loseProbe:()=>{hasProbe=false;},fail:()=>{uncertain=true;},
        call:(action,args={},who=owner,browser=false)=>cookSessionAction(action,{grill_id:grill,...args},who,env,deps,browser)};
}
const arm=(f,id)=>f.call("activate",{session_id:id,authorize:true},owner,true);
test("Probe optional at initial authorization: timed recipe is bounded, no fabricated probe",()=>{
    const s=parseCookSpec(params,start);assert.equal(s.mode,"timed");assert.equal(s.probe_channel,null);
    assert.equal(chooseCookAction(s,state(start),[],start).value,235);
    assert.equal(chooseCookAction(s,state(start,250),[],start).kind,undefined);
    assert.equal(chooseCookAction(s,state(start,250),[],s.finish_ms).complete,true);
    assert.throws(()=>parseCookSpec({...params,timed_setpoint_f:320},start),/within/);
    assert.throws(()=>parseCookSpec({...params,mode:"probe"},start),/confirmed probe/);
    assert.throws(()=>parseCookSpec({...params,expires_at:new Date(start+7*hour).toISOString()},start),/6 hours/);
});

test("Only owner browser can activate fixed cook; runtime gate rejects actions",async()=>{
    const f=fixture(false),s=(await f.call("prepare",params)).session;
    await assert.rejects(arm(f,s.id),/disabled/);
    assert.equal(f.sent.length,0);
    const g=fixture(),q=(await g.call("prepare",params)).session;
    await assert.rejects(g.call("activate",{session_id:q.id,authorize:true}),/private dashboard/);
    await assert.rejects(g.call("step",{session_id:q.id}),/not active/);
    await assert.rejects(g.call("activate",{session_id:q.id,authorize:true},"other-owner",true),/Exact cook/);
    assert.equal(g.sent.length,0);
});

test("One cook approval supports multiple timed steps without a meat probe",async()=>{
    const f=fixture(),s=(await f.call("prepare",params)).session;
    assert.equal((await arm(f,s.id)).session.status,"active");
    let r=await f.call("step",{session_id:s.id});
    assert.equal(r.session.status,"active");
    assert.equal(f.sent.length,1);assert.equal(f.sent[0].value,235);
    assert.equal(r.session.expected.setpoint_f,235);
    // Immediate repeat cannot emit a second command.
    await f.call("step",{session_id:s.id});assert.equal(f.sent.length,1);
    f.advance(30*60000);r=await f.call("step",{session_id:s.id});
    assert.equal(r.session.status,"active");assert.equal(f.sent[1].value,245);
    f.advance(30*60000);r=await f.call("step",{session_id:s.id});
    assert.equal(f.sent[2].value,250);assert.equal(r.session.expected.setpoint_f,250);
    f.advance(30*60000);await f.call("step",{session_id:s.id});assert.equal(f.sent.length,3);
    await f.call("stop",{session_id:s.id});await assert.rejects(f.call("step",{session_id:s.id}),/not active/);
});

test("Native override, probe loss or missed checkpoint pauses, no fallback write",async()=>{
    const f=fixture(),a=(await f.call("prepare",params)).session;
    await arm(f,a.id);f.override(245);
    assert.equal((await f.call("step",{session_id:a.id})).session.status,"paused");assert.equal(f.sent.length,0);
    const g=fixture(true,true),b=(await g.call("prepare",{...params,mode:"probe",probe_channel:"p0",target_f:145})).session;
    await arm(g,b.id);g.loseProbe();
    assert.equal((await g.call("step",{session_id:b.id})).session.status,"paused");assert.equal(g.sent.length,0);
    const h=fixture(),c=(await h.call("prepare",params)).session;
    await arm(h,c.id);h.advance(61*60000);
    assert.equal((await h.call("step",{session_id:c.id})).session.status,"paused");assert.equal(h.sent.length,0);
});

test("No switch permissions, unauthorized temperature or holding direction; unsupported features blocked",async()=>{
    const f=fixture(),s=(await f.call("prepare",params)).session;await arm(f,s.id);
    for(const d of [{kind:"super_smoke",value:true},{kind:"keep_warm",value:true,food_verified:true},{kind:"temperature",value:350}]){
        await assert.rejects(f.call("direction",{session_id:s.id,...d}));
    }
    assert.equal(f.sent.length,0);
    const g=fixture();
    await assert.rejects(g.call("prepare",{...params,allow_smoke:true}),/hardware acceptance/);
    await assert.rejects(g.call("prepare",{...params,allow_warm:true}),/hardware acceptance/);
});

test("Uncertain network write pauses on next checkpoint and is never retried",async()=>{
    const f=fixture(),s=(await f.call("prepare",params)).session;await arm(f,s.id);
    f.fail();const r=await f.call("step",{session_id:s.id});
    assert.equal(r.session.status,"active");assert.equal(f.sent.length,1);
    f.advance(30*60000);assert.equal((await f.call("step",{session_id:s.id})).session.status,"paused");
    assert.equal(f.sent.length,1);
});

test("Concurrent cook checkpoints claim one step only, and a manual one-shot cannot intervene",async()=>{
    const f=fixture(),s=(await f.call("prepare",params)).session;await arm(f,s.id);
    await assert.rejects(controlAction("prepare",{grill_id:grill,kind:"temperature",value:230,probe_channel:"x"},owner,f.env,f.deps),/active cook/);
    await Promise.all([f.call("step",{session_id:s.id}),f.call("step",{session_id:s.id})]);assert.equal(f.sent.length,1);
});

test("Probe policy uses effective thermal difference and bounds, with no change on insufficient data",()=>{
    const spec=parseCookSpec({...params,mode:"probe",probe_channel:"p0",target_f:145,finish_at:new Date(start+75*60000).toISOString()},start);
    const samples=[0,15,30,45].map(m=>state(start+m*60000,225,[{channel:"p0",connected:true,temperature_f:225-(225-60)*Math.exp(-.15*m/60),target_f:145}]));
    // Owner approved faster cook, exact policy may raise by no more than 10°F.
    const d=chooseCookAction(spec,samples.at(-1),samples,start+45*60000);
    assert.equal(d.kind,"temperature");assert.equal(d.value,235);
    assert.equal(chooseCookAction(spec,samples.at(-1),samples.slice(-1),start+45*60000).kind,undefined);
});
test("Acknowledged but initially stale readback is reconciled later without resending",async()=>{
    const f=fixture(true,false),s=(await f.call("prepare",params)).session;await arm(f,s.id);
    // Change simulated grill only after first readback, mimicking delayed propagation.
    const read=f.deps.readFresh,submit=f.deps.submit;let pending=false,delayed=false;
    f.deps.submit=async(...args)=>{await submit(...args);f.override(225);pending=true;return true;};
    f.deps.readFresh=async(...args)=>{
        const r=await read(...args);
        if(pending&&!delayed){delayed=true;f.override(235);}
        return r;
    };
    const first=await f.call("step",{session_id:s.id});assert.equal(first.session.result.adjustment.status??first.session.result.adjustment.plan.status,"uncertain");
    assert.equal(f.sent.length,1);
    f.advance(30*60000);
    const second=await f.call("step",{session_id:s.id});
    assert.equal(second.session.status,"active");assert.equal(second.session.expected.setpoint_f,235);
    assert.match(second.session.result.message,/Delayed/);assert.equal(f.sent.length,1);
});

test("Cook preparation explains specific field and live-state refusals without writes",async()=>{
    const cases=[
        [{min_f:166},/minimum.*5°F steps/],
        [{max_f:501},/maximum.*165–500/],
        [{min_f:300,max_f:200},/minimum exceeds maximum/],
        [{finish_at:"invalid"},/completion.*future/],
        [{expires_at:new Date(start+hour).toISOString()},/at or after/],
        [{mode:"probe",probe_channel:"p0",target_f:null},/numeric probe target/],
        [{prefer_smoke:true},/requires Allow Super Smoke/],
        [{allow_warm:true,min_f:185},/minimum of 165/],
    ];
    for(const [patch,pattern] of cases)assert.throws(()=>parseCookSpec({...params,...patch},start),pattern);
    const f=fixture();
    for(const [patch,pattern] of [
        [{connected:false},/not connected/],
        [{mode:"Idle"},/not in Manual Cook/],
        [{reported_units:"C"},/Fahrenheit/],
        [{grill_f:100},/65°F/],
        [{pellets_pct:15},/15%/],
        [{setpoint_f:325,grill_f:325},/outside the requested cook range/],
    ]){
        f.deps.readFresh=async()=>({snapshot:{...state(start),...patch}});
        await assert.rejects(f.call("prepare",params),pattern);
    }
    assert.equal(f.sent.length,0);
});


test("Food target belongs to owner; numeric targets outside previous recipe range are accepted unchanged",async()=>{
    const f=fixture(true,true);
    for(const target of [120,130,135,145,210,225]){
        const spec=parseCookSpec({...params,mode:"probe",probe_channel:"p0",target_f:target},start);
        assert.equal(spec.target_f,target);
    }
    const draft=(await f.call("prepare",{...params,mode:"probe",probe_channel:"p0",target_f:135})).session;
    assert.equal(draft.spec.target_f,135);
    assert.equal((await arm(f,draft.id)).session.status,"active");
    assert.equal(f.sent.length,0);
});

// Reproduce a new receipt with unchanged controller time; the transport
// must request a newer frame and report the real refusal if none is supplied.
test("timed session preflight passes prior device time and fails safely on duplicate clock",async()=>{
    const f=fixture(),s=(await f.call("prepare",params)).session;await arm(f,s.id);
    const read=f.deps.readFresh;let afterDeviceAt=null;
    f.deps.readFresh=async(id,model,afterDevice=null)=>{
        const r=await read(id,model);
        if(afterDevice!==null){afterDeviceAt=afterDevice;r.snapshot.control_observation.device_at=afterDevice;}
        return r;
    };
    const result=await f.call("step",{session_id:s.id});
    assert.ok(afterDeviceAt);
    assert.equal(result.session.status,"paused");
    assert.match(result.session.result.message,/clock did not advance/);
    assert.equal(f.sent.length,0);
});

test("a delayed fresh frame cannot start a timed adjustment after its finish deadline",async()=>{
    const f=fixture(),s=(await f.call("prepare",{...params,finish_at:new Date(start+15000).toISOString()})).session;
    await arm(f,s.id);
    const read=f.deps.readFresh;
    f.deps.readFresh=async(id,model,afterDevice=null)=>{
        if(afterDevice!==null)f.advance(20000);
        return read(id,model);
    };
    const result=await f.call("step",{session_id:s.id});
    assert.equal(result.session.status,"paused");
    assert.match(result.session.result.message,/Timed finish reached/);
    assert.equal(f.sent.length,0);
});

test("Timed stages, persistent direction, resume plan and finish use one owner approval",async()=>{
    const f=fixture();const staged={...params,timed_setpoint_f:225,timed_stages:[{start_at:new Date(start+30*60000).toISOString(),setpoint_f:245}]};
    const s=(await f.call("prepare",staged)).session;
    assert.deepEqual(s.spec.timed_stages,[{start_ms:start+30*60000,setpoint_f:245}]);
    assert.equal((await arm(f,s.id)).session.status,"active");
    await f.call("step",{session_id:s.id});assert.equal(f.sent.length,0);
    f.advance(30*60000);
    let result=await f.call("step",{session_id:s.id});
    assert.equal(result.session.expected.setpoint_f,235);assert.ok(result.session.next_checkpoint_at);
    f.advance(15*60000);await f.call("step",{session_id:s.id});assert.equal(f.sent.at(-1).value,245);
    await f.call("direction",{session_id:s.id,kind:"temperature",value:230});
    f.advance(15*60000);await f.call("step",{session_id:s.id});assert.equal(f.sent.at(-1).value,235);
    f.advance(15*60000);await f.call("step",{session_id:s.id});assert.equal(f.sent.at(-1).value,230);
    f.advance(15*60000);result=await f.call("step",{session_id:s.id});
    assert.equal(f.sent.at(-1).value,230);assert.equal(result.session.direction.value,230);
    await f.call("direction",{session_id:s.id,kind:"resume_plan",value:true});
    f.advance(15*60000);result=await f.call("step",{session_id:s.id});
    assert.equal(result.session.direction,null);assert.equal(f.sent.at(-1).value,240);
    // Owner directions never extend the authorized deadline.
    f.advance(15*60000);await f.call("step",{session_id:s.id});
    f.advance(15*60000);await f.call("step",{session_id:s.id});
    f.advance(15*60000);await f.call("step",{session_id:s.id});
    f.advance(15*60000);await f.call("step",{session_id:s.id});
    await f.call("direction",{session_id:s.id,kind:"temperature",value:250});
    f.advance(15*60000);result=await f.call("step",{session_id:s.id});
    assert.equal(result.session.status,"completed");assert.equal(f.sent.at(-1).value,245);
});
test("Timed stages reject invalid, late or out-of-envelope inputs",()=>{
    const stage={start_at:new Date(start+hour).toISOString(),setpoint_f:250};
    for(const options of [{timed_stages:[{...stage,setpoint_f:355}]},{timed_stages:[stage,stage]},{timed_stages:[{...stage,start_at:params.finish_at}]},{timed_stages:[{...stage,start_at:new Date(start).toISOString()}]},{mode:"probe",probe_channel:"p0",target_f:145,timed_stages:[stage]}]){
        assert.throws(()=>parseCookSpec({...params,...options},start),/Timed stages/);
    }
});
test("One passive preflight failure sends nothing and permits next fresh calculation; second failure pauses",async()=>{
    for(const recover of [true,false]){
        const f=fixture();const s=(await f.call("prepare",params)).session;await arm(f,s.id);
        const read=f.deps.readFresh;let fail=true;
        f.deps.readFresh=async(id,model,afterDevice=null)=>{
            if(afterDevice!==null&&fail)throw Error("passive connection timeout");
            return read(id,model);
        };
        let result=await f.call("step",{session_id:s.id});
        assert.equal(result.session.status,"active");assert.equal(result.session.result.preflight_deferred,true);assert.equal(f.sent.length,0);
        fail=!recover;f.advance(15*60000);
        result=await f.call("step",{session_id:s.id});
        assert.equal(result.session.status,recover?"active":"paused");assert.equal(f.sent.length,recover?1:0);
    }
});
test("A concurrent owner direction is not overwritten by a previously submitted adjustment",async()=>{
    const f=fixture();const s=(await f.call("prepare",params)).session;await arm(f,s.id);
    await f.call("direction",{session_id:s.id,kind:"temperature",value:235});
    const submit=f.deps.submit;
    f.deps.submit=async(...args)=>{
        await submit(...args);
        await f.call("direction",{session_id:s.id,kind:"temperature",value:225});
        return true;
    };
    const r=await f.call("step",{session_id:s.id});
    assert.equal(r.session.expected.setpoint_f,235);assert.equal(r.session.direction.value,225);
    assert.equal(f.sent.length,1);
});
test("15-minute cadence stays bounded and missed 40-minute window halts future commands",async()=>{
    const f=fixture();const s=(await f.call("prepare",params)).session;await arm(f,s.id);
    await f.call("step",{session_id:s.id});assert.equal(f.sent.length,1);
    f.advance(5*60000);await f.call("step",{session_id:s.id});assert.equal(f.sent.length,1);
    f.advance(10*60000);await f.call("step",{session_id:s.id});assert.equal(f.sent.length,2);
    f.advance(41*60000);const r=await f.call("step",{session_id:s.id});
    assert.equal(r.session.status,"paused");assert.equal(f.sent.length,2);
});

test("Ironwood XL full cook envelope and smoke preference at native low setpoint",()=>{
    const spec=parseCookSpec({...params,max_f:500,timed_setpoint_f:165,allow_smoke:true,prefer_smoke:true},start);
    assert.deepEqual(chooseCookAction(spec,state(start,165),[],start),{kind:"super_smoke",value:true,reason:"Authorized smoke preference"});
    const staged=parseCookSpec({...params,max_f:500,timed_setpoint_f:500},start);
    assert.equal(chooseCookAction(staged,state(start,450),[],start).value,460);
});
