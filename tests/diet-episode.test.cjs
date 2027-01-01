"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {validateDietMutation} = require("../diet-map-integrity.cjs");

test("a previous admission's diet cannot be issued for a reused RN identifier", () => {
 const beds = [{n:1,status:"Ocupado",rn:"RN-SINTETICO",episodeId:"current"}];
 const rows = Array.from({length:10},(_,i)=>({
  bed:i+1,rn:i?"":"RN-SINTETICO",episodeId:i?null:"previous",
  mode:"unica",milk1:i?"":"LHP",vol1:i?"":"20",milk2:"",vol2:"",interval:"",note:""
 }));
 const map = {date:"2026-11-30",status:"emitido",rows,author:"Fixture",checked:true,
  issuedBy:"fixture",issuedAt:"2026-11-30T12:00:00Z"};
 assert.equal(validateDietMutation({beds},{beds,dietMaps:[map]},"fixture"),"DIET_EPISODE_CHANGED");
 const legacyBeds=beds.map(({episodeId,...bed})=>bed);
 assert.equal(validateDietMutation({beds:legacyBeds},{beds:legacyBeds,dietMaps:[map]},"fixture"),"DIET_EPISODE_UNCONFIRMED");
});

test("the server establishes episodes on committed admissions and ignores browser claims", () => {
 const {stampDietEpisodes} = require("../diet-episode.cjs");
 const free={n:1,status:"Livre",rn:""};
 const occupied={...free,status:"Ocupado",rn:"RN-SINTETICO"};
 const newAdmission={beds:[{...occupied,episodeId:"untrusted"}]};
 stampDietEpisodes({beds:[free]},newAdmission);
 const first=newAdmission.beds[0].episodeId;
 assert.match(first,/^[0-9a-f-]{36}$/);
 const retained={beds:[{...occupied,episodeId:"changed-in-browser"}]};
 stampDietEpisodes(newAdmission,retained);
 assert.equal(retained.beds[0].episodeId,first);
 const discharge={beds:[{...free,episodeId:first}]};
 stampDietEpisodes(retained,discharge);
 assert.equal(discharge.beds[0].episodeId,undefined);
 const readmission={beds:[{...occupied,episodeId:first}]};
 stampDietEpisodes(discharge,readmission);
 assert.notEqual(readmission.beds[0].episodeId,first);
 const legacy={beds:[{...occupied,episodeId:first}]};
 stampDietEpisodes({beds:[occupied]},legacy);
 assert.equal(legacy.beds[0].episodeId,undefined);
});

test("revision-bound transfer carries only the confirmed episode and active isolation",()=>{
 const {validateBedMovementMutation:validate}=require("../bed-movement-integrity.cjs");
 const {stampDietEpisodes}=require("../diet-episode.cjs");
 const beds=Array.from({length:10},(_,i)=>({n:i+1,isolation:i>=8,status:"Livre",profile:"Intensivo",rn:"",note:""}));
 Object.assign(beds[8],{status:"Ocupado",profile:"Intermediário",rn:"SYNTH",episodeId:"trusted-episode",activeIsolation:true});
 const old={beds,shiftId:"s",bedMoves:[],events:[],shiftEvents:[]};
 const next=structuredClone(old),when=new Date().toISOString(),baseRevision=10;
 const event={when,baseRevision,bed:"1",type:"Remanejamento físico de leito",text:"RN remanejado fisicamente do leito 9 para o leito 1, mantendo perfil Intermediário."};
 const from=next.beds[8],to=next.beds[0];
 Object.assign(to,{status:"Ocupado",rn:"SYNTH",profile:"Intermediário",note:"Remanejado do leito 9",episodeId:from.episodeId,activeIsolation:true});
 Object.assign(from,{status:"Livre",rn:"",profile:"Intensivo",note:""});delete from.episodeId;delete from.activeIsolation;
 next.bedMoves.push({when,baseRevision,origin:9,target:1,rn:"SYNTH",profile:"Intermediário",note:""});
 next.events.push(event);next.shiftEvents.push({...event,shiftId:"s"});
 const forged=structuredClone(next);forged.beds[0].episodeId="wrong";
 assert.equal(validate({state:old},{state:forged},10).ok,false);
 assert.equal(validate({state:old},{state:next},11).ok,false);
 assert.equal(validate({state:old},{state:next},10).ok,true);
 stampDietEpisodes(old,next);
 assert.equal(next.beds[0].episodeId,"trusted-episode");
 assert.equal(next.bedMoves[0].episodeId,"trusted-episode");
 assert.equal(next.beds[8].episodeId,undefined);
 assert.equal(next.beds[0].activeIsolation,true);
 assert.equal(next.beds[8].isolation,true);
});

