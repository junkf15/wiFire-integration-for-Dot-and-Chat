/**
 * Shared cook-history analysis for both private dashboard and MCP App.
 * Uses only recorded samples; no extrapolation across cook boundaries or
 * actual grill commands. All times are UTC milliseconds internally.
 */

/**
 * Input: snapshots, including explicit reported mode and receipt timestamp.
 * Output: chronological inferred cook windows; inactivity and large gaps
 * split windows. A missing observation does not prove the grill stopped.
 */
export function cookWindows(samples) {
    const sorted = [...(Array.isArray(samples) ? samples : [])]
        .filter(s => Number.isFinite(Date.parse(s.received_at)))
        .sort((a, b) => Date.parse(a.received_at) - Date.parse(b.received_at));
    const groups = [];
    let window = [];
    for (const sample of sorted) {
        const t = Date.parse(sample.received_at);
        const last = window.at(-1);
        const active = sample.connected && ["Igniting", "Preheating", "Manual Cook", "Custom Cook"].includes(sample.mode);
        if (last && (t - Date.parse(last.received_at) > 90 * 60000 || !active)) {
            groups.push(window);
            window = [];
        }
        if (!active) continue;
        // Duplicate receipt timestamps do not increase evidence.
        if (last && t === Date.parse(last.received_at) && window.length) window[window.length - 1] = sample;
        else window.push(sample);
    }
    if (window.length) groups.push(window);
    return groups;
}

/**
 * Fit an effective first-order thermal model to each connected, rising probe.
 * dT/dt = k (T_chamber - T). For each recent interval, invert the exponential
 * solution using mean observed chamber temperature. Median k limits outliers.
 * Future chamber is assumed to remain at the latest setpoint, not controlled.
 *
 * Inputs: samples in one cook, receipt clock, optional user-selected target.
 * Output: per-probe chart paths/ETA and heuristic sensitivity range, or reason.
 * Not a confidence interval, food-safety determination, or doneness guarantee.
 */
export function forecastCook(samples, now = Date.now(), targetOverride = null, activeWindow = true) {
    const last = samples.at(-1);
    if (!last) return [];
    const t0 = Date.parse(last.received_at);
    const chamber = last.setpoint_f;
    const valid = n => Number.isFinite(n);
    const median = a => { const ordered=[...a].sort((x,y)=>x-y), i=Math.floor(a.length/2); return ordered.length%2 ? ordered[i] : (ordered[i-1]+ordered[i])/2; };
    return (last.probes ?? []).map(probe => {
        const base = { channel: probe.channel, measured_f: probe.temperature_f,
            target_f: valid(targetOverride) ? targetOverride : probe.target_f, as_of: t0 };
        const unavailable = reason => ({...base, status: reason, path: []});
        if (!probe.connected || !valid(probe.temperature_f)) return unavailable("Probe unavailable");
        if (!valid(base.target_f)) return unavailable("No target");
        if (probe.temperature_f >= base.target_f) return unavailable("Target reading reached; verify independently");
        if (last.reported_settings?.keep_warm===true) return unavailable("Keep Warm active; cook projection paused");
        if (!activeWindow || now - t0 > 45 * 60000 || t0 > now + 60000) return unavailable("Historical or stale; no live ETA");
        if (!["Manual Cook", "Custom Cook"].includes(last.mode) || !valid(chamber) || chamber <= base.target_f + 2)
            return unavailable("Chamber/setpoint cannot support this projection");
        // Use only contiguous, stable-setpoint active cooking and a valid probe.
        const points = [];
        for (let i = samples.length - 1; i >= 0; i--) {
            const s = samples[i], t = Date.parse(s.received_at);
            const p = (s.probes ?? []).find(p => p.channel === probe.channel && p.connected && valid(p.temperature_f));
            if (!p || !valid(s.grill_f) || !valid(s.setpoint_f) || s.reported_settings?.keep_warm===true ||
                (typeof last.reported_settings?.super_smoke==="boolean" && typeof s.reported_settings?.super_smoke==="boolean" && s.reported_settings.super_smoke!==last.reported_settings.super_smoke) ||
                Math.abs(s.setpoint_f - chamber) > 10 || !["Manual Cook", "Custom Cook"].includes(s.mode) ||
                t0 - t > 90 * 60000 || (points.length && points[0].t - t > 45 * 60000)) break;
            points.unshift({t, meat:p.temperature_f, grill:s.grill_f});
        }
        if (points.length < 3 || t0 - points[0].t < 20 * 60000)
            return unavailable("Need three readings over ≥20 min at a stable setpoint");
        // Reject flat, falling or abrupt/discontinuous probe data; do not
        // discard a recent stall merely to create an optimistic ETA.
        if (points.at(-1).meat - points[0].meat < 3) return unavailable("Flat or falling probe");
        const recent = points.filter(p=>t0-p.t<=30*60000);
        if(recent.length>=2 && t0-recent[0].t>=15*60000 && probe.temperature_f-recent[0].meat<1)
            return unavailable("Recent stall or flat probe");
        const rates = [];
        for (let i = 1; i < points.length; i++) {
            const a = points[i-1], b = points[i], hours = (b.t-a.t)/3600000;
            if (b.meat < a.meat - 1 || b.meat - a.meat > 35) return unavailable("Probe trend may have changed");
            if (hours < 3/60) continue;
            const air = (a.grill+b.grill)/2;
            const initial = air-a.meat, final = air-b.meat;
            if (initial <= 2 || final <= 2 || b.meat <= a.meat) continue;
            const k = Math.log(initial/final)/hours;
            if (valid(k) && k > 0 && k <= 3) rates.push(k);
        }
        if (rates.length < 2) return unavailable("Insufficient positive heating intervals");
        const k = median(rates);
        const end = Math.log((chamber-probe.temperature_f)/(chamber-base.target_f));
        const duration = end/k;
        if (!valid(duration) || duration > 12) return unavailable("Projection exceeds 12-hour horizon");
        // Sensitivity envelope: observed k spread, at least ±25% to avoid
        // implying precision; upper bound can exceed plotting horizon.
        const slow = Math.min(...rates, k*.75), fast = Math.max(...rates,k*1.25);
        const earliest = t0 + end/fast*3600000, latest = t0 + end/slow*3600000;
        const eta = t0 + duration*3600000;
        const path = Array.from({length:25}, (_,i) => {
            const h = duration*i/24;
            return {t:t0+h*3600000, value:chamber-(chamber-probe.temperature_f)*Math.exp(-k*h)};
        });
        return {...base, status:"Projected (conditional)", k_per_hour:k, eta, earliest, latest, path,
            assumed_chamber_f:chamber, samples:points.length};
    });
}

