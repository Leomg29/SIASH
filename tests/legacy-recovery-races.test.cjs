"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");
const {mkdtemp,rm}=require("node:fs/promises");
const {tmpdir}=require("node:os");
const {join}=require("node:path");

const dbUrl="postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci";
const origin="http://127.0.0.1:18797";
const stateUrl=origin+"/api/state";
const isolated=process.env.SIASH_ISOLATED_CI==="1";
const pendingKey="siash_cloud_pending_v1";

async function until(check){
 for(let attempt=0;attempt<150;attempt++){
  if(await check())return;
  await delay(100);
 }
 throw Error("Ponto de sincronização não observado");
}

test("Chromium/PostgreSQL: preservação parcial e corridas da recuperação legada",{skip:!isolated,timeout:150000},async t=>{
 assert.equal(process.env.DATABASE_URL,dbUrl);
 const {Pool}=require("pg"),{chromium}=require("playwright"),bcrypt=require("bcryptjs");
 const db=new Pool({connectionString:dbUrl,ssl:false});
 const profile=await mkdtemp(join(tmpdir(),"siash-legacy-races-"));
 const user="legacy_races_"+Date.now(),other=user+"_other",password="LegacyRaceSynthetic!2026";
 let child,context,page;
 async function startServer(){
  child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:"18797",PGSSLMODE:"disable",JWT_SECRET:"isolated-legacy-recovery-races-secret"},stdio:"ignore"});
  await until(async()=>{
   if(child.exitCode!==null)throw Error("Servidor descartável encerrou na inicialização");
   try{return (await fetch(origin+"/api/health")).ok}catch{return false}
  });
 }
 async function stopServer(){
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  const exited=new Promise(resolve=>child.once("exit",resolve));
  child.kill("SIGKILL");
  await exited;
 }
 async function openBrowser(){
  context=await chromium.launchPersistentContext(profile,{headless:true});
  await context.route("**/api/docs/**",route=>route.abort());
  page=context.pages()[0];
  page.on("dialog",dialog=>dialog.accept());
  await page.goto(origin,{waitUntil:"domcontentloaded"});
 }
 async function login(userName){
  await page.locator("#login-user").fill(userName);
  await page.locator("#login-pass").fill(password);
  await page.locator("#login-btn").click();
  await page.waitForFunction(()=>!document.getElementById("app-view").classList.contains("hidden"));
 }
 async function central(){
  const {rows}=await db.query("SELECT payload, revision FROM siash_state WHERE id=1");
  return {state:rows[0].payload.state,revision:Number(rows[0].revision)};
 }
 const audits=async()=>Number((await db.query("SELECT count(*) FROM siash_state_history WHERE saved_by=$1 AND reason LIKE $2",[user,'%"legacy-daily-recovery"%'])).rows[0].count);
 const pending=()=>page.evaluate(()=>cloudPending());
 const confirm=()=>page.locator("#cloud-conflict-confirm");
 const status=()=>page.locator("#cloud-conflict-message");
 const refresh=()=>page.locator("#cloud-conflict-refresh").click();
 const choice=date=>page.locator("#cloud-conflict-resolutions label").filter({hasText:date}).locator("select");
 const pick=date=>choice(date).selectOption("local");
 const settled=()=>page.waitForFunction(()=>document.getElementById("cloud-conflict-panel").hidden);
 async function draft(state){
  await page.evaluate(({state,user,key})=>{
   S=structuredClone(state);
   cloudRestoreDraftBase(null);
   localStorage.setItem(key,JSON.stringify({user,state}));
   cloudDraftSelection={session:SESSION,key};
   SIASH_CLOUD.conflict=true;
   return showCloudConflictPanel();
  },{state,user,key:pendingKey});
 }
 try{
  await startServer();
  for(const name of [user,other])await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[name,await bcrypt.hash(password,4)]);
  await openBrowser();
  const seed=await page.evaluate(()=>S);
  seed.daily=[{date:"2020-06-01",internados:7,admissoes:0}];
  await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload",[{state:seed}]);
  await login(user);

  await t.test("resposta antiga de outra abertura não invalida a proposta atual",async()=>{
   const before=await central();
   const oldDate="2020-06-02",newDate="2020-06-03";
   await draft({...before.state,daily:[...before.state.daily,{date:oldDate,internados:2}]});
   let release,observed;
   const gate=new Promise(resolve=>release=resolve);
   const captured=new Promise(resolve=>observed=resolve);
   let first=true;
   const delayOld=async route=>{
    if(route.request().method()!=="GET"||!first)return route.continue();
    first=false;
    const response=await route.fetch();
    observed();
    await gate;
    await route.fulfill({response});
   };
   await page.route(stateUrl,delayOld);
   const oldRequest=page.evaluate(()=>showCloudConflictPanel());
   await captured;
   try{
    await page.evaluate(async date=>{
     S.daily.push({date,internados:3});
     save();
     if(!await SIASH_CLOUD.draftPendingWrite)throw Error("Não foi possível gravar o rascunho do cenário.");
    },newDate);
    await draft((await pending()).state);
    await pick(oldDate);
    await pick(newDate);
   }finally{release();}
   await oldRequest;
   await page.waitForFunction(()=>document.getElementById("cloud-conflict-resolutions").textContent.includes("2020-06-03"));
   assert.equal(await choice(newDate).inputValue(),"local");
   assert.equal((await central()).revision,before.revision);
   await page.unroute(stateUrl,delayOld);
   await confirm().click();
   await settled();
   const after=await central();
   assert.equal(after.revision,before.revision+1);
   assert.deepEqual(after.state.daily.map(row=>row.date).slice(-2),[oldDate,newDate]);
  });

  await t.test("consulta invalidada encerra carregamento remoto e preserva rascunho",async()=>{
   const before=await central(),date="2020-06-20",edited="2020-06-21";
   await draft({...before.state,daily:[...before.state.daily,{date,internados:4}]});
   let release,observed;
   const gate=new Promise(resolve=>release=resolve);
   const captured=new Promise(resolve=>observed=resolve);
   let first=true;
   const delay=async route=>{
    if(route.request().method()!=="GET"||!first)return route.continue();
    first=false;
    const response=await route.fetch();
    observed();
    await gate;
    await route.fulfill({response});
   };
   await page.route(stateUrl,delay);
   const request=page.evaluate(()=>showCloudConflictPanel());
   try{
    await captured;
    await page.evaluate(date=>{S.daily.push({date,internados:5});save();},edited);
   }finally{release();await request;await page.unroute(stateUrl,delay);}
   assert.match(await page.locator("#cloud-conflict-message").textContent(),/O rascunho mudou/);
   assert.doesNotMatch(await page.locator("#cloud-conflict-remote").textContent(),/Consultando servidor/);
   assert.equal(await confirm().isEnabled(),false);
   assert.equal((await central()).revision,before.revision);
   assert.equal((await pending()).state.daily.at(-1).date,edited);
   await refresh();
   await pick(date);
   await pick(edited);
   await confirm().click();
   await settled();
   const after=await central();
   assert.equal(after.revision,before.revision+1);
   for(const d of [date,edited])assert.equal(after.state.daily.filter(row=>row.date===d).length,1);
  });

  await t.test("edição invalida a seleção até uma nova consulta",async()=>{
   const before=await central(),date="2020-06-04",edited="2020-06-05";
   await draft({...before.state,daily:[...before.state.daily,{date,internados:4}]});
   await pick(date);
   await page.evaluate(date=>{S.daily.push({date,internados:5});save();},edited);
   await confirm().click();
   await page.waitForFunction(()=>document.getElementById("cloud-conflict-message").textContent.includes("O rascunho mudou"));
   assert.equal(await confirm().isEnabled(),false);
   assert.equal((await central()).revision,before.revision);
   assert.equal((await pending()).state.daily.at(-1).date,edited);
   await refresh();
   await pick(date);
   await pick(edited);
   await confirm().click();
   await settled();
   assert.equal((await central()).revision,before.revision+1);
  });

  await t.test("reinício antes e depois do commit preserva rascunho e auditoria",async()=>{
   const before=await central(),auditBefore=await audits(),date="2020-06-06";
   const independent=await page.evaluate(()=>cloudDraftEntries().filter(entry=>entry.key.startsWith(SIASH_DRAFT_PREFIX)));
   await draft({...before.state,daily:[...before.state.daily,{date,internados:6}]});
   for(const phase of ["before","after"]){
    let intercepted;
    const interrupted=new Promise(resolve=>intercepted=resolve);
    const crash=async route=>{
     if(route.request().method()!=="PUT")return route.continue();
     try{
      if(phase==="before"){
       const locker=await db.connect();
       try{
        await locker.query("BEGIN");
        await locker.query("SELECT id FROM siash_state WHERE id=1 FOR UPDATE");
        const request=route.fetch().catch(()=>null);
        await until(async()=>Number((await db.query("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT payload,revision FROM siash_state%'")).rows[0].count)>0);
        await stopServer();
        await request;
       }finally{
        await locker.query("ROLLBACK");
        locker.release();
       }
      }else{
       assert.equal((await route.fetch()).status(),200);
       assert.equal((await central()).revision,before.revision+1);
       await stopServer();
      }
      await route.abort();
      intercepted();
     }catch(error){
      await route.abort().catch(()=>{});
      intercepted(error);
     }
    };
    await page.route(stateUrl,crash);
    await pick(date);
    await confirm().click();
    const error=await interrupted;
    if(error)throw error;
    await page.waitForFunction(()=>document.getElementById("cloud-conflict-message").textContent.includes("Conciliação não confirmada"));
    assert.equal((await pending()).state.daily.at(-1).date,date);
    assert.equal((await central()).revision,before.revision+(phase==="after"?1:0));
    assert.equal(await audits(),auditBefore+(phase==="after"?1:0));
    if(phase==="before")assert.deepEqual(await central(),before);
    await page.unroute(stateUrl,crash);
    await startServer();
    await refresh();
   }
   await settled();
   assert.equal((await central()).revision,before.revision+1);
   assert.equal(await audits(),auditBefore+1);
   assert.equal(await page.evaluate(key=>localStorage.getItem(key),pendingKey),null);
   assert.deepEqual(await page.evaluate(entries=>entries.map(({key})=>localStorage.getItem(key)),independent),independent.map(({raw})=>raw));
  });

  await t.test("recuperação parcial preserva PICC/PIPA e demais dados por autor após reinício",async()=>{
   const before=await central(),date="2020-06-07";
   const protectedChanges={
    beds:before.state.beds.map((bed,i)=>i===0?{...bed,note:"revisão sintética"}:bed),
    picc:[{id:"synthetic-picc",status:"Ativo"}],pipa:[{id:"synthetic-pipa",qty:1}],
    care:{1:{episodeRn:"synthetic-episode"}},docs:[],pending:[{id:"synthetic-pending"}],
    settings:{...before.state.settings,syntheticReview:true}
   };
   const recovered={date,internados:7,vm:1};
   const editedDaily=before.state.daily.map((row,i)=>i===0?{...row,vm:2}:row);
   const local={...before.state,...protectedChanges,daily:[...editedDaily,recovered]};
   await draft(local);
   await pick(date);
   await confirm().click();
   await page.waitForFunction(()=>document.getElementById("cloud-conflict-message").textContent.includes("Lançamentos selecionados confirmados"));
   assert.deepEqual((await pending()).state,local);
   const after=await central();
   assert.equal(after.revision,before.revision+1);
   assert.equal(await page.evaluate(()=>SIASH_CLOUD.revision),after.revision);
   assert.deepEqual(after.state,{...before.state,daily:[...before.state.daily,recovered]});
   await page.locator("#cloud-conflict-close").click();
   await page.locator("#logout-btn").click();
   await login(other);
   assert.equal(await pending(),null);
   assert.equal(await page.evaluate(()=>S.pipa.some(row=>row.id==="synthetic-pipa")),false);
   const secondDate="2020-06-08";
   const save=page.waitForResponse(response=>response.url()===stateUrl&&response.request().method()==="PUT");
   await page.evaluate(date=>{S.daily.push({date,internados:8});save();},secondDate);
   assert.equal((await save).status(),200);
   await page.waitForFunction(()=>!SIASH_CLOUD.syncing&&cloudPending()===null);
   await context.close();context=null;
   await openBrowser();
   await login(user);
   await page.locator("#cloud-review").click();
   await page.locator("#cloud-conflict-resolutions label").filter({hasText:"synthetic-pipa"}).waitFor();
   assert.deepEqual((await pending()).state,local);
   assert.equal(await choice(date).count(),0);
   assert.equal(await confirm().isEnabled(),false);
   const final=await central();
   assert.equal(final.revision,after.revision+1);
   assert.deepEqual(final.state.daily.slice(-2),[recovered,{date:secondDate,internados:8}]);
  });
 }finally{
  await context?.close();
  await stopServer();
  await db.end();
  await rm(profile,{recursive:true,force:true});
 }
});
