/**
 * Analytic reference cases and privacy/error boundary tests.
 * All temperatures and coordinates below are synthetic; no real cook or
 * account data are needed. The test clock is fixed, not the runtime clock.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { cookWindows, forecastCook, summarizeCook } from "../worker/cook-analytics.js";
import { coarseLocation, weatherForSample } from "../worker/weather.js";
import { executeTool, seal } from "../worker/index.js";

const start = Date.parse("2026-01-01T12:00:00Z");
const hour = 3600000;
const sample = (minutes, temp, options = {}) => ({
    received_at: new Date(start + minutes * 60000).toISOString(),
    connected: true,
    mode: "Manual Cook",
    grill_f: 250,
    setpoint_f: 250,
    probes: [
        { channel: "p0", connected: true, temperature_f: temp, target_f: 145 },
        { channel: "p1", connected: true, temperature_f: 32, target_f: 145 },
    ],
    ...options,
});
const k = .25;
const model = t => 250 - (250 - 50) * Math.exp(-k * t / 60);
const exact = [0, 15, 30, 45, 60].map(t => sample(t, model(t)));

test("Known Newtonian warming curve recovers k and nonlinear ETA exactly", () => {
    const [f, flat] = forecastCook(exact, start + hour);
    assert.equal(f.status, "Projected (conditional)");
    assert.ok(Math.abs(f.k_per_hour - k) < 1e-10);
    const expected = start + hour + Math.log((250 - model(60)) / (250 - 145)) / k * hour;
    assert.ok(Math.abs(f.eta - expected) < 1);
    assert.equal(f.path.length, 25);
    assert.ok(Math.abs(f.path.at(-1).value - 145) < 1e-8);
    // For equal future intervals the temperature gains decrease.
    assert.ok(f.path[1].value-f.path[0].value > f.path.at(-1).value-f.path.at(-2).value);
    assert.ok(f.earliest < f.eta && f.latest > f.eta);
    assert.equal(flat.path.length, 0);
    assert.match(flat.status,/Flat/);
});

test("Forecast obeys display-only target override and excludes stale, completed, inactive and unreachable probes", () => {
    const [f] = forecastCook(exact,start+hour,160);
    assert.equal(f.target_f,160);
    assert.ok(f.eta>forecastCook(exact,start+hour)[0].eta);
    assert.match(forecastCook(exact,start+2*hour)[0].status,/stale/);
    assert.match(forecastCook(exact,start+hour,null,false)[0].status,/Historical/);
    assert.match(forecastCook(exact,start+hour,60)[0].status,/reached/);
    assert.match(forecastCook(exact,start+hour,260)[0].status,/cannot support/);
    assert.match(forecastCook(exact.slice(-2),start+hour)[0].status,/Need three/);
});

test("Forecast resets after a setpoint change, a gap, fall or recent stall", () => {
    const changed = [...exact.slice(0,-1),sample(60,model(60),{grill_f:275,setpoint_f:275})];
    assert.match(forecastCook(changed,start+hour)[0].status,/Need three/);
    const gap = [...exact,sample(120,100)];
    assert.match(forecastCook(gap,start+2*hour)[0].status,/Need three/);
    const fall = [...exact.slice(0,-1),sample(60,model(45)-3)];
    assert.match(forecastCook(fall,start+hour)[0].status,/changed|Flat/);
    const stall = [...exact,sample(75,model(60)),sample(90,model(60))];
    assert.match(forecastCook(stall,start+1.5*hour)[0].status,/stall/);
});

test("Cook windows split at reported inactivity or long gaps and deduplicate receipt times", () => {
    const rows=[sample(0,50),sample(15,60),sample(15,61),sample(30,70,{mode:"Idle"}),sample(40,75),sample(150,90)];
    const groups=cookWindows(rows.reverse());
    assert.deepEqual(groups.map(g=>g.length),[2,1,1]);
    assert.equal(groups[0][0].received_at,new Date(start).toISOString());
    const summary=summarizeCook(groups[0]);
    assert.equal(summary.observed_minutes,15);
    assert.equal(summary.weather_samples,0);
    assert.equal(summary.mean_outside_f,null);
});

test("Weather comparisons average actual captured values only", () => {
    const s=summarizeCook([sample(0,50,{weather:{temperature_f:30,relative_humidity_pct:40}}),
        sample(15,70,{weather:null}),sample(30,90,{weather:{temperature_f:36,relative_humidity_pct:50}})]);
    assert.deepEqual([s.samples,s.weather_samples,s.mean_outside_f,s.mean_humidity_pct],[3,2,33,45]);
});

test("Weather request sends only rounded coordinates and fixed current fields; validates model timestamp and units", async () => {
    const receivedAt=new Date(start).toISOString();
    const modelResult={current_units:{temperature_2m:"°F",relative_humidity_2m:"%"},current:{time:start/1000,temperature_2m:33,relative_humidity_2m:75}};
    let requests=0;
    const w=await weatherForSample({latitude:40.1234,longitude:-100.56789,owner:"private"},receivedAt,async (url,options)=>{
        requests++;
        const u=new URL(url);
        assert.equal(u.origin,"https://api.open-meteo.com");
        assert.equal(u.searchParams.get("latitude"),"40.1");
        assert.equal(u.searchParams.get("longitude"),"-100.6");
        assert.equal(u.searchParams.get("current"),"temperature_2m,relative_humidity_2m");
        assert.equal(u.searchParams.has("owner"),false);
        assert.equal(options.redirect,"error");
        return new Response(JSON.stringify(modelResult));
    });
    assert.deepEqual(w,{source:"Open-Meteo current model",valid_at:receivedAt,temperature_f:33,relative_humidity_pct:75});
    assert.equal(await weatherForSample(null,receivedAt,()=>{requests++;throw Error("Unexpected");}),null);
    assert.equal(requests,1);
    assert.equal(await weatherForSample({latitude:40,longitude:-100},receivedAt,async()=>new Response(JSON.stringify({...modelResult,current:{...modelResult.current,time:start/1000-3600}}))),null);
    assert.equal(await weatherForSample({latitude:40,longitude:-100},receivedAt,async()=>new Response("bad", {status:503})),null);
    assert.equal(await weatherForSample({latitude:40,longitude:-100},receivedAt,async()=>{throw Error("provider offline");}),null);
    assert.equal(await weatherForSample({latitude:40,longitude:-100},"not a date",async()=>{throw Error("no call");}),null);
    assert.equal(coarseLocation(91,0),null);
    assert.equal(coarseLocation("40",-100),null);
});

test("Historical analytics query binds both date boundaries and owner and never forecasts a closed window", async () => {
    const calls=[];
    const env={DB:{prepare(sql){return {bind(...args){calls.push({sql,args});return {all:async()=>({results:[...exact].reverse().map(s=>({payload:JSON.stringify(s)}))})};}};}}};
    const end=new Date(start+hour).toISOString();
    const result=await executeTool("get_cook_analysis",{grill_id:"test-grill",hours:2,end_at:end,target_f:145},"owner-a",env);
    assert.equal(result.windows.length,1);
    assert.equal(result.selected_index,0);
    assert.match(result.forecasts[0].status,/Historical/);
    assert.deepEqual(calls[0].args,["owner-a","test-grill",new Date(start-hour).toISOString(),end]);
    await assert.rejects(executeTool("get_cook_history",{grill_id:"test-grill",end_at:"invalid"},"owner-a",env),/valid historical/);
    await assert.rejects(executeTool("get_cook_analysis",{grill_id:"test-grill",target_f:301},"owner-a",env),/Forecast target/);
});

test("Weather configuration requires owned grill, rounds and binds only verified owner", async t => {
    const owner="owner-a",env={AUTH_ENCRYPTION_KEY:btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))};
    const encrypted=await seal({idToken:"fixture-id-token",refreshToken:"fixture-refresh",expiresAt:Date.now()+hour},owner,env);
    const queries=[];
    env.DB={prepare(sql){return{bind(...args){queries.push({sql,args});return{
        first:async()=>sql.includes("encrypted_auth")?{encrypted_auth:encrypted}:null,
        run:async()=>({success:true})
    };}};}};
    t.mock.method(globalThis,"fetch",async()=>new Response(JSON.stringify({things:[{thingName:"fixture-grill",friendlyName:"Fixture"}]})));
    const output=await executeTool("configure_weather_capture",{grill_id:"fixture-grill",action:"enable",latitude:40.1234,longitude:-100.5678,user_id:"owner-b"},owner,env);
    assert.deepEqual(output,{enabled:true,latitude:40.1,longitude:-100.6});
    assert.deepEqual(queries.at(-1).args,[owner,"fixture-grill",40.1,-100.6]);
    await assert.rejects(executeTool("configure_weather_capture",{grill_id:"another-grill",action:"enable",latitude:40,longitude:-100},owner,env),/account inventory/);
    const off=await executeTool("configure_weather_capture",{grill_id:"fixture-grill",action:"disable"},owner,env);
    assert.deepEqual(off,{enabled:false});
    assert.deepEqual(queries.at(-1).args,[owner,"fixture-grill"]);
});

test("Keep Warm pauses forecast and changed Super Smoke resets the heating fit",()=>{
    const warm=[...exact.slice(0,-1),sample(60,model(60),{reported_settings:{keep_warm:true,super_smoke:false}})];
    assert.match(forecastCook(warm,start+hour)[0].status,/Keep Warm/);
    const smoke=[...exact.slice(0,-1).map(s=>({...s,reported_settings:{keep_warm:false,super_smoke:false}})),sample(60,model(60),{reported_settings:{keep_warm:false,super_smoke:true}})];
    assert.match(forecastCook(smoke,start+hour)[0].status,/Need three/);
});
