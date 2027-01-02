/**
 * Dashboard regression: server routes and browser view, with synthetic
 * inventory and readings only. No real Traeger traffic or physical commands.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import worker from "../worker/index.js";

const ownerHeaders = {
    "oai-authenticated-user-id": "fixture-owner",
    origin: "https://example.test",
};
const request = (path, body = {}, headers = ownerHeaders) =>
    new Request("https://example.test" + path, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
    });
const sample = {
    grill_id: "fixture-grill",
    name: "Fixture grill",
    received_at: "2026-01-01T12:00:00Z",
    connected: true,
    mode: "Manual Cook",
    reported_units: "F",
    grill_f: 225,
    setpoint_f: 225,
    pellets_pct: 55,
    probes: [{ channel: "p0", connected: true, temperature_f: 100, target_f: 145 }],
    reported_settings: {super_smoke:true,keep_warm:false},
};

test("Every dashboard action requires authenticated same-origin identity before DB access", async () => {
    const env = {
        get DB() {
            throw Error("Unauthorized browser must not access database");
        },
    };
    for (const path of ["/grills", "/snapshot", "/history", "/weather-config", "/supervised-control", "/cook-session"]) {
        assert.equal((await worker.fetch(request(path, {}, {}), env)).status, 401);
        assert.equal(
            (
                await worker.fetch(
                    request(path, {}, { ...ownerHeaders, origin: "https://foreign.test" }),
                    env,
                )
            ).status,
            403,
        );
    }
});

test("Browser history delegates to the owner-scoped MCP query and rejects invalid ID", async () => {
    const queries = [];
    const env = {
        DB: {
            prepare(sql) {
                return {
                    bind(...args) {
                        queries.push({ sql, args });
                        return {
                            all: async () => ({ results: [{ payload: JSON.stringify(sample) }] }),
                        };
                    },
                };
            },
        },
    };
    const response = await worker.fetch(
        request("/history", { grill_id: "fixture-grill", hours: 12, user_id: "other-owner" }),
        env,
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).samples, [sample]);
    assert.deepEqual(queries[0].args.slice(0, 2), ["fixture-owner", "fixture-grill"]);
    assert.equal(
        (await worker.fetch(request("/history", { grill_id: "x/another-topic" }), env)).status,
        400,
    );
    assert.equal((await worker.fetch(request("/snapshot", { grill_id: "" }), env)).status, 400);
    assert.equal(queries.length, 1);
});

test("Browser snapshot without stored connection fails closed, never invents data", async () => {
    const env = {
        DB: {
            prepare() {
                return {
                    bind(owner) {
                        assert.equal(owner, "fixture-owner");
                        return { first: async () => null };
                    },
                };
            },
        },
    };
    const r = await worker.fetch(request("/snapshot", { grill_id: "fixture-grill" }), env);
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /Not connected/);
});

/**
 * Create the minimal DOM interface the real inline script uses. The fake
 * fetch callable returns only static JSON fixtures. No browser or grill network.
 */
async function browserFixture({
    configured = true,
    hash = "", failHistory = false,
    grills = [{ grill_id: "fixture-grill", name: "Fixture grill" }],
    sessionResponse = () => new Response(JSON.stringify({enabled:false,session:null})),
    controlResponse = () => new Response(JSON.stringify({enabled:false,plan:null})),
} = {}) {
    const elements = new Map(),
        calls = [];
    class Element {
        constructor() {
            this.childNodes = [];
        this.style = {};
        this.attributes = {};
            this.textContent = "";
            this.value = "";
            this.hidden = false;
            this.disabled = false;
            this.handlers = {};
            this.password = { value: "" };
        }
        setAttribute(key, value) { this.attributes[key] = value; }
    append(...children) {
            this.childNodes.push(...children);
        }
        replaceChildren(...children) {
            this.childNodes = children;
        }
        addEventListener(name, fn) {
            this.handlers[name] = fn;
        }
    }
    const document = {
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, new Element());
            return elements.get(id);
        },
        createElement() {
            return new Element();
        },
        createElementNS(namespace, tag) {
            const e = new Element(); e.tagName = tag; return e;
        },
    };
    const html = await (await worker.fetch(new Request("https://example.test/"), {})).text();
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    let failSnapshot = false,
        stored = [sample];
    const mockFetch = async (path, options) => {
        const body = JSON.parse(options.body);
        calls.push({ path, body });
        switch (path) {
            case "/status":
                return new Response(
                    JSON.stringify({ configured, grill_control: "disabled", live_verified: false }),
                );
            case "/grills":
                return new Response(JSON.stringify({ grills }));
            case "/cook-session":
                return sessionResponse(body);
            case "/supervised-control":
                return controlResponse(body);
            case "/history":
                if(failHistory)return new Response(JSON.stringify({error:"History unavailable"}),{status:500});
                return new Response(JSON.stringify({ samples: stored }));
            case "/snapshot":
                if (failSnapshot)
                    return new Response(
                        JSON.stringify({ error: "No fresh WiFIRE message arrived." }),
                        { status: 400 },
                    );
                stored = [...stored, { ...sample, grill_f: 230 }];
                return new Response(JSON.stringify(stored.at(-1)));
            case "/connect":
                return new Response(JSON.stringify({ connected: true, grills }));
            case "/disconnect":
                return new Response(JSON.stringify({ connected: false }));
            default:
                throw Error("Unexpected route");
        }
    };
    class FakeFormData {
        get(key) {
            return key === "username" ? "fixture@example.invalid" : "fixture-password";
        }
    }
    await runInNewContext(script, {
        document,
        location:{hash},
        fetch: mockFetch,
        FormData: FakeFormData,
        confirm: () => true,
    });
    return {
        document,
        calls,
        fail: () => {
            failSnapshot = true;
        },
    };
}

