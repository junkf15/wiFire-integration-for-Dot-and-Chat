/** Synthetic navigation/authority separation: no network or actual grill writes. */
import test from "node:test";
import assert from "node:assert/strict";
import worker,{dashboardOrigin,withDashboardHandoff} from "../worker/index.js";

test("Only trusted HTTPS deployment origins are used, not an arbitrary gateway or redirect",()=>{
    assert.equal(dashboardOrigin("https://example.test","https://gateway.invalid/mcp"),"https://example.test/");
    for(const url of ["http://example.test","https://a@b.test","https://example.test/path","https://example.test/?redirect=x","https://example.test/#x","javascript:alert(1)"])
        assert.equal(dashboardOrigin(url,"https://gateway.invalid/mcp"),null);
    assert.equal(dashboardOrigin(undefined,"https://gateway.invalid/mcp"),null);
    assert.equal(dashboardOrigin(undefined,"https://demo.chatgpt.site/mcp"),"https://demo.chatgpt.site/");
});

test("Only fresh enabled draft/pending plans receive an approval link; other statuses cannot grant authority",()=>{
    const now=Date.now(), origin="https://example.test/", future=new Date(now+60000).toISOString();
    const plan={id:"example",status:"pending",expires_at:future};
    const session={id:"example",status:"draft",spec:{expires_ms:now+60000}};
    for(const name of ["prepare_grill_adjustment","get_grill_adjustment"]){
        const r=withDashboardHandoff(name,{enabled:true,plan},origin,now);
        assert.equal(r.approval_url,origin+"#control-panel");
        assert.equal(r.approval_required,true);
        assert.deepEqual(r.plan,plan);
        for(const value of [{enabled:false,plan},{enabled:true,plan:{...plan,status:"approved"}},{enabled:true,plan:{...plan,expires_at:new Date(now-1).toISOString()}}])
            assert.equal(withDashboardHandoff(name,value,origin,now).approval_url,null);
    }
    for(const name of ["prepare_cook_session","get_cook_session"]){
        const r=withDashboardHandoff(name,{enabled:true,session},origin,now);
        assert.equal(r.approval_url,origin+"#cook-session-panel");
        assert.deepEqual(r.session,session);
        assert.equal(withDashboardHandoff(name,{enabled:true,session:{...session,status:"active"}},origin,now).approval_url,null);
    }
    assert.equal(withDashboardHandoff("prepare_grill_adjustment",{enabled:true,plan},null,now).approval_url,null);
});

test("Authenticated MCP response contains browser link; unauthorized calls do not",async()=>{
    const request=(auth)=>new Request("https://gateway.invalid/mcp",{method:"POST",headers:auth?{"oai-authenticated-user-id":"fixture-owner"}:{},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"open_cook_dashboard",arguments:{}}})});
    const env={WIFIRE_DASHBOARD_ORIGIN:"https://example.test",DB:{prepare(){return {bind(){return {first:async()=>null};}};}}};
    const r=(await (await worker.fetch(request(true),env)).json()).result;
    assert.equal(r.structuredContent.dashboard_url,"https://example.test/");
    assert.equal(r.structuredContent.session_control,"disabled");
    const denied=(await (await worker.fetch(request(false),env)).json()).result;
    assert.equal(denied.isError,true);assert.doesNotMatch(JSON.stringify(denied),/example\.test/);
});
