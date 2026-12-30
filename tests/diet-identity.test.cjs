"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {validateDietIdentityRename}=require("../diet-identity.cjs");

test("provisional newborn name changes without creating a new admission episode",()=>{
 const beds=Array.from({length:10},(_,i)=>({n:i+1,status:"Livre",rn:""}));
 const episodeId="a1234567-b123-4123-8123-123456789abc";
 Object.assign(beds[2],{status:"Ocupado",rn:"RN DE MARIA APARECIDA",episodeId});
 const input={beds,bedNumber:3,episodeId,previousIdentifier:"RN DE MARIA APARECIDA",newIdentifier:"ANA BEATRIZ DA SILVA",reason:"Registro civil apresentado e conferido pela equipe."};
 assert.equal(validateDietIdentityRename(input).ok,true);
 const renamed=structuredClone(beds);renamed[2].rn=input.newIdentifier;
 assert.equal(renamed[2].episodeId,episodeId);
 assert.equal(validateDietIdentityRename({...input,beds:renamed}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
 assert.equal(validateDietIdentityRename({...input,newIdentifier:"RN DE MARIA APARECIDA"}).code,"DIET_IDENTITY_CHANGE_INVALID");
 const duplicate=structuredClone(beds);duplicate[3]={n:4,status:"Ocupado",rn:"Ana Beatriz da Silva",episodeId:"b1234567-b123-4123-8123-123456789abc"};
 assert.equal(validateDietIdentityRename({...input,beds:duplicate}).code,"DIET_IDENTITY_DUPLICATE_OCCUPANT");
 const legacy=structuredClone(beds);delete legacy[2].episodeId;
 assert.equal(validateDietIdentityRename({...input,beds:legacy}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
});

test("identity rename rejects a changed bed, old label, or episode token",()=>{
 const beds=Array.from({length:10},(_,i)=>({n:i+1,status:"Livre",rn:""}));
 const episodeId="c1234567-b123-4123-8123-123456789abc";
 beds[4]={n:5,status:"Ocupado",rn:"RN DE JULIANA",episodeId};
 const base={beds,bedNumber:5,episodeId,previousIdentifier:"RN DE JULIANA",newIdentifier:"MIGUEL HENRIQUE",reason:"Certidão apresentada e conferida pela equipe."};
 assert.equal(validateDietIdentityRename(base).ok,true);
 assert.equal(validateDietIdentityRename({...base,bedNumber:6}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
 assert.equal(validateDietIdentityRename({...base,previousIdentifier:"RN DE OUTRA MÃE"}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
 assert.equal(validateDietIdentityRename({...base,episodeId:"d1234567-b123-4123-8123-123456789abc"}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
});

test("isolated PostgreSQL API updates a provisional name without changing the admission episode",{
 skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:45000
},async()=>{
 const database="postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci";
 assert.equal(process.env.DATABASE_URL,database);
 const {Pool}=require("pg"),bcrypt=require("bcryptjs"),{spawn}=require("node:child_process"),{randomUUID}=require("node:crypto");
 const {setTimeout:delay}=require("node:timers/promises");
 const db=new Pool({connectionString:database,ssl:false});
 const port=18811,origin="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"synthetic-diet-identity-api-secret-2026"},stdio:["ignore","pipe","pipe"]});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);
 try{
  let healthy=false;
  for(let i=0;i<150;i++){try{if((await fetch(origin+"/api/health")).ok){healthy=true;break;}}catch{}if(child.exitCode!==null)break;await delay(100);}
  assert.equal(healthy,true,logs);
  const username="diet_identity_"+Date.now(),password="SyntheticIdentity!2026";
  await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[username,await bcrypt.hash(password,4)]);
  const login=await fetch(origin+"/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})});
  assert.equal(login.status,200);
  const headers={"Content-Type":"application/json",Authorization:"Bearer "+(await login.json()).token};
  const episodeId=randomUUID(),otherEpisode=randomUUID();
  const beds=Array.from({length:10},(_,i)=>({n:i+1,isolation:i>=8,status:"Livre",profile:"Intensivo",rn:"",note:""}));
  Object.assign(beds[2],{status:"Ocupado",profile:"Intermediário",rn:"RN DE MARIA APARECIDA",episodeId});
  Object.assign(beds[3],{status:"Ocupado",profile:"Intensivo",rn:"Ana Beatriz",episodeId:otherEpisode});
  const state={beds,shiftId:randomUUID(),shiftClosed:false,events:[],shiftEvents:[],bedMoves:[],profileHistory:[],movements:[],daily:[],dietMaps:[],dietMapHistory:[]};
  await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,revision=1",[ {state} ]);
  const request=(body)=>fetch(origin+"/api/diet/episodes/identity",{method:"POST",headers,body:JSON.stringify(body)});
  const base={bed_number:3,episode_id:episodeId,previous_identifier:"RN DE MARIA APARECIDA",reason:"Registro civil apresentado e conferido pela equipe.",base_revision:1};
  const duplicate=await request({...base,new_identifier:"ana beatriz"});
  assert.equal(duplicate.status,422);
  assert.equal(Number((await db.query("SELECT revision FROM siash_state WHERE id=1")).rows[0].revision),1);
  const changed=await request({...base,new_identifier:"Ana Beatriz da Silva"});
  assert.equal(changed.status,200);
  const receipt=await changed.json();
  assert.equal(receipt.episode_id,episodeId);
  assert.equal(receipt.previous_identifier,"RN DE MARIA APARECIDA");
  assert.equal(receipt.new_identifier,"Ana Beatriz da Silva");
  assert.equal(receipt.changed_by,username);
  assert.equal(receipt.revision,2);
  const remote=await fetch(origin+"/api/state",{headers});
  assert.equal(remote.status,200);
  const snapshot=await remote.json();
  assert.equal(snapshot.payload.state.beds[2].rn,"Ana Beatriz da Silva");
  assert.equal(snapshot.payload.state.beds[2].episodeId,episodeId);
  assert.equal(snapshot.payload.state.beds[3].rn,"Ana Beatriz");
  const stale=await request({...base,new_identifier:"Nome incorreto"});
  assert.equal(stale.status,409);
  const audit=await db.query("SELECT username,bed_number,previous_identifier,new_identifier,reason,state_revision,bed_before,bed_after FROM siash_diet_episode_identity_changes");
  assert.equal(audit.rowCount,1);
  assert.equal(audit.rows[0].username,username);
  assert.equal(Number(audit.rows[0].state_revision),2);
  assert.equal(audit.rows[0].bed_before.episodeId,episodeId);
  assert.equal(audit.rows[0].bed_after.episodeId,episodeId);
  const history=await fetch(origin+"/api/diet/episodes/identity-history",{headers});
  assert.equal(history.status,200);
  assert.equal((await history.json()).events.length,1);
  await assert.rejects(db.query("UPDATE siash_diet_episode_identity_changes SET reason='alterado'"),/append-only/i);
  await assert.rejects(db.query("DELETE FROM siash_diet_episode_identity_changes"),/append-only/i);
  await assert.rejects(db.query("TRUNCATE siash_diet_episode_identity_changes"),/append-only/i);
 }finally{
  if(child.exitCode===null){const ended=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await ended;}
  await db.end();
 }
});