test("Saved connection opens dashboard with historical sample and no automatic live request", async () => {
    const { document, calls } = await browserFixture();
    const el = (id) => document.getElementById(id);
    assert.equal(el("setup").hidden, true);
    assert.equal(el("dashboard").hidden, false);
    assert.equal(el("grill-temp").textContent, "225°F");
    assert.equal(el("smoke-indicator").textContent,"On");
    assert.equal(el("warm-indicator").textContent,"Off");
    assert.equal(el("cook-analytics").childNodes[0].tagName, "svg");
    assert.match(el("sample-label").textContent, /Most recent stored sample/);
    assert.deepEqual(
        calls.map((call) => call.path),
        ["/status", "/grills", "/cook-session", "/supervised-control", "/history"],
    );
});

test("Live refresh renders actual response, and failure labels previous sample stale", async () => {
    const { document, calls, fail } = await browserFixture();
    const el = (id) => document.getElementById(id);
    await el("refresh").onclick();
    assert.equal(el("grill-temp").textContent, "230°F");
    assert.match(el("out").textContent, /received and recorded/);
    assert.equal(calls.filter((call) => call.path === "/snapshot").length, 1);
    fail();
    await el("refresh").onclick();
    assert.equal(el("grill-temp").textContent, "230°F");
    assert.match(el("sample-label").textContent, /not current/);
    assert.match(el("out").textContent, /No fresh/);
});

test("First successful connection switches from setup to dashboard and makes one read", async () => {
    const { document, calls } = await browserFixture({ configured: false });
    const el = (id) => document.getElementById(id);
    assert.equal(el("setup").hidden, false);
    await el("connect").handlers.submit({ preventDefault() {} });
    assert.equal(el("dashboard").hidden, false);
    assert.equal(el("setup").hidden, true);
    assert.equal(el("connect").password.value, "");
    assert.equal(calls.filter((call) => call.path === "/snapshot").length, 1);
});

test("Multiple account grills require selection; disconnect clears view without any new snapshot", async () => {
    const { document, calls } = await browserFixture({
        grills: [
            { grill_id: "first", name: "First" },
            { grill_id: "second", name: "Second" },
        ],
    });
    const el = (id) => document.getElementById(id);
    assert.equal(el("grill-select").value, "");
    assert.equal(
        calls.some((call) => ["/snapshot", "/history"].includes(call.path)),
        false,
    );
    await el("disconnect").onclick();
    assert.equal(el("dashboard").hidden, true);
    assert.equal(el("setup").hidden, false);
    assert.equal(el("grill-temp").textContent, "—");
});

/** Set the draft fields exactly as the owner would, with future local dates. */
function enterTimedPlan(el) {
    for (const [field,value] of Object.entries({
        mode:"timed", timed:"225", min:"165", max:"300",
        finish:new Date(Date.now()+3600000).toISOString(),
        expiry:new Date(Date.now()+7200000).toISOString(),
    })) el("session-"+field).value=value;
}

