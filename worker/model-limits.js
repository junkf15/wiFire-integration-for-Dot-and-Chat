/**
 * Independently documented model-specific chamber ranges. Do not guess limits
 * from a friendly grill name or silently replace contradictory positive data.
 * Initial catalog intentionally supports the exact reviewed Ironwood XL model.
 */
const IRONWOOD_XL = Object.freeze({
    model:"Ironwood XL", min_f:165, max_f:500,
    source_url:"https://www.traeger.com/pellet-grills/ironwood-xl",
});
/**
 * Accept only exact reviewed model names after removing manufacturer and
 * literal product suffix. Never infer from arbitrary nicknames.
 */
export function knownGrillModel(name) {
    if(typeof name!=="string")return null;
    const exact=name.trim().toLowerCase().replace(/^traeger\s+/,"").replace(/\s+pellet grill$/,"").replace(/\s+/g," ");
    return exact==="ironwood xl" ? IRONWOOD_XL : null;
}
/**
 * Inputs: raw native min/max, Fahrenheit flag, account inventory model,
 * optional exact owner-confirmed model for this single plan only. Output:
 * unchanged raw numeric fields plus separately labeled effective bounds.
 * Zero/null are absent sentinels; positive limits always constrain, never
 * expand. Malformed, negative, mismatching model or contradictory fields fail.
 */
export function resolveModelLimits(min, max, fahrenheit, modelName, confirmedModel) {
    const parse=v=>{
        if(v===null||v===undefined||v==="")return {value:null,invalid:false};
        if((typeof v!=="number"&&typeof v!=="string")||(typeof v==="string"&&!v.trim())||
            !Number.isFinite(Number(v))||Number(v)<0||Number(v)>750)return {value:null,invalid:true};
        return {value:Number(v),invalid:false};
    };
    const low=parse(min), high=parse(max);
    const inventory=knownGrillModel(modelName), confirmed=knownGrillModel(confirmedModel);
    const blank={reported_min_f:fahrenheit?low.value:null,reported_max_f:fahrenheit?high.value:null,
        min_f:null,max_f:null,limit_source:null,model:inventory?.model??(typeof modelName==="string"?modelName:null),manufacturer_url:null};
    if(!fahrenheit||low.invalid||high.invalid)return blank;
    // An explicitly identified but different/unknown inventory model cannot
    // be replaced by a caller's profile. A missing name is different.
    if(confirmedModel && (!confirmed || (typeof modelName==="string"&&modelName.trim()&&inventory?.model!==confirmed.model)))return blank;
    const profile=inventory??(!modelName?confirmed:null);
    const nativeMin=low.value>0?low.value:null, nativeMax=high.value>0?high.value:null;
    if(nativeMin!==null&&nativeMax!==null&&nativeMin>=nativeMax)return blank;
    if((nativeMin===null||nativeMax===null)&&!profile)return blank;
    const effectiveMin=Math.max(nativeMin??profile.min_f,profile?.min_f??0);
    const effectiveMax=Math.min(nativeMax??profile.max_f,profile?.max_f??750);
    if(effectiveMin>=effectiveMax)return blank;
    return {...blank,min_f:effectiveMin,max_f:effectiveMax,model:profile?.model??blank.model,
        manufacturer_url:profile?.source_url??null,
        limit_source:nativeMin!==null&&nativeMax!==null?(profile?"device_and_manufacturer":"device"):
            inventory?"manufacturer_inventory_model":"manufacturer_owner_confirmed_model"};
}