/**
 * Render a safe vector chart and per-probe forecast text. Inputs are a DOM
 * container, one cook window and optional target. Only text/finite numeric
 * SVG attributes are populated: no provider HTML, scripts or remote loads.
 */
export function renderCookAnalytics(root, samples, targetOverride = null, activeWindow = true) {
    root.replaceChildren();
    const node = (tag, text) => {
        const e = document.createElement(tag);
        if (text !== undefined) e.textContent = text;
        return e;
    };
    if (!samples.length) {
        root.append(node("p", "No active-cook samples in this period."));
        return;
    }
    const forecasts = forecastCook(samples, Date.now(), targetOverride, activeWindow);
    const series = [
        {label:"Grill", color:"#d45a27", values:samples.map(s => ({t:Date.parse(s.received_at),value:s.grill_f}))},
        {label:"Setpoint",color:"#777777",dash:"4 4",values:samples.map(s => ({t:Date.parse(s.received_at),value:s.setpoint_f}))}
    ];
    const channels = [...new Set(samples.flatMap(s => (s.probes ?? []).map(p => p.channel)))];
    const colors = ["#1677aa","#32884a","#905db3","#b58a13","#c64f82"];
    channels.forEach((channel,i) => {
        const color = colors[i%colors.length];
        series.push({label:"Probe "+channel,color,values:samples.map(s => {
            const p = (s.probes ?? []).find(p => p.channel === channel && p.connected);
            return {t:Date.parse(s.received_at),value:p?.temperature_f ?? null};
        })});
        const f = forecasts.find(f => f.channel === channel);
        if (f?.path.length) series.push({label:"Probe "+channel+" forecast",color,dash:"7 4",values:f.path});
    });
    const values = series.flatMap(s=>s.values).filter(p=>Number.isFinite(p.value)&&Number.isFinite(p.t));
    if (!values.length) { root.append(node("p","No valid temperature readings.")); return; }
    const tMin = Math.min(...values.map(p=>p.t)), tMax = Math.max(...values.map(p=>p.t),tMin+60000);
    const yMin = Math.min(0,Math.floor(Math.min(...values.map(p=>p.value))/25)*25);
    const yMax = Math.max(50,Math.ceil(Math.max(...values.map(p=>p.value))/25)*25);
    const width=480,height=300,left=46,right=14,top=16,bottom=42;
    const x = t => left+(t-tMin)/(tMax-tMin)*(width-left-right);
    const y = v => height-bottom-(v-yMin)/(yMax-yMin)*(height-top-bottom);
    const svgNode = (tag, attrs, text) => {
        const e = document.createElementNS("http://www.w3.org/2000/svg",tag);
        for (const [key,value] of Object.entries(attrs)) e.setAttribute(key,String(value));
        if(text!==undefined)e.textContent=text;
        return e;
    };
    // Small device layouts may scale; labels and legend also appear as text.
    const svg=svgNode("svg",{viewBox:"0 0 480 300",width:"100%",role:"img","aria-label":"Grill and probe temperatures in Fahrenheit versus receipt time"});
    for(let i=0;i<=5;i++){
        const v=yMin+(yMax-yMin)*i/5;
        svg.append(svgNode("line",{x1:left,x2:width-right,y1:y(v),y2:y(v),stroke:"currentColor","stroke-opacity":.15}),
            svgNode("text",{x:left-5,y:y(v)+4,"text-anchor":"end",fill:"currentColor","font-size":13},Math.round(v)+"°"));
    }
    for(let i=0;i<=3;i++){
        const t=tMin+(tMax-tMin)*i/3;
        svg.append(svgNode("text",{x:x(t),y:height-19,"text-anchor":i===0?"start":i===3?"end":"middle",fill:"currentColor","font-size":13},new Date(t).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})));
    }
    for(const s of series){
        let d="",previous=null;
        for(const p of s.values){
            if(!Number.isFinite(p.t)||!Number.isFinite(p.value)){previous=null;continue;}
            d+=(previous!==null && p.t-previous<=45*60000?" L ":" M ")+x(p.t)+" "+y(p.value);
            if(!s.dash)svg.append(svgNode("circle",{cx:x(p.t),cy:y(p.value),r:2.8,fill:s.color}));
            previous=p.t;
        }
        svg.append(svgNode("path",{d,stroke:s.color,"stroke-width":2.1,fill:"none","stroke-dasharray":s.dash??""}));
    }
    root.append(svg);
    const legend=node("div");
    for(const s of series){const item=node("span",(s.dash?"╌ ":"● ")+s.label+"  ");item.style.color=s.color;legend.append(item);}
    root.append(legend);
    for(const f of forecasts){
        const label="Probe "+f.channel+": ";
        const when=t=>new Date(t).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
        root.append(node("p",f.eta?label+"target "+f.target_f+"°F around "+when(f.eta)+" (sensitivity "+when(f.earliest)+"–"+when(f.latest)+", assumed "+f.assumed_chamber_f+"°F, as of "+when(f.as_of)+").":label+f.status+"."));
    }
    // Preserve model provenance; summarize only weather saved alongside samples.
    const weather=samples.map(s=>s.weather).filter(w=>w && Number.isFinite(w.temperature_f)&&Number.isFinite(w.relative_humidity_pct));
    if(weather.length){
        const range=(key,suffix)=>Math.min(...weather.map(w=>w[key]))+"–"+Math.max(...weather.map(w=>w[key]))+suffix;
        const latest=weather.at(-1);
        root.append(node("p","Outside air: "+range("temperature_f","°F")+" · RH "+range("relative_humidity_pct","%")+"; "+weather.length+"/"+samples.length+" samples. Latest model valid "+new Date(latest.valid_at).toLocaleString()+". Source: Open-Meteo model, not grill sensor."));
    }else root.append(node("p","Outside temperature/humidity not captured for this cook window."));
    root.append(node("small","Solid = sampled points, gaps >45 min are not joined. Dashed = setpoint or conditional forecast. Estimated time to probe target, not safe doneness or serving time; keep native alarms and verify with a thermometer."));
}

