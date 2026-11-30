"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {once}=require("node:events");
const {mkdtemp,writeFile,rm}=require("node:fs/promises");
const {tmpdir}=require("node:os");
const {join}=require("node:path");
const {setTimeout:delay}=require("node:timers/promises");

test("shutdown drains requests and preserves transaction outcome across restart",{
 skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:85000
},async t=>{
 const DB="postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci";
 assert.equal(process.env.DATABASE_URL,DB);
 const {Pool}=require("pg");
 const jwt=require("jsonwebtoken");
 const pool=new Pool({connectionString:DB,ssl:false});
 const work=await mkdtemp(join(tmpdir(),"siash-shutdown-"));
 const gateFile=join(work,"release");
 const secret="synthetic-shutdown-ci-only-jwt-secret";
 const actor="shutdown_synthetic";
 const origin="http://127.0.0.1:18844";
 const token=jwt.sign({u:actor},secret);
 const headers={authorization:`Bearer ${token}`,"content-type":"application/json",connection:"close"};
 let child,exit,logs;
 const request=(path,opts)=>fetch(origin+path,{headers,...opts});
 const read=async()=>{const response=await request("/api/state");assert.equal(response.status,200);return response.json();};
 const put=(base,marker)=>request("/api/state",{
  method:"PUT",body:JSON.stringify({base_revision:base.revision,payload:{
   ...base.payload,state:{...base.payload.state,shutdownFixture:marker}
  }})
 }).then(response=>response.status,error=>error);
 const audit=async()=>Number((await pool.query("SELECT count(*) FROM siash_state_history WHERE saved_by=$1",[actor])).rows[0].count);

 async function until(check){
  for(let i=0;i<160;i++){if(await check())return;await delay(40);}
  assert.fail("Timed out: "+logs);
 }
 async function boot(at){
  await rm(gateFile,{force:true});
  logs="";
  child=spawn(process.execPath,[...(at?["--require","./tests/helpers/shutdown-commit-gate.cjs"]:[]),"server.js"],{
   env:{...process.env,PORT:"18844",JWT_SECRET:secret,PGSSLMODE:"disable",SIASH_TEST_GATE_FILE:gateFile,SIASH_TEST_GATE_AT:at||""},
   stdio:["ignore","pipe","pipe"]
  });
  exit=once(child,"exit");
  child.stdout.on("data",data=>{logs+=data;});
  child.stderr.on("data",data=>{logs+=data;});
  await until(async()=>{try{return (await request("/api/health")).ok;}catch{return false;}});
 }
 async function stop(signal="SIGTERM"){
  assert.equal(child.kill(signal),true);
  return exit;
 }
 async function waitForRefusal(){
  await until(async()=>{try{return (await request("/api/health")).status===503;}catch{return true;}});
 }
 try{
  await boot();
  await pool.query("INSERT INTO siash_users(username,password_hash,role) VALUES ($1,'synthetic','owner') ON CONFLICT DO NOTHING",[actor]);
  await pool.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT DO NOTHING",[{state:{daily:[]}}]);

  await t.test("idle shutdown and an accepted query drain",async()=>{
   assert.deepEqual(await stop(),[0,null]);
   await boot();
   const lock=await pool.connect();
   try{
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE siash_users IN ACCESS EXCLUSIVE MODE");
    const pending=request("/api/health");
    await until(async()=> (await lock.query("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE relation='siash_users'::regclass AND NOT granted) AS waiting")).rows[0].waiting);
    const ending=stop("SIGINT");
    await waitForRefusal();
    await lock.query("ROLLBACK");
    assert.equal((await pending).status,200);
    assert.deepEqual(await ending,[0,null]);
   }finally{lock.release();}
  });

  for(const at of ["before","after"]){
   await t.test(`SIGTERM at ${at} commit allows the accepted write to finish`,async()=>{
    await boot(at);
    const base=await read(),count=await audit();
    const pending=put(base,at);
    await until(()=>logs.includes("SIASH_TEST_COMMIT_GATE"));
    const ending=stop();
    await waitForRefusal();
    await writeFile(gateFile,"release");
    assert.equal(await pending,200);
    assert.deepEqual(await ending,[0,null]);
    await boot();
    assert.equal((await read()).payload.state.shutdownFixture,at);
    assert.equal(await put(base,at),409);
    assert.equal(await audit(),count+1);
    assert.deepEqual(await stop(),[0,null]);
   });
  }

  await t.test("drain timeout rolls back an uncommitted write",async()=>{
   await boot("before");
   const base=await read(),count=await audit();
   const pending=put(base,"rollback");
   await until(()=>logs.includes("SIASH_TEST_COMMIT_GATE"));
   const ending=stop();
   assert.deepEqual(await ending,[1,null]);
   assert.match(logs,/Prazo de encerramento/);
   assert.ok(await pending instanceof Error);
   await boot();
   assert.deepEqual(await read(),base);
   assert.equal(await audit(),count);
   assert.equal(await put(base,"retry"),200);
   assert.equal(await audit(),count+1);
   assert.deepEqual(await stop(),[0,null]);
  });

  await t.test("forced stop after commit preserves the write and rejects replay",async()=>{
   await boot("after");
   const base=await read(),count=await audit();
   const pending=put(base,"committed");
   await until(()=>logs.includes("SIASH_TEST_COMMIT_GATE"));
   assert.deepEqual(await stop("SIGKILL"),[null,"SIGKILL"]);
   assert.ok(await pending instanceof Error);
   await boot();
   const current=await read();
   assert.equal(current.revision,base.revision+1);
   assert.equal(current.payload.state.shutdownFixture,"committed");
   assert.equal(await put(base,"replay"),409);
   assert.deepEqual(await read(),current);
   assert.equal(await audit(),count+1);
  });
 }finally{
  if(child?.exitCode===null&&child.signalCode===null){child.kill("SIGKILL");await exit;}
  await pool.end();
  await rm(work,{recursive:true,force:true});
 }
});