test("diet issue needs an explicit interval, unique episode and open shift",()=>{
 const {validateDietMutation:validate}=require("../diet-map-integrity.cjs");
 const rows=Array.from({length:10},(_,i)=>({bed:i+1,rn:i===0?"SYNTH":"",episodeId:i===0?"episode":null,mode:"unica",milk1:i===0?"LHP":"",vol1:i===0?"20":"",milk2:"",vol2:"",interval:"",note:""}));
 const map={date:"2026-12-20",status:"emitido",rows,checked:true,author:"Synthetic",issuedBy:"synthetic",issuedAt:"2026-12-20T12:00:00Z"};
 const beds=[{n:1,rn:"SYNTH",status:"Ocupado",episodeId:"episode"}];
 assert.equal(validate({beds},{beds,dietMaps:[map]},"synthetic"),"DIET_INVALID_PRESCRIPTION");
 map.rows[0].interval="3/3 h"; // synthetic fixture, not a clinical default
 assert.equal(validate({beds},{beds,dietMaps:[map]},"synthetic"),null);
 assert.equal(validate({beds,shiftClosed:true},{beds,dietMaps:[map]},"synthetic"),"DIET_SHIFT_CLOSED");
 const ambiguous=[...beds,{n:2,rn:"SYNTH2",status:"Ocupado",episodeId:"episode"}];
 assert.equal(validate({beds:ambiguous},{beds:ambiguous,dietMaps:[map]},"synthetic"),"DIET_OCCUPANCY_AMBIGUOUS");
 map.rows[0].milk2="Pregomin";
 assert.equal(validate({beds},{beds,dietMaps:[map]},"synthetic"),"DIET_INVALID_PRESCRIPTION");
});

