/**
 * Optional, owner-authorized coarse-location outdoor weather enrichment.
 * Inputs: explicitly configured coordinate pair rounded to 0.1 degrees,
 * sample timestamp, injected fetch implementation. Output: recorded model
 * conditions or null. Never sends grill ID, auth, probe readings or owner ID.
 */
export function coarseLocation(latitude, longitude) {
    if (typeof latitude !== "number" || typeof longitude !== "number" ||
        !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude)>90 || Math.abs(longitude)>180) return null;
    return {latitude:Math.round(latitude*10)/10,longitude:Math.round(longitude*10)/10};
}

/**
 * Read the fixed Open-Meteo current conditions endpoint. Time is model valid
 * time (not device time); reject bad unit, stale/future or incomplete records.
 * Personal, noncommercial endpoint; configure a suitable licensed service
 * before commercial use. No weather failure may prevent storing a grill sample.
 */
export async function weatherForSample(location, receivedAt, fetcher=fetch) {
    try {
        const coarse=coarseLocation(location?.latitude,location?.longitude);
        if(!coarse||!Number.isFinite(Date.parse(receivedAt)))return null;
        const url=new URL("https://api.open-meteo.com/v1/forecast");
        for(const [k,v] of Object.entries({...coarse,current:"temperature_2m,relative_humidity_2m",temperature_unit:"fahrenheit",timeformat:"unixtime",timezone:"GMT"}))url.searchParams.set(k,String(v));
        const response=await fetcher(url.toString(),{redirect:"error",signal:AbortSignal.timeout(3500)});
        if(!response.ok)return null;
        const data=await response.json(), c=data.current, units=data.current_units;
        if(!c || units?.temperature_2m!=="°F" || units?.relative_humidity_2m!=="%" ||
            !Number.isFinite(c.time)|| !Number.isFinite(c.temperature_2m)||c.temperature_2m < -100||c.temperature_2m>150 ||
            !Number.isFinite(c.relative_humidity_2m)||c.relative_humidity_2m<0||c.relative_humidity_2m>100 ||
            Math.abs(c.time*1000-Date.parse(receivedAt))>45*60000)return null;
        return {source:"Open-Meteo current model",valid_at:new Date(c.time*1000).toISOString(),
            temperature_f:c.temperature_2m,relative_humidity_pct:c.relative_humidity_2m};
    }catch{return null;}
}
