"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {spawn}=require("node:child_process"),{setTimeout:delay}=require("node:timers/promises");
test("PR96 isolated PostgreSQL: append-only histories, atomic rollback and stale revision",{skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:120000},async()=>{
 assert.match(process.env.DATABASE_URL||"",/siash_ci/);
 const {Pool}=require("pg"),bcrypt=require("bcryptjs");
 const db=new Pool({connectionString:process.env.DATABASE_URL,ssl:false});
 const port=18897,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"pr96-postgres-isolated-secret-2026"},stdio:["ignore","pipe","pipe"]});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);
 const beds=()=>Array.from({length:10},(_,i)=>({n:i+1,isolation:i>=8,status:"Livre",profile:"Intensivo",rn:"",note:""}));
 const clone=x=>JSON.parse(JSON.stringify(x));
 try{
  for(let i=0;i<150;i++){try{if((await fetch(url+"/api/health")).ok)break}catch{}if(child.exitCode!==null)throw Error(logs);if(i===149)throw Error(logs);await delay(100)}
  const username="pr96_"+Date.now(),password="PR96Isolated!2026";
  await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[username,await bcrypt.hash(password,4)]);
  const login=await fetch(url+"/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username,password})});
  assert.equal(login.status,200);const token=(await login.json()).token;
  const headers={"content-type":"application/json",authorization:"Bearer "+token};
  const state={beds:beds(),bedMoves:[{when:"legacy",origin:1,target:2,rn:"OLD"}],profileHistory:[{when:"legacy",bed:1}],movements:[{when:"legacy",type:"Alta"}],daily:[]};
  const payload={state,security:{},schema:"pr96-ci"};
  await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO NOTHING",[payload]);
  const fixtureUpdate=await db.query("UPDATE siash_state SET payload=$1,revision=1 WHERE id=1",[payload]);
  assert.equal(fixtureUpdate.rowCount,1);
  async function put(p,base){const r=await fetch(url+"/api/state",{method:"PUT",headers,body:JSON.stringify({payload:p,base_revision:base})});return {status:r.status,body:await r.json()}}
  const before=await db.query("SELECT revision,payload FROM siash_state WHERE id=1");
  const historyBefore=await db.query("SELECT COUNT(*)::int n FROM siash_state_history");
  for(const key of ["bedMoves","profileHistory","movements"]){
   const bad=clone(payload);bad.state[key]=[];
   const r=await put(bad,1);assert.equal(r.status,422,key);assert.equal(r.body.error,"BED_HISTORY_IMMUTABLE");
  }
  const invalid=clone(payload);invalid.state.beds[0].status="Ocupado";
  assert.equal((await put(invalid,1)).status,422);
  const afterRejected=await db.query("SELECT revision,payload FROM siash_state WHERE id=1");
  assert.deepEqual(afterRejected.rows,before.rows);
  assert.equal((await db.query("SELECT COUNT(*)::int n FROM siash_state_history")).rows[0].n,historyBefore.rows[0].n);
  const valid=clone(payload);valid.state.beds[0].status="Ocupado";valid.state.beds[0].rn="RN-CI-96";
  valid.state.movements.push({when:"new",type:"Admissão",note:"Evento novo de CI"});
  const accepted=await put(valid,1);assert.equal(accepted.status,200,JSON.stringify(accepted.body));
  assert.equal((await put(payload,1)).status,409);
  const final=await db.query("SELECT revision,payload FROM siash_state WHERE id=1");
  assert.equal(Number(final.rows[0].revision),2);
  assert.equal(final.rows[0].payload.state.bedMoves.length,1);
  assert.equal(final.rows[0].payload.state.movements.length,2);
  assert.equal(final.rows[0].payload.state.movements[1].recordedBy,username);
  assert.match(final.rows[0].payload.state.movements[1].id,/^[0-9a-f-]{36}$/);
  assert.equal(final.rows[0].payload.state.movements[1].timeZone,"America/Sao_Paulo");
  assert.deepEqual(final.rows[0].payload.state.bedMoves[0],state.bedMoves[0]);
  // PostgreSQL jsonb rejects U+0000 on UPDATE, after the history INSERT.
  const next=clone(final.rows[0].payload),s=next.state;
  const when="2026-12-12T17:47:00.000Z",baseRevision=2;
  s.beds[0].profile="Intermediário";
  s.profileHistory.push({when,baseRevision,bed:1,rn:"RN-CI-96",from:"Intensivo",to:"Intermediário",note:""});
  s.events=[{when,baseRevision,bed:"1",type:"Alteração de perfil assistencial",text:"Perfil alterado de Intensivo para Intermediário, sem mudança física de leito."}];
  s.shiftId=require("node:crypto").randomUUID();
  s.shiftEvents=[{...s.events[0],shiftId:s.shiftId}];
  const broken=clone(next);
  broken.state.profileHistory.at(-1).note="\u0000";
  const count=async()=>Number((await db.query("SELECT count(*) AS n FROM siash_state_history")).rows[0].n);
  const n=await count();
  assert.equal((await put(broken,2)).status,503);
  assert.equal(await count(),n);
  assert.deepEqual((await db.query("SELECT revision,payload FROM siash_state WHERE id=1")).rows,final.rows);
  const rival=clone(next);
  rival.state.shiftId=require("node:crypto").randomUUID();
  rival.state.shiftEvents[0].shiftId=rival.state.shiftId;
  const attempts=await Promise.all([put(next,2),put(rival,2)]);
  assert.deepEqual(attempts.map(x=>x.status).sort(),[200,409]);
  assert.equal(await count(),n+1);
  const remote=(await db.query("SELECT revision,payload FROM siash_state WHERE id=1")).rows[0];
  assert.equal(Number(remote.revision),3);
  const result=remote.payload.state;
  assert.equal(result.profileHistory.length,2);
  assert.equal(result.shiftEvents.length,1);
  assert.equal(result.profileHistory[1].recordedBy,username);
  assert.equal(result.profileHistory[1].recordedAt,result.shiftEvents[0].recordedAt);
  assert.deepEqual(result.events,s.events);
  const winner=attempts[0].status===200?next:rival;
  assert.equal(result.shiftId,winner.state.shiftId);
  assert.equal(result.shiftEvents[0].shiftId,result.shiftId);
  const tampered=clone(remote.payload);
  tampered.state.shiftId=require("node:crypto").randomUUID();
  const denied=await put(tampered,3);
  assert.equal(denied.status,422);
  assert.equal(denied.body.error,"SHIFT_CLOSURE_REQUIRED");
  assert.deepEqual((await db.query("SELECT revision,payload FROM siash_state WHERE id=1")).rows,[remote]);
  assert.equal(await count(),n+1);
 }finally{child.kill("SIGTERM");await db.end()}
});