test("isolated PostgreSQL: admission, diet history, audited transfer and readmission are atomic",{
 skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:90000
},async()=>{
 const database="postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci";
 assert.equal(process.env.DATABASE_URL,database);
 const {Pool}=require("pg"),bcrypt=require("bcryptjs"),{spawn}=require("node:child_process"),{randomUUID}=require("node:crypto");
 const {setTimeout:delay}=require("node:timers/promises");
 const db=new Pool({connectionString:database,ssl:false});
 const port=18809,origin="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"synthetic-diet-postgres-fixture-secret-2026"},stdio:["ignore","pipe","pipe"]});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);
 try{
  for(let i=0;i<150;i++){try{if((await fetch(origin+"/api/health")).ok)break}catch{}if(i===149||child.exitCode!==null)throw Error(logs);await delay(100)}
  const users=["diet_api_"+Date.now(),"diet_peer_"+Date.now()],supervisor="diet_supervisor_"+Date.now(),password="SyntheticDietApi!2026",headers=[];
  for(const username of users){
   await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[username,await bcrypt.hash(password,4)]);
   const r=await fetch(origin+"/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})});
   assert.equal(r.status,200);headers.push({"Content-Type":"application/json",Authorization:"Bearer "+(await r.json()).token});
  }
  await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'clinical_supervisor')",[supervisor,await bcrypt.hash(password,4)]);
  const supervisorLogin=await fetch(origin+"/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:supervisor,password})});
  assert.equal(supervisorLogin.status,200);headers.push({"Content-Type":"application/json",Authorization:"Bearer "+(await supervisorLogin.json()).token});
  const beds=Array.from({length:10},(_,i)=>({n:i+1,isolation:i>=8,status:"Livre",profile:"Intensivo",rn:"",note:""}));
  const state={beds,shiftId:randomUUID(),shiftClosed:false,events:[],shiftEvents:[],bedMoves:[],profileHistory:[],movements:[],daily:[]};
  await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,revision=1",[{state}]);
  const get=async()=>{const r=await fetch(origin+"/api/state",{headers:headers[0]});assert.equal(r.status,200);return r.json()};
  const put=async(remote,user=0)=>{const r=await fetch(origin+"/api/state",{method:"PUT",headers:headers[user],body:JSON.stringify({payload:remote.payload,base_revision:remote.revision})});return {status:r.status,body:await r.json()}};
  const submit=async(edit,status=200,code)=>{const remote=await get();edit(remote.payload.state);const r=await put(remote);assert.equal(r.status,status,JSON.stringify(r.body));if(code)assert.equal(r.body.error,code);return r};
  await submit(s=>Object.assign(s.beds[8],{status:"Ocupado",rn:"SYNTH",profile:"Intermediário",activeIsolation:true,episodeId:"forged"}));
  let central=await get();const episode=central.payload.state.beds[8].episodeId;assert.match(episode,/^[0-9a-f-]{36}$/);
  const rows=Array.from({length:10},(_,i)=>({bed:i+1,rn:i===8?"SYNTH":"",episodeId:i===8?episode:null,mode:"unica",milk1:i===8?"LHP":"",vol1:i===8?"20":"",milk2:"",vol2:"",interval:i===8?"3/3 h":"",note:""}));
  const map={date:"2026-12-20",status:"emitido",rows,checked:true,author:"Synthetic",issuedBy:users[0],issuedAt:"2026-12-20T12:00:00Z"};
  await submit(s=>{s.dietMaps=[{...map,issuedBy:users[1]}]},422,"DIET_CONFIRMATION_REQUIRED");
  assert.equal((await get()).revision,central.revision);
  await submit(s=>{s.dietMaps=[map]});
  const issued=(await get()).payload.state.dietMaps[0];
  assert.deepEqual(issued,map);
  await submit(s=>{s.dietMaps[0].rows[8].note="unarchived change"},422,"DIET_HISTORY_IMMUTABLE");
  central=await get();const first=structuredClone(central),second=structuredClone(central);
  for(const [candidate,actor,note] of [[first,users[0],"first draft"],[second,users[1],"second draft"]]){
   candidate.payload.state.dietMapHistory=[issued];candidate.payload.state.dietMaps[0]={...issued,status:"rascunho",checked:false,author:actor,rows:issued.rows.map(r=>({...r,note:r.bed===9?note:""}))};
  }
  const rival=await Promise.all([put(first,0),put(second,1)]);assert.deepEqual(rival.map(r=>r.status).sort(),[200,409]);
  central=await get();assert.deepEqual(central.payload.state.dietMapHistory,[issued]);
  const move=structuredClone(central),s=move.payload.state,when=new Date().toISOString(),baseRevision=move.revision;
  const event={when,baseRevision,bed:"1",type:"Remanejamento físico de leito",text:"RN remanejado fisicamente do leito 9 para o leito 1, mantendo perfil Intermediário."};
  Object.assign(s.beds[0],{status:"Ocupado",rn:"SYNTH",profile:"Intermediário",note:"Remanejado do leito 9",episodeId:episode,activeIsolation:true});
  Object.assign(s.beds[8],{status:"Livre",rn:"",profile:"Intensivo",note:""});delete s.beds[8].activeIsolation;delete s.beds[8].episodeId;
  s.bedMoves.push({when,baseRevision,origin:9,target:1,rn:"SYNTH",profile:"Intermediário",note:""});s.events.unshift(event);s.shiftEvents.push({...event,shiftId:s.shiftId});
  const forged=structuredClone(move);forged.payload.state.beds[0].episodeId="not-the-episode";
  const denied=await put(forged);assert.equal(denied.status,422);assert.equal((await get()).revision,central.revision);
  const receipt=await put(move);assert.equal(receipt.status,200,JSON.stringify(receipt.body));
  central=await get();assert.equal(central.payload.state.beds[0].episodeId,episode);assert.equal(central.payload.state.beds[0].activeIsolation,true);assert.equal(central.payload.state.bedMoves.at(-1).episodeId,episode);
  assert.equal(central.payload.state.bedMoves.at(-1).recordedBy,users[0]);assert.equal(central.payload.state.shiftEvents.at(-1).recordedBy,users[0]);
  await submit(s=>{Object.assign(s.beds[0],{status:"Livre",rn:"",note:"",profile:"Intensivo"});delete s.beds[0].activeIsolation;delete s.beds[0].episodeId;});
  await submit(s=>Object.assign(s.beds[0],{status:"Ocupado",rn:"SYNTH",episodeId:episode}));
  central=await get();assert.notEqual(central.payload.state.beds[0].episodeId,episode);
  const movedOld=structuredClone(map);movedOld.date="2026-12-21";movedOld.rows[0]={...movedOld.rows[8],bed:1};movedOld.rows[8]={...movedOld.rows[1],bed:9};
  await submit(s=>s.dietMaps.push(movedOld),422,"DIET_EPISODE_CHANGED");
  const after=await get();assert.equal(after.revision,central.revision);assert.deepEqual(after.payload.state.dietMapHistory,[issued]);
  // Audited manual confirmation of two synthetic legacy admissions, by both permitted roles.
  await db.query("UPDATE siash_state SET payload=jsonb_set(jsonb_set(payload,'{state,beds,6}',jsonb_build_object('n',7,'status','Ocupado','rn','LEGACY-SYNTH-7','profile','Intermediário')), '{state,beds,9}', jsonb_build_object('n',10,'status','Ocupado','rn','LEGACY-SYNTH-10','profile','Intensivo')), revision=revision+1 WHERE id=1");
  central=await get();
  const confirmLegacy=async(bed_number,rn_identifier,reason,userIndex)=>{
   const response=await fetch(origin+"/api/diet/episodes/confirm",{method:"POST",headers:headers[userIndex],body:JSON.stringify({bed_number,rn_identifier,reason,base_revision:central.revision})});
   return {status:response.status,body:await response.json()};
  };
  const operationalConfirmation=await confirmLegacy(7,"LEGACY-SYNTH-7","Conferido no censo e registro assistencial vigente.",0);
  assert.equal(operationalConfirmation.status,200,JSON.stringify(operationalConfirmation.body));
  assert.equal(operationalConfirmation.body.confirmed_by,users[0]);
  central=await get();
  const supervisorConfirmation=await confirmLegacy(10,"LEGACY-SYNTH-10","Conferido no censo e registro assistencial vigente.",2);
  assert.equal(supervisorConfirmation.status,200,JSON.stringify(supervisorConfirmation.body));
  assert.equal(supervisorConfirmation.body.confirmed_by,supervisor);
  central=await get();
  assert.match(central.payload.state.beds[6].episodeId,/^[0-9a-f-]{36}$/);
  assert.match(central.payload.state.beds[9].episodeId,/^[0-9a-f-]{36}$/);
  const auditRows=await db.query("SELECT username,bed_number,rn_identifier,reason,state_revision FROM siash_diet_episode_confirmations ORDER BY bed_number");
  assert.equal(auditRows.rowCount,2);
  assert.deepEqual(auditRows.rows.map(row=>row.bed_number),[7,10]);
  assert.deepEqual(auditRows.rows.map(row=>row.username),[users[0],supervisor]);
  await assert.rejects(db.query("UPDATE siash_diet_episode_confirmations SET reason='alterado'"),/append-only/i);
  await assert.rejects(db.query("DELETE FROM siash_diet_episode_confirmations"),/append-only/i);
  await assert.rejects(db.query("TRUNCATE siash_diet_episode_confirmations"),/append-only/i);

 }finally{if(child.exitCode===null){const ended=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await ended;}await db.end();}
});


test("client diet validation rejects formula or volume on an unoccupied bed",()=>{
 const fs=require("node:fs"),vm=require("node:vm");
 const source=fs.readFileSync(require("node:path").join(__dirname,"../diet-map.js"),"utf8");
 const start=source.indexOf("function validate(){"),end=source.indexOf("function hasDiet(",start);
 assert.ok(start>=0&&end>start);
 const validate=vm.runInNewContext(source.slice(start,end)+";validate",{
  draft:{rows:[{bed:1,rn:"",episodeId:null,milk1:"Neocate",vol1:"20",milk2:"",vol2:"",interval:"",note:""}],author:"Synthetic",checked:true},
  S:{beds:[]},occupied:()=>false
 });
 assert.match(validate(),/Leito 1: não informe fórmula ou volume sem identificação de RN/);
});