test("Mobile dashboard exposes missing fields and server rejection beside cook controls", async () => {
    const {document,calls}=await browserFixture({
        sessionResponse:body=>body.action==="prepare"
            ?new Response(JSON.stringify({error:"Current native setpoint is outside the requested cook range. Choose an envelope that includes it."}),{status:400})
            :new Response(JSON.stringify({enabled:false,session:null})),
    });
    const el=id=>document.getElementById(id);
    enterTimedPlan(el); el("session-finish").value="";
    await el("session-prepare").onclick();
    assert.match(el("session-error").textContent,/desired cook completion/);
    assert.equal(calls.filter(c=>c.body.action==="prepare").length,0);
    enterTimedPlan(el);
    await el("session-prepare").onclick();
    assert.match(el("session-error").textContent,/outside the requested cook range/);
    assert.equal(calls.filter(c=>c.body.action==="prepare").length,1);
    assert.equal(el("session-arm").disabled,true);
});

test("Runtime ready authorizes existing exact draft in one click, without checkbox", async () => {
    let enabled=false, activateCount=0;
    const spec={grill_id:"fixture-grill",mode:"probe",probe_channel:"p0",target_f:135,min_f:165,max_f:300,finish_ms:Date.now()+3600000,expires_ms:Date.now()+7200000,allow_smoke:false,allow_warm:false};
    const {document,calls}=await browserFixture({
        sessionResponse:body=>{
            if(body.action==="activate"){
                activateCount++;
                assert.equal(body.authorize,true);
                assert.equal(body.session_id,"fixture-session");
                return new Response(JSON.stringify({enabled,session:{id:"fixture-session",status:"active",spec}}));
            }
            return new Response(JSON.stringify({enabled,session:{id:"fixture-session",status:"draft",spec}}));
        },
    });
    const el=id=>document.getElementById(id);
    assert.match(el("session-readiness").textContent,/runtime disabled/);
    assert.equal(el("session-arm").disabled,true);
    enabled=true;
    await el("session-check").onclick();
    assert.match(el("session-readiness").textContent,/Ready to authorize/);
    assert.equal(el("session-target").value,"135");
    assert.equal(el("session-arm").disabled,false);
    await el("session-arm").onclick();
    assert.equal(activateCount,1);
    assert.equal(calls.filter(c=>c.body.action==="prepare").length,0);
    assert.match(el("session-preview").textContent,/active/);
    assert.equal(el("session-arm").disabled,true);
});

test("One click prepares and authorizes the user's own edited target",async()=>{
    const spec={grill_id:"fixture-grill",mode:"probe",probe_channel:"p0",target_f:145,min_f:165,max_f:300,
        finish_ms:Date.now()+3600000,expires_ms:Date.now()+7200000,allow_smoke:false,allow_warm:false,prefer_smoke:false,confirmed_model:"Ironwood XL"};
    let current={id:"prior",status:"draft",spec};
    const {document,calls}=await browserFixture({
        sessionResponse:body=>{
            if(body.action==="prepare")current={id:"new",status:"draft",spec:{...spec,target_f:body.target_f,
                finish_ms:Date.parse(body.finish_at),expires_ms:Date.parse(body.expires_at)}};
            if(body.action==="activate"){
                assert.equal(body.session_id,"new");assert.equal(body.authorize,true);
                current={...current,status:"active"};
            }
            return new Response(JSON.stringify({enabled:true,session:current}));
        },
    });
    const el=id=>document.getElementById(id);
    el("session-target").value="130"; el("session-target").oninput();
    assert.equal(el("session-arm").textContent,"Prepare & authorize cook");
    await el("session-arm").onclick();
    assert.deepEqual(calls.filter(c=>c.path==="/cook-session").map(c=>c.body.action),["status","prepare","activate"]);
    assert.equal(current.spec.target_f,130);
    assert.equal(current.status,"active");
});

test("Authorization failure stays local and next click recovers status without repeating active authorization",async()=>{
    let calls=0, active=false;
    const spec={grill_id:"fixture-grill",mode:"timed",min_f:165,max_f:300,timed_setpoint_f:225,finish_ms:Date.now()+3600000,expires_ms:Date.now()+7200000,allow_smoke:false,allow_warm:false};
    const {document}=await browserFixture({
        sessionResponse:body=>{
            if(body.action==="activate"){
                calls++;active=true;
                return new Response(JSON.stringify({error:"Response unavailable; check current plan."}),{status:400});
            }
            return new Response(JSON.stringify({enabled:true,session:{id:"fixture-session",status:active?"active":"draft",spec}}));
        },
    });
    const el=id=>document.getElementById(id);
    await el("session-arm").onclick();
    assert.match(el("session-error").textContent,/Response unavailable/);
    await el("session-arm").onclick();
    assert.equal(calls,1);
    assert.match(el("session-preview").textContent,/active/);
});

