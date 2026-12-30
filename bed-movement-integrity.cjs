"use strict";

// PR #96: reject destructive changes without rewriting historical clinical data.
// Legacy events are compared byte-for-byte in their original order.
const HISTORY_KEYS = ["bedMoves", "profileHistory", "movements"];
const validBedNumber = n => Number.isInteger(n) && n >= 1 && n <= 10;
// PostgreSQL JSONB does not preserve object key order; compare values structurally.
function same(a,b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((v,i)=>same(v,b[i]));
  const ak=Object.keys(a).sort(),bk=Object.keys(b).sort();
  return ak.length===bk.length && ak.every((k,i)=>k===bk[i] && same(a[k],b[k]));
}
function stampNewEvents(previousPayload,nextPayload,username,now=new Date()){
 const old=previousPayload?.state||{},next=nextPayload?.state||{};
 for(const key of HISTORY_KEYS){
  if(!Array.isArray(next[key]))continue;
  const start=Array.isArray(old[key])?old[key].length:0;
  for(let i=start;i<next[key].length;i++){
   const event=next[key][i];
   if(!event||typeof event!=="object"||Array.isArray(event))return {ok:false,code:"BED_EVENT_INVALID",path:key};
   event.id=require("node:crypto").randomUUID();
   event.recordedBy=username;
   event.recordedAt=now.toISOString();
   event.recordedAtSaoPaulo=now.toLocaleString("sv-SE",{timeZone:"America/Sao_Paulo"});
   event.timeZone="America/Sao_Paulo";
  }
 }
 return {ok:true};
}
// A revision pins the entire occupancy snapshot, not an admission identifier.
// Never rebase an operation onto another revision, even for an identical label.
function validateClinicalBundle(old, next, revision, moves, profiles){
  const failure={ok:false,code:"BED_OPERATION_INCONSISTENT",path:"bedMoves/profileHistory"};
  const moveType="Remanejamento físico de leito", profileType="Alteração de perfil assistencial";
  const clinical=e=>e?.type===moveType||e?.type===profileType;
  const prior=old.events||[], current=next.events||[];
  if(!Array.isArray(prior)||!Array.isArray(current))return failure;
  const delta=current.length-prior.length;
  const added=current.slice(0,Math.max(0,delta)).filter(clinical);
  const audited=(next.shiftEvents||[]).slice(old.shiftEvents?.length||0).filter(clinical);
  const total=moves.length+profiles.length;
  if(!total&&!added.length&&!audited.length){
    // Only a verified shift reset may retire the previous display stream.
    if(!(old.shiftClosed&&old.shiftId!==next.shiftId&&current.length===0)&&!same(current.filter(clinical),prior.filter(clinical)))return failure;
    return {ok:true};
  }
  if(total!==1||added.length!==1||audited.length!==1||delta<1||
     !same(current.slice(delta),prior)||old.shiftClosed||next.shiftClosed||
     (old.shiftId&&old.shiftId!==next.shiftId))return failure;
  const move=moves.length===1, h=move?moves[0]:profiles[0];
  const {when,baseRevision,rn,note}=h;
  if(!Number.isSafeInteger(baseRevision)||baseRevision!==revision||
     typeof when!=="string"||!Number.isFinite(Date.parse(when))||new Date(when).toISOString()!==when||
     typeof note!=="string"||typeof rn!=="string"||!rn.trim())return failure;
  const data=move?{origin:h.origin,target:h.target,profile:h.profile,...(h.episodeId!==undefined?{episodeId:h.episodeId}:{})}:{bed:h.bed,from:h.from,to:h.to,...(h.episodeId!==undefined?{episodeId:h.episodeId}:{})};
  if(!same(h,{when,baseRevision,rn,note,...data}))return failure;
  const origin=move?h.origin:h.bed, target=move?h.target:h.bed;
  const sourceBed=(old.beds||[]).find(row=>row?.n===origin);
  if(h.episodeId!==undefined&&(!/^[0-9a-f-]{36}$/i.test(String(h.episodeId))||sourceBed?.episodeId!==h.episodeId))return failure;
  if(!validBedNumber(origin)||!validBedNumber(target))return failure;
  const event={when,baseRevision,bed:String(target),type:move?moveType:profileType,
    text:move?`RN remanejado fisicamente do leito ${origin} para o leito ${target}, mantendo perfil ${h.profile}.`:
      `Perfil alterado de ${h.from} para ${h.to}, sem mudança física de leito.`};
  if(!same(added[0],event)||!same(audited[0],{...event,shiftId:next.shiftId||"legado"}))return failure;
  // Only fields owned by this operation may change. Unknown episode metadata
  // cannot safely travel between beds without an explicit identity contract.
  const expected=structuredClone(old.beds);
  const a=expected.find(b=>b.n===origin), b=expected.find(b=>b.n===target);
  if(move){
    const known=["n","status","profile","rn","note","isolation","activeIsolation","episodeId"];
    if([a,b].some(row=>Object.keys(row).some(k=>!known.includes(k))))return failure;
    if(a.activeIsolation)b.activeIsolation=true;
    else delete b.activeIsolation;
    delete a.activeIsolation;
    // Only the authoritative origin episode may follow a validated physical transfer.
    if(a.episodeId)b.episodeId=a.episodeId;else delete b.episodeId;
    delete a.episodeId;
    Object.assign(b,{status:"Ocupado",rn,profile:h.profile,note:note||`Remanejado do leito ${origin}`});
    Object.assign(a,{status:"Livre",rn:"",profile:"Intensivo",note:""});
  }else a.profile=h.to;
  return same(expected,next.beds)?{ok:true}:failure;
}
function validateBedMovementMutation(previousPayload, nextPayload, revision) {
  const oldState = previousPayload?.state || {};
  const nextState = nextPayload?.state || {};
  for (const key of HISTORY_KEYS) {
    const before = oldState[key];
    if (before === undefined) continue;
    const after = nextState[key];
    if (!Array.isArray(before) || !Array.isArray(after))
      return {ok:false, code:"BED_HISTORY_IMMUTABLE", path:key};
    if (after.length < before.length || before.some((event,i) => !same(event,after[i])))
      return {ok:false, code:"BED_HISTORY_IMMUTABLE", path:key};
  }
  const beforeBeds = oldState.beds;
  const afterBeds = nextState.beds;
  const strict=revision!==undefined||oldState.shiftEvents!==undefined||nextState.shiftEvents!==undefined;
  for(const key of ["bedMoves","profileHistory","shiftEvents","events"]){
    if([oldState,nextState].some(s=>s[key]!==undefined&&!Array.isArray(s[key])))
      return {ok:false,code:"BED_EVENT_INVALID",path:key};
  }
  const operations=["bedMoves","profileHistory"].some(k=>(nextState[k]?.length||0)>(oldState[k]?.length||0));
  const canonical=Array.isArray(beforeBeds)&&beforeBeds.length===10&&new Set(beforeBeds.map(b=>b?.n)).size===10&&
    beforeBeds.every(b=>validBedNumber(b?.n)&&["Livre","Ocupado","Bloqueado"].includes(b.status)&&["Intensivo","Intermediário"].includes(b.profile));
  if(!canonical&&operations&&strict)return {ok:false,code:"BED_STATE_INVALID",path:"beds"};
  if (canonical && (!same(beforeBeds,afterBeds)||strict||nextState.profileHistory?.length>(oldState.profileHistory?.length||0))) {
    if(!operations&&same(beforeBeds,afterBeds))return validateClinicalBundle(oldState,nextState,revision,[],[]);
    if (!Array.isArray(afterBeds) || afterBeds.length !== 10)
      return {ok:false,code:"BED_STATE_INVALID",path:"beds"};
    const nums = new Set();
    for (const bed of afterBeds) {
      const n = bed?.n;
      if (!validBedNumber(n) || nums.has(n))
        return {ok:false,code:"BED_STATE_INVALID",path:"beds.n"};
      nums.add(n);
      if(bed.activeIsolation!==undefined&&(bed.activeIsolation!==true||bed.status!=="Ocupado"))
        return {ok:false,code:"BED_ACTIVE_ISOLATION_INVALID",path:"beds.activeIsolation"};
      if(bed.isolation!==undefined && bed.isolation!==(n===9||n===10))return {ok:false,code:"BED_ISOLATION_INVALID",path:"beds.isolation"};
      if (!["Livre","Ocupado","Bloqueado"].includes(bed.status) ||
          !["Intensivo","Intermediário"].includes(bed.profile))
        return {ok:false,code:"BED_STATE_INVALID",path:"beds.status/profile"};
      if (bed.status === "Ocupado" && !String(bed.rn||"").trim())
        return {ok:false,code:"BED_STATE_INVALID",path:"beds.rn"};
      if (bed.status !== "Ocupado" && String(bed.rn||"").trim())
        return {ok:false,code:"BED_STATE_INVALID",path:"beds.rn"};
    }
    for (let n=1;n<=10;n++) if (!nums.has(n))
      return {ok:false,code:"BED_STATE_INVALID",path:"beds.n"};
    const oldMap=new Map(beforeBeds.map(b=>[b.n,b])),newMap=new Map(afterBeds.map(b=>[b.n,b]));
    const newMoves=(nextState.bedMoves||[]).slice((oldState.bedMoves||[]).length);
    const newProfiles=(nextState.profileHistory||[]).slice((oldState.profileHistory||[]).length);
    if([...newMoves,...newProfiles].some(e=>!e||typeof e!=="object"))return {ok:false,code:"BED_EVENT_INVALID"};
    for(const e of newMoves){
      const origin=oldMap.get(Number(e?.origin)),dest=oldMap.get(Number(e?.target));
      const nextOrigin=newMap.get(Number(e?.origin)),nextDest=newMap.get(Number(e?.target));
      if(!origin||!dest||!nextOrigin||!nextDest||origin.n===dest.n||
         origin.status!=="Ocupado"||!String(origin.rn||"").trim()||dest.status!=="Livre"||
         nextOrigin.status!=="Livre"||String(nextOrigin.rn||"").trim()||
         nextDest.status!=="Ocupado"||nextDest.rn!==origin.rn||
         nextDest.profile!==origin.profile||e.rn!==origin.rn||e.profile!==origin.profile)
        return {ok:false,code:"BED_MOVE_INVALID",path:"bedMoves"};
    }
    for(const e of newProfiles){
      const old=oldMap.get(Number(e?.bed)),next=newMap.get(Number(e?.bed));
      if(!old||!next||old.status!=="Ocupado"||next.status!=="Ocupado"||
         old.rn!==next.rn||e.rn!==old.rn||old.profile!==e.from||
         next.profile!==e.to||old.profile===next.profile)
        return {ok:false,code:"BED_PROFILE_TRANSITION_INVALID",path:"profileHistory"};
    }
    for(const old of beforeBeds){
      const next=newMap.get(old.n);
      if(old.status==="Ocupado"&&next.status==="Ocupado"&&old.rn!==next.rn)
        return {ok:false,code:"BED_OCCUPANT_REPLACEMENT_BLOCKED",path:"beds"};
      if(old.status==="Ocupado"&&next.status==="Ocupado"&&old.rn===next.rn&&old.profile!==next.profile&&
         !newProfiles.some(e=>Number(e.bed)===old.n&&e.rn===old.rn&&e.from===old.profile&&e.to===next.profile))
        return {ok:false,code:"BED_PROFILE_AUDIT_REQUIRED",path:"profileHistory"};
    }
    if(strict&&!newMoves.length){
      const released=beforeBeds.some(b=>b.status==="Ocupado"&&newMap.get(b.n).status!=="Ocupado");
      const admitted=beforeBeds.some(b=>b.status!=="Ocupado"&&newMap.get(b.n).status==="Ocupado");
      if(released&&admitted)return {ok:false,code:"BED_MOVE_AUDIT_REQUIRED",path:"bedMoves"};
    }
    if(strict)return validateClinicalBundle(oldState,nextState,revision,newMoves,newProfiles);
  }
  if(strict&&!canonical)return validateClinicalBundle(oldState,nextState,revision,[],[]);
  return {ok:true};
}
module.exports = {validateBedMovementMutation,stampNewEvents};
