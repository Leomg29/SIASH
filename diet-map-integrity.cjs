"use strict";

const {isDeepStrictEqual:equal}=require("node:util");
const list=value=>value===undefined?[]:value;
const validDate=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number.isFinite(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;
const hasValue=value=>typeof value==="string"&&value.trim().length>0;
const hasVolume=value=>hasValue(value)&&Number.isFinite(Number(value))&&Number(value)>0;

function validateDietMutation(previous={},next={},actor){
 const before=list(previous.dietMaps),after=list(next.dietMaps);
 const history=list(previous.dietMapHistory),nextHistory=list(next.dietMapHistory);
 if(equal(before,after)&&equal(history,nextHistory))return null;
 if(previous.shiftClosed||next.shiftClosed)return "DIET_SHIFT_CLOSED";
 if(![before,after,history,nextHistory].every(Array.isArray))return "DIET_INVALID_COLLECTION";
 if(after.some(map=>!map||!validDate(map.date))||new Set(after.map(map=>map.date)).size!==after.length)return "DIET_INVALID_MAP_DATE";

 const archived=[];
 for(const map of before){
  const nextMap=after.find(item=>item.date===map?.date);
  if(!nextMap)return "DIET_MAP_REMOVAL_FORBIDDEN";
  if(map.status==="emitido"&&!equal(map,nextMap))archived.push(map);
 }
 const appended=nextHistory.slice(history.length);
 if(!equal(history,nextHistory.slice(0,history.length))||appended.length!==archived.length||
  archived.some(map=>!appended.some(item=>equal(item,map))))return "DIET_HISTORY_IMMUTABLE";

 for(const map of after){
  if(equal(map,before.find(item=>item?.date===map.date)))continue;
  if(!["rascunho","emitido"].includes(map.status)||!Array.isArray(map.rows)||
   map.rows.length!==10||new Set(map.rows.map(row=>row?.bed)).size!==10)return "DIET_INVALID_MAP";
  if(map.rows.some(row=>!row||!Number.isInteger(row.bed)||row.bed<1||row.bed>10||
   !["unica","alternativa","transicao"].includes(row.mode)||
   ["rn","milk1","vol1","milk2","vol2","interval","note"].some(key=>typeof row[key]!=="string")))return "DIET_INVALID_ROWS";
  if(map.status!=="emitido")continue;
  if(map.checked!==true||!hasValue(map.author)||map.issuedBy!==actor||
   !hasValue(map.issuedAt)||!Number.isFinite(Date.parse(map.issuedAt)))return "DIET_CONFIRMATION_REQUIRED";
  const occupied=(Array.isArray(next.beds)?next.beds:[]).filter(bed=>bed?.status==="Ocupado");
  if(occupied.some(bed=>!hasValue(bed.rn))||new Set(occupied.map(bed=>bed.rn.trim())).size!==occupied.length)return "DIET_OCCUPANCY_AMBIGUOUS";
  const ids=occupied.map(bed=>bed.episodeId).filter(hasValue);
  if(new Set(ids).size!==ids.length)return "DIET_OCCUPANCY_AMBIGUOUS";
  for(const row of map.rows){
   const bed=occupied.find(bed=>bed.n===row.bed);
   const expected=bed?.rn.trim()||"";
   if(row.rn.trim()!==expected)return "DIET_OCCUPANCY_CHANGED";
   if(bed&&!hasValue(bed.episodeId))return "DIET_EPISODE_UNCONFIRMED";
   if((row.episodeId??null)!==(bed?.episodeId??null))return "DIET_EPISODE_CHANGED";
   const prescription=[row.milk1,row.milk2,row.vol1,row.vol2].some(hasValue);
   if(!prescription)continue;
   if(!expected||!hasValue(row.milk1)||!hasVolume(row.vol1)||!hasValue(row.interval))return "DIET_INVALID_PRESCRIPTION";
   if(row.mode==="unica"&&(hasValue(row.milk2)||hasValue(row.vol2)))return "DIET_INVALID_PRESCRIPTION";
   if(row.mode==="alternativa"&&hasValue(row.vol2))return "DIET_INVALID_PRESCRIPTION";
   if(row.mode!=="unica"&&(!hasValue(row.milk2)||row.milk1.trim().toLowerCase()===row.milk2.trim().toLowerCase()))return "DIET_INVALID_PRESCRIPTION";
   if(row.mode==="transicao"&&!hasVolume(row.vol2))return "DIET_INVALID_PRESCRIPTION";
  }
 }
 return null;
}

module.exports={validateDietMutation};