/**
 * Browser script used by both views. Serialize only static, reviewed functions;
 * no dynamic data, user input, remote script or eval is included.
 */
/**
 * Comparison table for inferred windows in one owner-scoped history query.
 * Only capture duration/coverage and genuinely recorded weather are shown.
 */
export function summarizeCook(samples) {
    const weather=samples.map(s=>s.weather).filter(w=>w && Number.isFinite(w.temperature_f)&&Number.isFinite(w.relative_humidity_pct));
    const average=key=>weather.length?Math.round(weather.reduce((sum,w)=>sum+w[key],0)/weather.length*10)/10:null;
    return {start_at:samples[0]?.received_at??null,end_at:samples.at(-1)?.received_at??null,
        samples:samples.length,observed_minutes:samples.length?Math.round((Date.parse(samples.at(-1).received_at)-Date.parse(samples[0].received_at))/60000):0,
        weather_samples:weather.length,mean_outside_f:average("temperature_f"),mean_humidity_pct:average("relative_humidity_pct")};
}
/** Render comparison summaries without inventing cook duration or weather. */
export function renderCookComparison(root, groups) {
    root.replaceChildren();
    if(!groups.length)return;
    const table=document.createElement("table"), header=document.createElement("tr");
    for(const title of ["Inferred start","Observed span","Samples","Sample avg outside °F","Sample avg RH %"]){
        const th=document.createElement("th");th.textContent=title;header.append(th);
    }
    table.append(header);
    for(const group of groups){
        const s=summarizeCook(group), row=document.createElement("tr");
        for(const label of [new Date(s.start_at).toLocaleString(),s.observed_minutes+" min",s.samples+" ("+s.weather_samples+" weather)",s.mean_outside_f??"—",s.mean_humidity_pct??"—"]){
            const td=document.createElement("td");td.textContent=String(label);row.append(td);
        }
        table.append(row);
    }
    root.append(table);
}

export const ANALYTICS_SCRIPT = [cookWindows, forecastCook, renderCookAnalytics, summarizeCook, renderCookComparison].map(fn=>fn.toString()).join("\n");