test("Failed or non-JSON plan status remains visible locally instead of being swallowed", async () => {
    const {document}=await browserFixture({
        sessionResponse:()=>new Response("<html>sign in</html>",{status:401}),
        controlResponse:()=>new Response(JSON.stringify({error:"Proposal database unavailable. Check status."}),{status:400}),
    });
    const el=id=>document.getElementById(id);
    assert.match(el("session-error").textContent,/HTTP 401.*sign-in/);
    assert.match(el("control-error").textContent,/Proposal database unavailable/);
});

test("All editable dashboard and widget fields have adjacent accessible help disclosures", async () => {
    const html=await(await worker.fetch(new Request("https://example.test/"),{})).text();
    const {WIDGET_HTML}=await import("../worker/chat-widget.js");
    for(const source of [html,WIDGET_HTML]){
        const labels=[...source.matchAll(/<label(?: [^>]*)?>[\s\S]*?<\/label>/g)];
        assert.ok(labels.length>=10);
        for(const match of labels)assert.match(source.slice(match.index+match[0].length),/^<details class="field-help"><summary aria-label="Help:/,match[0]);
        assert.match(source,/role="alert"/);
        assert.match(source,/width:16px; height:16px/);
    }
});


test("standalone smoke preparation omits probe input and disables its field",async()=>{
    const {document,calls}=await browserFixture();
    const el=id=>document.getElementById(id);
    el("control-kind").value="super_smoke";el("control-kind").onchange();
    el("control-switch").value="false";
    assert.equal(el("control-probe").disabled,true);
    await el("control-prepare").onclick();
    const req=calls.find(c=>c.path==="/supervised-control"&&c.body.action==="prepare");
    assert.equal(req.body.kind,"super_smoke");assert.equal(req.body.value,false);
    assert.equal(Object.hasOwn(req.body,"probe_channel"),false);
    el("control-kind").value="temperature";el("control-kind").onchange();
    assert.equal(el("control-probe").disabled,true);
    el("control-kind").value="keep_warm";el("control-kind").onchange();
    assert.equal(el("control-probe").disabled,true);
    el("control-switch").value="true";el("control-switch").onchange();
    assert.equal(el("control-probe").disabled,false);
});


test("exact temperature proposal requires one explicit onsite authorization click",async()=>{
    let plan={id:"fixture-plan",status:"pending",requested:{kind:"temperature",value:350},expires_at:new Date(Date.now()+300000).toISOString(),baseline:{control_observation:{model:"Ironwood XL"}}};
    const {document,calls}=await browserFixture({controlResponse:body=>{
        if(body.action==="approve"){assert.equal(body.onsite,true);assert.equal(body.native_checked,true);assert.equal(body.exact_change,true);plan={...plan,status:"approved"};}
        return new Response(JSON.stringify({enabled:true,plan}));
    }});
    const el=id=>document.getElementById(id);
    assert.equal(el("control-confirm").checked,false);assert.equal(el("control-approve").disabled,false);
    assert.equal(calls.filter(c=>c.body.action==="approve").length,0);
    await el("control-approve").onclick();
    assert.equal(calls.filter(c=>c.body.action==="approve").length,1);
    assert.equal(calls.filter(c=>c.body.action==="apply").length,0);
});


test("Keep Warm OFF proposal infers resume, no probe or manual field, one exact authorization click",async()=>{
    let plan={id:"fixture-resume",status:"pending",requested:{kind:"keep_warm",value:false,resume_f:180},expires_at:new Date(Date.now()+300000).toISOString(),baseline:{control_observation:{model:"Ironwood XL"}}};
    const {document,calls}=await browserFixture({controlResponse:body=>{
        if(body.action==="prepare"){assert.equal(body.kind,"keep_warm");assert.equal(body.value,false);assert.equal(Object.hasOwn(body,"resume_f"),false);assert.equal(Object.hasOwn(body,"probe_channel"),false);}
        if(body.action==="approve"){assert.equal(body.onsite,true);assert.equal(body.exact_change,true);plan={...plan,status:"approved"};}
        return new Response(JSON.stringify({enabled:true,plan}));
    }});
    const el=id=>document.getElementById(id);el("control-kind").value="keep_warm";el("control-switch").value="false";el("control-kind").onchange();
    await el("control-prepare").onclick();assert.match(el("control-preview").textContent,/resume 180°F/);
    assert.equal(el("control-probe").disabled,true);assert.equal(el("control-approve").disabled,false);
    await el("control-approve").onclick();assert.equal(calls.filter(c=>c.body.action==="approve").length,1);
});

test("Normal shutdown proposal disables unrelated fields and needs one owner authorization",async()=>{
    let plan={id:"fixture-shutdown",status:"pending",requested:{kind:"shutdown",value:true},expires_at:new Date(Date.now()+300000).toISOString(),baseline:{control_observation:{model:"Ironwood XL"}}};
    const {document,calls}=await browserFixture({controlResponse:body=>{
        if(body.action==="prepare"){
            assert.equal(body.kind,"shutdown");assert.equal(body.value,true);
            assert.equal(Object.hasOwn(body,"probe_channel"),false);
            assert.equal(Object.hasOwn(body,"resume_f"),false);
        }
        if(body.action==="approve"){assert.equal(body.onsite,true);assert.equal(body.exact_change,true);plan={...plan,status:"approved"};}
        return new Response(JSON.stringify({enabled:true,plan}));
    }});
    const el=id=>document.getElementById(id);
    el("control-kind").value="shutdown";el("control-kind").onchange();
    assert.equal(el("control-probe").disabled,true);
    assert.equal(el("control-temp").disabled,true);
    assert.equal(el("control-switch").disabled,true);
    await el("control-prepare").onclick();
    assert.match(el("control-preview").textContent,/Start native shutdown cycle/);
    assert.equal(el("control-approve").disabled,false);
    await el("control-approve").onclick();
    assert.equal(calls.filter(c=>c.body.action==="approve").length,1);
    assert.equal(calls.filter(c=>c.body.action==="apply").length,0);
});

test("Chat-prepared timed stages appear in exact plan preview and authorize once",async()=>{
    const now=Date.now(),spec={grill_id:"fixture-grill",mode:"timed",timed_setpoint_f:225,timed_stages:[{start_ms:now+30*60000,setpoint_f:245}],min_f:180,max_f:300,finish_ms:now+7200000,expires_ms:now+7500000,allow_smoke:false,allow_warm:false,prefer_smoke:false,confirmed_model:"Ironwood XL"};
    let current={id:"staged-draft",status:"draft",spec};
    const {document,calls}=await browserFixture({sessionResponse:body=>{
        if(body.action==="activate"){
            assert.equal(body.session_id,"staged-draft");assert.equal(body.authorize,true);
            current={...current,status:"active",next_checkpoint_at:new Date(now).toISOString()};
        }
        return new Response(JSON.stringify({enabled:true,session:current}));
    }});
    const el=id=>document.getElementById(id);
    assert.match(el("session-preview").textContent,/Stages:.*245°F/);
    assert.equal(JSON.parse(el("session-stages").value)[0].setpoint_f,245);
    await el("session-arm").onclick();
    assert.deepEqual(calls.filter(c=>c.path==="/cook-session").map(c=>c.body.action),["status","activate"]);
    assert.match(el("session-preview").textContent,/Next eligible checkpoint/);
});


test("Direct CookIQ authorization handoff loads exact pending proposal despite history failure",async()=>{
    const plan={id:"expected-plan",status:"pending",expires_at:new Date(Date.now()+60000).toISOString(),
        requested:{kind:"temperature",value:350},baseline:{control_observation:{model:"Ironwood XL"}},result:null};
    const {document,calls}=await browserFixture({hash:"#control-panel",failHistory:true,
        controlResponse:()=>new Response(JSON.stringify({enabled:true,plan}))});
    const el=id=>document.getElementById(id);
    assert.equal(el("control-panel").open,true);
    assert.match(el("control-preview").textContent,/temperature → 350/);
    assert.equal(el("control-approve").disabled,false);
    assert.match(el("history-label").textContent,/History unavailable/);
    assert.ok(calls.filter(c=>["/cook-session","/supervised-control"].includes(c.path)).every(c=>c.body.action==="status"));
    assert.ok(!calls.some(c=>c.path==="/snapshot"));
});
