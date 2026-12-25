/**
 * WiFIRE Cook Monitor: read-only adapter derived from
 * johnvoipguy/Traeger-WiFire @8971c5b21864b4aca9b27d2f1c50c8fc01a161c4.
 * Copyright (c) 2025 John Watkins @johnvoipguy; MIT license in LICENSE.
 * The upstream auth, subscribed MQTT topic and sensor fields were adapted
 * from custom_components/traeger/traeger.py and sensor.py. No commands are exposed.
 */
const API = "https://mobile-iot-api.iot.traegergrills.io";
const COGNITO = "https://cognito-idp.us-west-2.amazonaws.com/";
const CLIENT_ID = "4id473dsrcq4kevlgrikukqn2a";
const enc = new TextEncoder(), dec = new TextDecoder();
const json = (obj, status=200) => new Response(JSON.stringify(obj), {
  status, headers: {"content-type":"application/json;charset=utf-8","cache-control":"no-store"}
});
class PublicError extends Error {}
const safeError = (message) => new PublicError(message);
const publicMessage = (e) => e instanceof PublicError ? e.message : "Integration failed; no credential details are exposed.";
const uid = r => r.headers.get("oai-authenticated-user-id");
const b64 = a => btoa(String.fromCharCode(...a));
const unb64 = s => Uint8Array.from(atob(s), ch=>ch.charCodeAt(0));
const nowISO = () => new Date().toISOString();
const number = v => (typeof v==="number" || (typeof v==="string" && v.trim()!=="")) && Number.isFinite(Number(v)) ? Number(v) : null;
const inRange = (v,a,b) => v!==null && v>=a && v<=b ? v:null;
const active = v => v===true || v===1 || v==="1";
const modes = {2:"Sleeping",3:"Idle",4:"Igniting",5:"Preheating",6:"Manual Cook",7:"Custom Cook",8:"Cool Down",9:"Shutdown",99:"Offline"};
async function requestJson(url, options={}, fetcher=fetch) {
  let response;
  try { response = await fetcher(url, {...options, redirect:"error",signal:AbortSignal.timeout(9000)}); }
  catch { throw safeError("Traeger cloud connection failed or timed out."); }
  if (!response.ok) throw safeError("Traeger cloud returned HTTP "+response.status+". Check connection or try again later.");
  try { return await response.json(); } catch { throw safeError("Traeger returned unreadable data."); }
}
async function cognito(authFlow, params, fetcher=fetch) {
  const result=await requestJson(COGNITO,{
    method:"POST",
    headers:{"content-type":"application/x-amz-json-1.1","x-amz-target":"AWSCognitoIdentityProviderService.InitiateAuth","x-amz-date":new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z")},
    body:JSON.stringify({AuthParameters:params,AuthFlow:authFlow,ClientId:CLIENT_ID}),
  },fetcher);
  if (result.ChallengeName) throw safeError("Traeger requires an additional sign-in challenge. This prototype does not support it.");
  const a=result.AuthenticationResult;
  if (typeof a?.IdToken!=="string" || !a.IdToken || !Number.isFinite(Number(a.ExpiresIn)) || Number(a.ExpiresIn)<=0) throw safeError("Traeger authentication was not confirmed.");
  return {idToken:a.IdToken,refreshToken:a.RefreshToken??params.REFRESH_TOKEN,expiresAt:Date.now()+Number(a.ExpiresIn)*1000};
}
async function key(env) {
  if (!env.AUTH_ENCRYPTION_KEY) throw safeError("Connection encryption is not configured.");
  return crypto.subtle.importKey("raw",unb64(env.AUTH_ENCRYPTION_KEY),{name:"AES-GCM"},false,["encrypt","decrypt"]);
}
async function seal(auth, owner, env) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(owner)},await key(env),enc.encode(JSON.stringify(auth)));
  return b64(iv)+"."+b64(new Uint8Array(cipher));
}
async function unseal(s,owner,env) {
  const [iv,cipher]=s.split(".");
  try {
    const data=await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv),additionalData:enc.encode(owner)},await key(env),unb64(cipher));
    return JSON.parse(dec.decode(data));
  } catch { throw safeError("Connection credentials could not be decrypted. Reconnect from the private page."); }
}
async function saveAuth(auth,owner,env) {
  if(!env.DB) throw safeError("Cook database is unavailable.");
  if(!auth.refreshToken) throw safeError("Traeger did not issue a refresh token; durable connection was not established.");
  const ciphertext=await seal(auth,owner,env);
  await env.DB.prepare("INSERT INTO connections(user_id,encrypted_auth,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET encrypted_auth=excluded.encrypted_auth,updated_at=excluded.updated_at")
    .bind(owner,ciphertext,nowISO()).run();
}
async function getAuth(owner,env,fetcher=fetch) {
  const row=await env.DB.prepare("SELECT encrypted_auth FROM connections WHERE user_id=?").bind(owner).first();
  if(!row) throw safeError("Not connected. Connect your own Traeger account on the private WiFIRE page.");
  let a=await unseal(row.encrypted_auth,owner,env);
  if(a.expiresAt<Date.now()+90000){
    a=await cognito("REFRESH_TOKEN_AUTH",{REFRESH_TOKEN:a.refreshToken},fetcher);
    await saveAuth(a,owner,env);
  }
  return a;
}
async function listGrills(auth,fetcher=fetch) {
  const r=await requestJson(API+"/users/self",{headers:{authorization:"Bearer "+auth.idToken}},fetcher);
  if(!Array.isArray(r.things)) throw safeError("Traeger did not return a grill list.");
  return r.things.filter(x=>typeof x?.thingName==="string" && /^[\w.-]{1,128}$/.test(x.thingName))
    .map(x=>({grill_id:x.thingName,name:String(x.friendlyName??"Traeger grill").slice(0,100)}));
}
function validSignedURL(raw) {
  let u;try{u=new URL(raw)}catch{throw safeError("Invalid MQTT connection URL.");}
  // AWS IoT regional hostname only; do not forward a signed URL elsewhere.
  if(u.protocol!=="wss:" || !/^[a-z0-9-]+\.iot\.us-west-2\.amazonaws\.com$/i.test(u.hostname) ||
      (u.port && u.port!=="443") || u.username || u.password || u.hash || u.pathname!=="/mqtt")
    throw safeError("Unexpected WiFIRE MQTT endpoint; connection stopped.");
  return u;
}
function combine(...arrs) {
  const out=new Uint8Array(arrs.reduce((n,a)=>n+a.length,0));let i=0;
  for(const a of arrs){out.set(a,i);i+=a.length;}return out;
}
function field(s){const a=enc.encode(s);if(a.length>65535)throw safeError("MQTT field too long.");return combine(Uint8Array.of(a.length>>8,a.length&255),a);}
function varlen(n){let out=[];do{let b=n%128;n=Math.floor(n/128);out.push(b+(n?128:0));}while(n);return Uint8Array.from(out);}
function packet(type,body){return combine(Uint8Array.of(type),varlen(body.length),body);}
function connectPacket(id){return packet(0x10,combine(field("MQTT"),Uint8Array.of(4,2,0,30),field(id)));}
function subscribePacket(topic){return packet(0x82,combine(Uint8Array.of(0,1),field(topic),Uint8Array.of(1)));}
function splitFrames(buffer){
  let i=0,frames=[];
  while(i<buffer.length){
    let start=i,type=buffer[i++],mul=1,len=0,n=0,b;
    do{if(i>=buffer.length)return {frames,rest:buffer.slice(start)};b=buffer[i++];len+=(b&127)*mul;mul*=128;if(++n>4)throw safeError("Malformed MQTT frame.");}while(b&128);
    if(len>1024*1024)throw safeError("MQTT frame exceeds limit.");
    if(i+len>buffer.length)return {frames,rest:buffer.slice(start)};
    frames.push({type,body:buffer.slice(i,i+len)});i+=len;
  }
  return {frames,rest:new Uint8Array()};
}
function decodePublish(frame){
  const a=frame.body;if(a.length<2)throw safeError("Short MQTT publish.");
  const n=a[0]*256+a[1];let pos=2+n;
  if(pos>a.length)throw safeError("Invalid MQTT topic.");
  const topic=dec.decode(a.slice(2,pos));const qos=(frame.type>>1)&3;
  let packetId=null;if(qos>0){if(pos+2>a.length)throw safeError("Invalid MQTT packet id.");packetId=a.slice(pos,pos+2);pos+=2;}
  return {topic,qos,packetId,payload:a.slice(pos),retained:Boolean(frame.type&1)};
}
async function nextState(auth,grill,fetcher=fetch) {
  const credentials=await requestJson(API+"/mqtt-connections",{method:"POST",headers:{authorization:"Bearer "+auth.idToken,"content-type":"application/json"},body:"{}"},fetcher);
  const url=validSignedURL(credentials.signedUrl);
  url.protocol="https:";
  let response;
  try{response=await fetcher(url.toString(),{headers:{Upgrade:"websocket","Sec-WebSocket-Protocol":"mqtt"},redirect:"error",signal:AbortSignal.timeout(8000)});}
  catch{throw safeError("WiFIRE WebSocket connection failed.");}
  const ws=response.webSocket;if(!ws)throw safeError("WiFIRE MQTT WebSocket is unavailable in this host or service.");
  const topic="prod/thing/update/"+grill;
  let buffer=new Uint8Array(),done=false,timer;
  return new Promise((resolve,reject)=>{
    function finish(err,result){if(done)return;done=true;clearTimeout(timer);try{ws.close(1000,"finished");}catch{};err?reject(err):resolve(result);}
    let chain=Promise.resolve();
    ws.addEventListener("message",ev=>{chain=chain.then(async()=>{
      if(done)return;
      const data=typeof ev.data==="string"?enc.encode(ev.data):ev.data instanceof ArrayBuffer?new Uint8Array(ev.data):new Uint8Array(await ev.data.arrayBuffer());
      buffer=combine(buffer,data);const parsed=splitFrames(buffer);buffer=parsed.rest;
      for(const f of parsed.frames){
        const t=f.type>>4;
        if(t===2){if(f.body.length!==2||f.body[1]!==0)throw safeError("WiFIRE MQTT authentication rejected.");ws.send(subscribePacket(topic));}
        else if(t===9){if(f.body.length<3||f.body[2]===128)throw safeError("WiFIRE subscription rejected.");}
        else if(t===3){
          const p=decodePublish(f);
          if(p.qos===1)ws.send(packet(0x40,p.packetId));
          // Ignore retained frames: arrival time alone does not make retained data live.
          if(p.topic!==topic||p.retained)continue;
          let state;try{state=JSON.parse(dec.decode(p.payload));}catch{continue;}
          if(state?.status && typeof state.status==="object")return finish(null,state);
        }
      }
    }).catch(()=>finish(safeError("WiFIRE MQTT data could not be decoded.")));});
    ws.addEventListener("close",()=>finish(safeError("WiFIRE MQTT closed before a live reading arrived.")));
    ws.addEventListener("error",()=>finish(safeError("WiFIRE MQTT connection error.")));
    timer=setTimeout(()=>finish(safeError("No fresh WiFIRE message arrived. Grill may be offline or passive telemetry unavailable; use the Traeger app.")),16000);
    try{ws.accept();ws.send(connectPacket("cook-monitor-"+crypto.randomUUID().slice(0,12)));}catch{finish(safeError("WiFIRE MQTT handshake failed."));}
  });
}
function normalizeState(state,grill,ts=nowISO()){
  const s=state.status??{},units=number(s.units)===0?"C":number(s.units)===1?"F":null;
  const toF=v=>{const n=number(v);return n===null||units===null?null:Math.round((units==="C"?n*1.8+32:n)*10)/10;};
  const connected=active(s.connected),code=number(s.system_status);
  const probes=(Array.isArray(s.acc)?s.acc:[]).filter(a=>a?.type==="probe"||a?.btprobe).flatMap(a=>{
    const channel=a.channel??a.uuid;const p=a.probe??a.btprobe;
    if(typeof channel!=="string"||!p)return [];
    const online=connected&&active(a.con);
    return [{channel:channel.slice(0,100),connected:online,temperature_f:online?inRange(toF(p.get_temp),-40,650):null,target_f:online?inRange(toF(p.set_temp),32,300):null}];
  });
  return {grill_id:grill.grill_id,name:grill.name,received_at:ts,connected,mode:modes[code]??"Unknown",reported_units:units,
    grill_f:connected?inRange(toF(s.grill),-40,750):null,setpoint_f:connected?inRange(toF(s.set),32,750):null,
    pellets_pct:connected&&active(state.features?.pellet_sensor_connected)?inRange(number(s.pellet_level),0,100):null,probes};
}
async function capture(owner,env,grillId,fetcher=fetch) {
  const auth=await getAuth(owner,env,fetcher),grills=await listGrills(auth,fetcher);
  let grill=grillId?grills.find(g=>g.grill_id===grillId):grills.length===1?grills[0]:null;
  if(!grill)throw safeError("Choose a grill ID from list_grills (or connect a grill first).");
  const s=normalizeState(await nextState(auth,grill.grill_id,fetcher),grill);
  if(s.connected)await env.DB.prepare("INSERT INTO samples(user_id,grill_id,observed_at,payload) VALUES(?,?,?,?)").bind(owner,grill.grill_id,s.received_at,JSON.stringify(s)).run();
  return s;
}
const tools=[
  {name:"list_grills",description:"List the authenticated owner's Traeger grills. No control commands.",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"get_live_snapshot",description:"Attempt fresh live WiFIRE telemetry via passive MQTT; record a successful sample in the cook log. Never changes grill settings. Timeout means no confirmed live reading.",inputSchema:{type:"object",properties:{grill_id:{type:"string",description:"ID from list_grills; omit when only one grill"}},additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false}},
  {name:"get_cook_history",description:"Retrieve recorded telemetry for a grill within the given lookback window. Only sampled readings, not continuous monitoring.",inputSchema:{type:"object",properties:{grill_id:{type:"string"},hours:{type:"integer",minimum:1,maximum:168,default:12}},required:["grill_id"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"connection_status",description:"Check whether private encrypted Traeger sign-in has been configured, without returning credentials.",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:{readOnlyHint:true}}
];
async function executeTool(name,args,owner,env){
  if(!owner)throw safeError("Authentication required.");
  switch(name){
    case "connection_status":return {configured:!!(await env.DB.prepare("SELECT 1 FROM connections WHERE user_id=?").bind(owner).first()),grill_control:"disabled",live_verified:false};
    case "list_grills":return {grills:await listGrills(await getAuth(owner,env))};
    case "get_live_snapshot":return capture(owner,env,args.grill_id);
    case "get_cook_history":{
      if(typeof args.grill_id!=="string"||!args.grill_id)throw safeError("Grill ID required.");
      const hours=Number.isInteger(args.hours)?Math.min(168,Math.max(1,args.hours)):12;
      const after=new Date(Date.now()-hours*3600000).toISOString();
      const rows=await env.DB.prepare("SELECT payload FROM samples WHERE user_id=? AND grill_id=? AND observed_at>=? ORDER BY observed_at DESC LIMIT 600").bind(owner,args.grill_id,after).all();
      return {samples:rows.results.reverse().map(r=>JSON.parse(r.payload)),note:"Sampled readings only; gaps and no data are not evidence of grill status."};
    }
    default:throw safeError("Unsupported tool.");
  }
}
async function mcp(request,env){
  let p;try{p=await request.json();}catch{return json({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}},400);}
  if(!p || typeof p!=="object" || Array.isArray(p) || p.jsonrpc!=="2.0" || typeof p.method!=="string")return json({jsonrpc:"2.0",id:null,error:{code:-32600,message:"Invalid request"}},400);
  const id=p.id??null,respond=result=>json({jsonrpc:"2.0",id,result});
  switch(p.method){
    case "server/discover":return respond({supportedVersions:["2026-07-28"],capabilities:{tools:{}}});
    case "initialize":return respond({protocolVersion:"2026-07-28",capabilities:{tools:{}},serverInfo:{name:"WiFIRE Cook Monitor",version:"0.1.0"}});
    case "notifications/initialized":return new Response(null,{status:202});
    case "tools/list":return respond({tools});
    case "tools/call":
      try{const result=await executeTool(p.params?.name,p.params?.arguments??{},uid(request),env);return respond({content:[{type:"text",text:JSON.stringify(result)}],isError:false});}
      catch(e){return respond({content:[{type:"text",text:publicMessage(e)}],isError:true});}
    default:return json({jsonrpc:"2.0",id,error:{code:-32601,message:"Method not found"}});
  }
}
const page=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WiFIRE Cook Monitor</title>
<style>body{font:16px system-ui;background:#f6f4ef;color:#252522;margin:0}main{max-width:650px;margin:7vh auto;padding:24px}h1{font-size:2.7rem;line-height:1.05}section{background:white;padding:24px;border:1px solid #ddd4c6;border-radius:15px}input,button{font:inherit;padding:12px;margin:8px 0;box-sizing:border-box}input{width:100%;border:1px solid #999;border-radius:7px}button{background:#a84320;color:white;border:0;border-radius:7px;cursor:pointer}small{line-height:1.6}#out{white-space:pre-wrap;overflow-wrap:anywhere}label{display:block;font-weight:600}</style></head><body><main><p>PRIVATE CONNECTION · BETA</p><h1>WiFIRE Cook Monitor</h1><p>Link your own Traeger account to let ChatGPT read fresh grill and probe temperatures and record samples. No grill controls are enabled.</p>
<section><h2>Connect Traeger</h2><p>This is an independent, unofficial integration, not a Traeger sign-in website. Credentials are forwarded to Traeger's AWS Cognito sign-in endpoint; your password is not stored. An encrypted refresh token is retained for subsequent readings. MFA challenges are not supported in this prototype.</p>
<form id="connect"><label>Traeger account email<input name="username" type="email" autocomplete="username" required></label><label>Traeger password<input name="password" type="password" autocomplete="current-password" required></label><button>Connect my account</button></form><button id="status">Check connection</button> <button id="disconnect">Disconnect</button><p id="out" role="status"></p></section><p><small>Keep Traeger’s own alerts active and supervise the grill. This app does not certify temperatures or continuously monitor by itself. On disconnect, stored sign-in tokens are removed; previously recorded temperature samples remain private.</small></p></main>
<script>
const out=document.querySelector('#out'),form=document.querySelector('#connect');
async function api(path,body){out.textContent='Working…';try{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})});const j=await r.json();out.textContent=JSON.stringify(j,null,2);}catch{out.textContent='Connection request failed.'}}
form.addEventListener('submit',async e=>{e.preventDefault();const d=new FormData(form);const body={username:d.get('username'),password:d.get('password')};form.password.value='';await api('/connect',body);body.password='';});
document.querySelector('#status').onclick=()=>api('/status');
document.querySelector('#disconnect').onclick=()=>{if(confirm('Disconnect Traeger?'))api('/disconnect');};
</script></body></html>`;
async function browserAction(request,env,path){
  const owner=uid(request);if(!owner)return json({error:"ChatGPT sign-in required."},401);
  if(request.headers.get("origin")!==new URL(request.url).origin)return json({error:"Same-origin request required."},403);
  try {
    if(path==="/status")return json(await executeTool("connection_status",{},owner,env));
    if(path==="/disconnect"){await env.DB.prepare("DELETE FROM connections WHERE user_id=?").bind(owner).run();return json({connected:false});}
    const body=await request.json();
    if(typeof body.username!=="string"||typeof body.password!=="string"||body.username.length>254||body.password.length>1024||!body.username||!body.password)return json({error:"Enter your Traeger credentials."},400);
    const a=await cognito("USER_PASSWORD_AUTH",{USERNAME:body.username,PASSWORD:body.password});
    const grills=await listGrills(a);
    await saveAuth(a,owner,env);
    return json({connected:true,grills,message:"Authentication confirmed; live telemetry still requires a successful read."});
  }catch(e){return json({error:publicMessage(e)},400);}
}
export {normalizeState,validSignedURL,connectPacket,subscribePacket,splitFrames,decodePublish,executeTool,cognito,listGrills,nextState,seal,unseal};
export default {async fetch(request,env){
  const {pathname}=new URL(request.url);
  if(pathname==="/mcp"&&request.method==="POST")return mcp(request,env);
  if(pathname==="/"&&request.method==="GET")return new Response(page,{headers:{"content-type":"text/html;charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","content-security-policy":"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'"}});
  if(["/connect","/disconnect","/status"].includes(pathname)&&request.method==="POST")return browserAction(request,env,pathname);
  return json({error:"Not found"},404);
}};
