"use strict";
const {randomUUID,createHmac,createHash,timingSafeEqual}=require("node:crypto");
const {isDeepStrictEqual:same}=require("node:util");
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const plain=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const fields=(x,keys)=>plain(x)&&Object.keys(x).every(k=>keys.includes(k));
const valid=(x,min=1)=>typeof x==="string"&&x.trim().length>=min&&x.length<=1500;
const canonical=x=>JSON.stringify(x,(_,v)=>plain(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const hash=x=>createHash("sha256").update(canonical(x)).digest("hex");
function check(ok,code,http=422){if(!ok)throw Object.assign(Error(code),{http});}
const canReview=role=>["owner","clinical_supervisor"].includes(role);
const select=`SELECT r.protocol,r.record_id,r.shift_id,r.closure_id,r.requester,r.original,r.digest,
 r.occurred_at,r.received_at,r.justification,r.evidence,d.reviewer,d.reviewer_role,d.reason,
 d.decided_at,d.supplement_id,coalesce(d.status,'pending') AS status
 FROM siash_shift_requests r LEFT JOIN siash_shift_decisions d USING(protocol)`;
function validateRecord(r,user){
 check(plain(r)&&r.author===user,"AUTHOR_MISMATCH",403);
 check(uuid(r.recordId)&&uuid(r.shiftId),"IDENTITY_REQUIRED");
 check(typeof r.occurredAt==="string"&&Number.isFinite(Date.parse(r.occurredAt))&&new Date(r.occurredAt).toISOString()===r.occurredAt,"INVALID_OCCURRENCE");
 const common=["author","recordId","shiftId","occurredAt","kind"];
 if(r.kind==="event"){
  check(fields(r,[...common,"text","bed","type","when","episodeId"])&&valid(r.text)&&valid(r.type)&&(!r.when||valid(r.when)),"INVALID_RECORD");
 }else if(r.kind==="checklist"){
  check(fields(r,[...common,"index","text","previousStatus","newStatus"])&&Number.isSafeInteger(r.index)&&r.index>=0&&valid(r.text)&&valid(r.previousStatus)&&valid(r.newStatus),"INVALID_RECORD");
 }else{
  const care=x=>fields(x,["sae","evol","multi","updated","episodeRn"])&&x.episodeRn===r.episodeRn&&Object.values(x).every(v=>typeof v==="string");
  check(r.kind==="care"&&fields(r,[...common,"bed","episodeRn","previous","next","episodeId"])&&valid(r.episodeRn)&&care(r.next)&&(r.previous===null||care(r.previous))&&r.bed,"INVALID_RECORD");
 }
 check(!r.bed||typeof r.bed==="string"&&/^(?:[1-9]|10)$/.test(r.bed),"INVALID_BED");
 check(r.bed||!r.episodeId,"EPISODE_MISMATCH");
}
module.exports=function recovery(secret){
 const mac=(domain,value)=>createHmac("sha256",secret).update(domain+"|"+canonical(value)).digest("hex");
 const credential=hash=>mac("credential",hash);
 // Bind a previously authenticated read to its active shift. This never signs offline content.
 function issue(user,state,revision){
  if(!uuid(state?.shiftId)||state.shiftClosed)return null;
  const episodes={};
  for(const bed of Array.isArray(state.beds)?state.beds:[]){
   if(!Number.isInteger(bed?.n)||bed.n<1||bed.n>10)continue;
   if(bed?.status!=="Ocupado"||!bed.rn)continue;
   const movements=Array.isArray(state.movements)?state.movements:[];
   const admission=movements.filter(m=>m?.rn===bed.rn||String(m?.bed)===String(bed.n)).at(-1);
   if(admission?.type==="Admissão"&&admission.rn===bed.rn&&String(admission.bed)===String(bed.n)&&uuid(admission.id)&&admission.recordedAt&&admission.recordedBy)
    episodes[bed.n]={id:admission.id,rn:bed.rn};
  }
  const origin={user,shiftId:state.shiftId,revision:Number(revision),startedAt:state.shiftStarted||null,episodes};
  return {origin,signature:mac("origin",origin)};
 }
 async function verify(db,r,proof){
  const {origin,signature}=proof||{};
  check(plain(origin)&&origin.user===r.author&&origin.shiftId===r.shiftId&&typeof signature==="string"&&/^[a-f0-9]{64}$/.test(signature)&&timingSafeEqual(Buffer.from(signature),Buffer.from(mac("origin",origin))),"ORIGIN_UNVERIFIED");
  const {rows:[row]}=await db.query("SELECT payload,revision FROM siash_state WHERE id=1 FOR SHARE");
  const state=row?.payload?.state;
  const matches=(state?.shiftHistory||[]).filter(h=>h?.shiftId?.toLowerCase?.()===r.shiftId);
  const h=matches[0];
  check(matches.length===1&&uuid(h.id)&&h.recordedBy&&h.closedAt===h.recordedAt&&Date.parse(h.closedAt)&&origin.revision<Number(row.revision)&&
   (state.shiftId!==r.shiftId||state.shiftClosed===true),"CLOSED_SHIFT_REQUIRED");
  check(!origin.startedAt||!Number.isFinite(Date.parse(origin.startedAt))||Date.parse(r.occurredAt)>=Date.parse(origin.startedAt),"OUTSIDE_SHIFT");
  check(Date.parse(r.occurredAt)<=Date.parse(h.closedAt)&&(!Number.isFinite(Date.parse(h.startedAt))||Date.parse(r.occurredAt)>=Date.parse(h.startedAt)),"OUTSIDE_SHIFT");
  if(r.kind==="checklist")check(h.checklist?.[r.index]?.text===r.text,"CHECKLIST_MISMATCH");
  if(r.bed){
   const e=origin.episodes[r.bed];
   // Confirm the signed admission against the last active snapshot before closure.
   const {rows:[snapshot]}=await db.query(`SELECT payload->'state' AS state FROM siash_state_history
    WHERE payload->'state'->>'shiftId'=$1 AND coalesce(payload->'state'->>'shiftClosed','false')='false'
    ORDER BY id DESC LIMIT 1`,[r.shiftId]);
   const atClose=issue(r.author,snapshot?.state,origin.revision)?.origin.episodes[r.bed];
   check(e&&same(e,atClose),"EPISODE_MISMATCH");
   check(e&&e.id===r.episodeId&&(!r.episodeRn||e.rn===r.episodeRn)&&
    state.movements?.some(m=>m?.id===e.id&&m.rn===e.rn&&m.type==="Admissão"&&Date.parse(m.recordedAt)<=Date.parse(r.occurredAt)),"EPISODE_MISMATCH");
  }
  for(const key of ["shiftEvents","checklistHistory","careHistory"])
   check(!state[key]?.some(x=>x?.recordId===r.recordId),"ALREADY_RECORDED",409);
  return h.id;
 }
 // Caller holds the central row FOR UPDATE. Submission takes FOR SHARE on that
 // same row, so an ordinary save and a supplement cannot claim one record ID.
 async function acceptsNewLogs(db,previous,next,user){
  const keys=["shiftEvents","checklistHistory","careHistory"];
  const ids=new Set();
  for(const key of keys){
   for(const entry of (next[key]||[]).slice(previous?.[key]?.length||0)){
    if(!entry||!Object.hasOwn(entry,"recordId"))continue;
    if(!uuid(entry.recordId)||entry.author!==user||ids.has(entry.recordId))return false;
    ids.add(entry.recordId);
   }
  }
  if(!ids.size)return true;
  if(keys.some(k=>previous?.[k]?.some(e=>ids.has(e?.recordId))))return false;
  const q=await db.query("SELECT 1 FROM siash_shift_requests WHERE record_id=ANY($1::uuid[]) LIMIT 1",[[...ids]]);
  return !q.rowCount;
 }
 function mount(app,pool,auth){
  const path="/api/shift-recoveries";
  const tx=work=>async(req,res)=>{
   let db;
   res.set("Cache-Control","no-store");
   try{
    db=await pool.connect();
    await db.query("BEGIN");
    const u=req.user.u;
    const {rows:[account]}=await db.query("SELECT role,password_hash,session_version FROM siash_users WHERE username=$1 AND enabled FOR SHARE",[u]);
    check(account&&(req.user.sv??0)===account.session_version&&req.user.cv===credential(account.password_hash)&&req.user.exp*1000>Date.now(),"SESSION_REVOKED",401);
    check(uuid(req.user.jti),"SESSION_REVOKED",401);
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["shift-session-"+req.user.jti]);
    const revoked=await db.query("SELECT 1 FROM siash_shift_revocations WHERE session_id=$1",[req.user.jti]);
    check(!revoked.rowCount,"SESSION_REVOKED",401);
    const result=await work(db,u,account.role,req);
    check(req.user.exp*1000>Date.now(),"SESSION_REVOKED",401);
    await db.query("COMMIT");
    res.status(result.http||200).json(result.data);
   }catch(e){
    if(db)await db.query("ROLLBACK").catch(()=>{});
    res.status(e.http||503).json({error:e.http?e.message:"RECOVERY_UNCONFIRMED"});
   }finally{db?.release()}
  };
  const read=async(db,id)=>(await db.query(select+" WHERE r.protocol=$1",[id])).rows[0];
  app.post(path+"/logout",auth,tx(async(db,u,role,req)=>{
   await db.query("INSERT INTO siash_shift_revocations(session_id,expires_at) VALUES($1,to_timestamp($2)) ON CONFLICT DO NOTHING",[req.user.jti,req.user.exp]);
   return {data:{ok:true}};
  }));
  app.get(path,auth,tx(async(db,u,role)=>({
   data:{canReview:canReview(role),items:(await db.query(select+" WHERE r.requester=$1 OR $2::boolean ORDER BY r.received_at DESC",[u,canReview(role)])).rows}
  })));
  app.post(path,auth,tx(async(db,u,role,req)=>{
   const b=req.body;
   check(fields(b,["original","digest","proof","justification"])&&valid(b.justification,10),"JUSTIFICATION_REQUIRED");
   const r=b.original;
   validateRecord(r,u);
   check(canonical(r).length<=24000&&hash(r)===b.digest,"CONTENT_MISMATCH");
   const closure=await verify(db,r,b.proof);
   const inserted=await db.query(`INSERT INTO siash_shift_requests(protocol,record_id,shift_id,closure_id,requester,original,digest,evidence,occurred_at,justification)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING protocol`,
    [randomUUID(),r.recordId,r.shiftId,closure,u,r,b.digest,{author:"declared",authenticated:u,originRevision:b.proof.origin.revision,originSignature:b.proof.signature},r.occurredAt,b.justification.trim()]);
   const {rows:[saved]}=await db.query(select+" WHERE r.record_id=$1",[r.recordId]);
   check(saved&&saved.requester===u&&saved.digest===b.digest&&same(saved.original,r)&&saved.justification===b.justification.trim(),"RECORD_CONFLICT",409);
   return {http:inserted.rowCount?201:200,data:saved};
  }));
  app.post(path+"/:id/decision",auth,tx(async(db,u,role,req)=>{
   const {id}=req.params,b=req.body;
   check(canReview(role),"REVIEW_FORBIDDEN",403);
   check(uuid(id)&&fields(b,["status","reason","digest"])&&["approved","rejected"].includes(b.status)&&valid(b.reason,10),"INVALID_DECISION");
   await db.query("SELECT protocol FROM siash_shift_requests WHERE protocol=$1 FOR UPDATE",[id]);
   const row=await read(db,id);
   check(row,"NOT_FOUND",404);
   check(row.requester!==u,"SELF_REVIEW_FORBIDDEN",403);
   check(row.digest===b.digest&&hash(row.original)===b.digest,"CONTENT_MISMATCH");
   if(row.status!=="pending"){
    check(row.reviewer===u&&row.status===b.status&&row.reason===b.reason.trim(),"ALREADY_DECIDED",409);
    return {data:row};
   }
   const {rows:[central]}=await db.query("SELECT payload->'state' AS state FROM siash_state WHERE id=1 FOR SHARE");
   const closures=central?.state?.shiftHistory?.filter(h=>h?.shiftId===row.shift_id)||[];
   check(closures.length===1&&closures[0].id===row.closure_id&&
    (central.state.shiftId!==row.shift_id||central.state.shiftClosed===true),"CLOSED_SHIFT_REQUIRED",409);
   await db.query(`INSERT INTO siash_shift_decisions(protocol,requester,reviewer,reviewer_role,status,reason,supplement_id)
     VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,row.requester,u,role,b.status,b.reason.trim(),b.status==="approved"?randomUUID():null]);
   return {data:await read(db,id)};
  }));
 }
 return {credential,issue,mount,acceptsNewLogs};
};
