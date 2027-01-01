"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");
const {validateDietMutation}=require("../diet-map-integrity.cjs");

const makeRows=()=>Array.from({length:10},(_,i)=>({
 bed:i+1,rn:i===0?"SYNTH-1":"",episodeId:i===0?"synthetic-episode":null,mode:"unica",milk1:i===0?"LHP":"",vol1:i===0?"20":"",
 milk2:"",vol2:"",interval:i===0?"3/3 h":"",note:""
}));
const sample=()=>({date:"2020-01-01",status:"emitido",rows:makeRows(),author:"Teste",checked:true,issuedBy:"synthetic",issuedAt:"2020-01-01T12:00:00Z"});
const occupancy=[{n:1,rn:"SYNTH-1",status:"Ocupado",episodeId:"synthetic-episode"}];

test("Diet map rejects an unconfirmed issuer, changed occupancy and lost archive",()=>{
 const map=sample();
 assert.equal(validateDietMutation({}, {beds:occupancy,dietMaps:[map]}, "synthetic"),null);
 assert.equal(validateDietMutation({}, {beds:occupancy,dietMaps:[map]}, "different"),"DIET_CONFIRMATION_REQUIRED");
 assert.equal(validateDietMutation({}, {beds:[],dietMaps:[map]}, "synthetic"),"DIET_OCCUPANCY_CHANGED");
 const draft={...map,status:"rascunho"};
 const before={dietMaps:[map]};
 assert.equal(validateDietMutation(before,{dietMaps:[draft]},"synthetic"),"DIET_HISTORY_IMMUTABLE");
 assert.equal(validateDietMutation(before,{dietMaps:[draft],dietMapHistory:[map]},"synthetic"),null);
 assert.equal(validateDietMutation(before,{dietMaps:[]},"synthetic"),"DIET_MAP_REMOVAL_FORBIDDEN");
});

test("Chromium/PostgreSQL: issued diet survives reload and is visible to second user",{skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:60000},async()=>{
 const database="postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci";
 assert.equal(process.env.DATABASE_URL,database);
 const {Pool}=require("pg"),{chromium}=require("playwright"),bcrypt=require("bcryptjs");
 const db=new Pool({connectionString:database,ssl:false});
 const port=18808,origin="http://127.0.0.1:"+port;
 const startServer=()=>spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"synthetic-diet-e2e-postgres-omega3-123"},stdio:"ignore"});
 let child=startServer(),browser;
 async function waitBoot(){
  for(let i=0;i<100;i++){
   try{if((await fetch(origin+"/api/health")).ok)return}catch{}
   if(child.exitCode!==null||i===99)throw Error("Servidor descartável não iniciou");
   await delay(100);
  }
 }
 try{
  await waitBoot();
  const users=["diet_synthetic_"+Date.now(),"diet_other_"+Date.now()],password="SyntheticDiet!2026";
  for(const user of users)await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[user,await bcrypt.hash(password,4)]);
  browser=await chromium.launch({headless:true});
  const first=await browser.newPage();
  await first.goto(origin,{waitUntil:"domcontentloaded"});
  const state=await first.evaluate(()=>S);
  state.beds[0]={...state.beds[0],status:"Ocupado",rn:"SYNTH-1",episodeId:"synthetic-episode"};
  await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload",[{state}]);
  async function open(page,user){
   page.on("dialog",d=>{page.__siashDialogs=(page.__siashDialogs||[]).concat(d.message());d.accept();});
   await page.locator("#login-user").fill(user);
   await page.locator("#login-pass").fill(password);
   await page.locator("#login-btn").click();
   await page.locator('[data-view="dietas"]').click();
  }
  await open(first,users[0]);
  assert.equal(await first.locator("#diet-0-rn").inputValue(),"SYNTH-1");
  await first.locator("#diet-0-mode").selectOption("alternativa");
  await first.locator("#diet-0-milk1").selectOption("LHP");
  await first.locator("#diet-0-vol1").fill("20");
  await first.locator("#diet-0-vol1").dispatchEvent("change");
  await first.locator("#diet-0-milk2").selectOption("Pregomin");
  await first.locator("#diet-0-interval").fill("3/3 h");
  await first.locator("#diet-author").fill("Responsável sintético");
  await first.locator("#diet-check").check();
  const saved=first.waitForResponse(r=>r.url()===origin+"/api/state"&&r.request().method()==="PUT");
  await first.locator("#diet-issue").click();
  const receipt=await saved;
  assert.equal(receipt.status(),200,await receipt.text());
  await first.waitForFunction(()=>!SIASH_CLOUD.syncing&&cloudPending()===null);
  const second=await browser.newPage();
  await second.goto(origin,{waitUntil:"domcontentloaded"});
  await open(second,users[1]);
  assert.equal(await second.locator("#diet-0-vol1").inputValue(),"20");
  assert.match(await second.locator("#diet-status").innerText(),/Mapa emitido/);
  await second.evaluate(()=>{window.open=()=>({document:{write:html=>{window.syntheticPrint=html},close(){}},focus(){},print(){}});});
  await second.locator("#diet-print").click();
  try{await second.waitForFunction(()=>Boolean(window.syntheticPrint),{},{timeout:5000});}catch(error){throw new Error("Impressão não abriu. diálogos="+JSON.stringify(second.__siashDialogs||[])+" status="+await second.locator("#diet-status").innerText()+" botão="+await second.locator("#diet-print").isEnabled()+"; "+error.message);}
  const print=await second.evaluate(()=>window.syntheticPrint);
  assert.match(print,/LHP \/ Pregomin — 20 mL/);
  assert.match(print,/Validade: 24 horas/);
  const stored=(await db.query("SELECT payload->'state'->'dietMaps'->0 AS map FROM siash_state WHERE id=1")).rows[0].map;
  assert.equal(stored.issuedBy,users[0]);
  assert.equal(stored.rows[0].vol1,"20");
  await first.locator("#diet-0-note").fill("Primeira edição sintética");
  const accepted=first.waitForResponse(r=>r.url()===origin+"/api/state"&&r.request().method()==="PUT");
  await first.locator("#diet-save").click();
  assert.equal((await accepted).status(),200);
  await first.waitForFunction(()=>!SIASH_CLOUD.syncing&&cloudPending()===null);
  await second.locator("#diet-0-note").fill("Segunda edição sintética");
  const conflicted=second.waitForResponse(r=>r.url()===origin+"/api/state"&&r.request().method()==="PUT");
  await second.locator("#diet-save").click();
  assert.equal((await conflicted).status(),409);
  await second.waitForFunction(()=>SIASH_CLOUD.conflict&&cloudPending()?.state?.dietMaps?.[0]?.rows?.[0]?.note==="Segunda edição sintética");
  const persisted=(await db.query("SELECT payload->'state' AS data FROM siash_state WHERE id=1")).rows[0].data;
  assert.equal(persisted.dietMaps[0].rows[0].note,"Primeira edição sintética");
  assert.deepEqual(persisted.dietMapHistory,[stored]);
  const scenario="/api/state";
  const stateUrl=origin+scenario;
  const mapDate="2020-02-03";
  const revision=(await db.query("SELECT revision FROM siash_state WHERE id=1")).rows[0].revision;
  const args={date:mapDate,actor:users[0]};
  const sendTake=()=>first.evaluate(async({date,actor})=>{
   const remote=await cloudJson("/api/state");
   const map=structuredClone(remote.payload.state.dietMaps[0]);
   Object.assign(map,{date,checked:true,status:"emitido",issuedAt:new Date().toISOString(),issuedBy:actor});
   remote.payload.state.dietMaps.push(map);
   try{
    await cloudJson("/api/state",{method:"PUT",body:JSON.stringify({payload:remote.payload,base_revision:remote.revision})});
    return "ok";
   }catch{return "lost";}
  },args);
  const beforeCommit=route=>route.request().method()==="PUT"?route.abort():route.continue();
  await first.route(stateUrl,beforeCommit);
  assert.equal(await sendTake(),"lost");
  assert.equal((await db.query("SELECT revision FROM siash_state WHERE id=1")).rows[0].revision,revision);
  await first.unroute(stateUrl,beforeCommit);

  let successfulResponse=false;
  const afterCommit=async route=>{
   if(route.request().method()!=="PUT")return route.continue();
   successfulResponse=(await route.fetch()).status()===200;
   await route.abort();
  };
  await first.route(stateUrl,afterCommit);
  assert.equal(await sendTake(),"lost");
  assert.equal(successfulResponse,true);
  await first.unroute(stateUrl,afterCommit);
  const afterLoss=await first.evaluate(()=>cloudJson("/api/state"));
  assert.equal(afterLoss.revision,Number(revision)+1);
  assert.equal(afterLoss.payload.state.dietMaps.filter(map=>map.date===mapDate).length,1);
  const anonymous=await fetch(stateUrl);
  assert.equal(anonymous.status,401);

  await first.evaluate(()=>{
   const episodeId=S.beds[0].episodeId;
   S.beds[2]={...S.beds[2],status:"Ocupado",rn:"SYNTH-1",episodeId};
   S.beds[0]={...S.beds[0],status:"Ocupado",rn:"SYNTH-NEW",episodeId:"different-episode"};
   renderDietMap();
  });
  assert.equal(await first.locator("#diet-2-rn").inputValue(),"SYNTH-1");
  assert.equal(await first.locator("#diet-2-vol1").inputValue(),"20");
  assert.equal(await first.locator("#diet-0-rn").inputValue(),"SYNTH-NEW");
  assert.equal(await first.locator("#diet-0-vol1").inputValue(),"");
  await first.evaluate(()=>{
   S.beds[2]={...S.beds[2],status:"Livre",rn:""};
   renderDietMap();
  });
  assert.equal(await first.locator("#diet-2-rn").inputValue(),"");
  assert.equal(await first.locator("#diet-2-vol1").inputValue(),"");

  await browser.close();
  browser=await chromium.launch({headless:true});
  const restarted=await browser.newPage();
  await restarted.goto(origin,{waitUntil:"domcontentloaded"});
  await open(restarted,users[1]);
  assert.equal(await restarted.locator("#diet-0-rn").inputValue(),"SYNTH-1");
  assert.equal(await restarted.locator("#diet-0-note").inputValue(),"Primeira edição sintética");
  assert.equal(await restarted.locator("#diet-0-vol1").inputValue(),"20");
  const central=await restarted.evaluate(()=>cloudJson("/api/state"));
  assert.equal(central.payload.state.dietMaps.filter(map=>map.date===mapDate).length,1);
  assert.deepEqual(central.payload.state.dietMapHistory,[stored]);
  const transferred=await restarted.evaluate(async()=>{
   const remote=await cloudJson("/api/state");
   const state=remote.payload.state;
   const from=state.beds[0],to=state.beds[2];
   const when=new Date().toISOString(),baseRevision=remote.revision,note="";
   state.shiftId=state.shiftId||crypto.randomUUID();
   state.bedMoves.push({origin:from.n,target:to.n,rn:from.rn,profile:from.profile,when,baseRevision,note});
   const evidence={when,baseRevision,bed:String(to.n),type:"Remanejamento físico de leito",text:`RN remanejado fisicamente do leito ${from.n} para o leito ${to.n}, mantendo perfil ${from.profile}.`};
   state.events.unshift(evidence);state.shiftEvents.push({...evidence,shiftId:state.shiftId});
   Object.assign(to,{status:"Ocupado",rn:from.rn,profile:from.profile,note:`Remanejado do leito ${from.n}`,episodeId:"browser-claim"});
   Object.assign(from,{status:"Livre",rn:"",profile:"Intensivo",note:""});delete from.episodeId;
   const forged=await fetch("/api/state",{method:"PUT",headers:cloudHeaders({"Content-Type":"application/json"}),body:JSON.stringify({base_revision:remote.revision,payload:remote.payload})});
   if(forged.status!==422)throw Error("Forged transfer identity was not refused: "+forged.status);
   to.episodeId="synthetic-episode";
   await cloudJson("/api/state",{method:"PUT",body:JSON.stringify({base_revision:remote.revision,payload:remote.payload})});
   return cloudJson("/api/state");
  });
  assert.equal(transferred.payload.state.beds[2].episodeId,"synthetic-episode");
  assert.equal(transferred.payload.state.bedMoves.at(-1).episodeId,"synthetic-episode");
  assert.equal(transferred.payload.state.beds[0].episodeId,undefined);
  const result=await restarted.evaluate(async()=>{
   const update=async edit=>{
    const remote=await cloudJson("/api/state");edit(remote.payload.state);
    return fetch("/api/state",{method:"PUT",headers:cloudHeaders({"Content-Type":"application/json"}),
     body:JSON.stringify({base_revision:remote.revision,payload:remote.payload})});
   };
   const discharge=await update(state=>Object.assign(state.beds[2],{status:"Livre",rn:""}));
   const admission=await update(state=>Object.assign(state.beds[0],{status:"Ocupado",rn:"SYNTH-1",episodeId:"synthetic-episode"}));
   const obsolete=await update(state=>{
    const old=state.dietMaps[0];
    state.dietMaps.push({...old,date:"2099-01-01",status:"emitido",checked:true,issuedAt:new Date().toISOString(),issuedBy:SESSION.user});
   });
   return {discharge:discharge.status,admission:admission.status,obsolete:obsolete.status,
    error:(await obsolete.json()).error,remote:await cloudJson("/api/state")};
  });
  assert.equal(result.discharge,200);
  assert.equal(result.admission,200);
  assert.equal(result.obsolete,422);
  assert.equal(result.error,"DIET_EPISODE_CHANGED");
  assert.match(result.remote.payload.state.beds[0].episodeId,/^[0-9a-f-]{36}$/);
  assert.deepEqual(result.remote.payload.state.dietMaps,central.payload.state.dietMaps);
  assert.deepEqual(result.remote.payload.state.dietMapHistory,[stored]);
  await restarted.reload({waitUntil:"domcontentloaded"});
  if(await restarted.locator("#login-btn").isVisible())await open(restarted,users[1]);
  else await restarted.locator('[data-view="dietas"]').click();
  await restarted.locator("#diet-date").fill(mapDate);
  // Date selection loads the map automatically; the manual load control was removed.
  // The RN identifier is retained in a hidden backing field; wait for attachment, not visibility.
  await restarted.locator("#diet-0-rn").waitFor({state:"attached"});
  assert.equal(await restarted.locator("#diet-0-rn").inputValue(),"SYNTH-1");
  assert.equal(await restarted.locator("#diet-0-vol1").inputValue(),"");
  assert.equal(await restarted.locator("#diet-0-milk1").inputValue(),"");
  assert.match(await restarted.locator("#diet-history").textContent(),/SYNTH-1.*LHP 20/);
  const issued=await restarted.evaluate(async()=>{
   const remote=await cloudJson("/api/state");
   const state=remote.payload.state;
   const admission=state.beds[0].episodeId;
   const previous=state.dietMaps[0];
   const map={...previous,date:"2099-01-01",status:"emitido",checked:true,issuedBy:SESSION.user,
    issuedAt:new Date().toISOString(),rows:previous.rows.map(row=>({...row,
     episodeId:row.bed===1?admission:null,mode:"unica",milk1:"",vol1:"",milk2:"",vol2:"",interval:"",note:""}))};
   const send=author=>{
    const payload=structuredClone(remote.payload);
    payload.state.dietMaps.push({...map,author});
    return fetch("/api/state",{method:"PUT",headers:cloudHeaders({"Content-Type":"application/json"}),
     body:JSON.stringify({base_revision:remote.revision,payload})});
   };
   const responses=await Promise.all([send("Profissional A"),send("Profissional B")]);
   return {statuses:responses.map(response=>response.status).sort(),state:await cloudJson("/api/state")};
  });
  assert.deepEqual(issued.statuses,[200,409]);
  assert.equal(issued.state.payload.state.dietMaps.filter(map=>map.date==="2099-01-01").length,1);
  assert.deepEqual(issued.state.payload.state.dietMapHistory,[stored]);
  const stop=new Promise(resolve=>child.once("exit",resolve));
  child.kill("SIGTERM");
  await stop;
  child=startServer();
  await waitBoot();
  assert.deepEqual(await restarted.evaluate(()=>cloudJson("/api/state")),issued.state);


 }finally{
  await browser?.close();
  if(child.exitCode===null){const exited=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await exited;}
  await db.end();
 }
});

test("Chromium: diet table preserves bed identity, full name and blocked issuance on desktop and mobile",{timeout:30000},async()=>{
 const {readFileSync}=require("node:fs");
 const {resolve}=require("node:path");
 const {chromium}=require("playwright");
 const root=resolve(__dirname,"..");
 const section=readFileSync(resolve(root,"index.html"),"utf8").match(/<section id="view-dietas"[\s\S]*?<\/section>/)[0];
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.setContent('<div class="app-shell"><aside class="sidebar"></aside><main class="main">'+section+'</main></div>');
  await page.addStyleTag({path:resolve(root,"styles.css")});
  const name="SYNTHETIC — IDENTIFICAÇÃO NEONATAL EXTENSA PARA TESTE DE QUEBRA DE LINHA SEM CORTE";
  await page.evaluate(name=>{
   window.S={beds:Array.from({length:10},(_,i)=>({n:i+1,status:i===0?"Ocupado":i===2?"Bloqueado":"Livre",rn:i===0?name:""}))};
   window.SESSION={authenticated:true,user:"synthetic"};
   window.cloudStatesEqual=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
   window.syntheticWrites=0;
   window.save=()=>{window.syntheticWrites++};
   document.querySelector("#view-dietas").classList.remove("hidden");
  },name);
  await page.addScriptTag({path:resolve(root,"diet-map.js")});
  await page.evaluate(()=>{initDietMap();renderDietMap()});
  assert.equal(await page.locator("#diet-0-rn").inputValue(),name);
  assert.equal(await page.locator(".diet-rn-name").first().textContent(),name);
  assert.match(await page.locator(".diet-bed-status").nth(1).textContent(),/Livre/);
  assert.match(await page.locator(".diet-bed-status").nth(2).textContent(),/Bloqueado/);
  assert.equal(await page.locator("#diet-issue").isEnabled(),false);
  assert.match(await page.locator("#diet-status").innerText(),/Emissão bloqueada/);
  const table=page.locator(".diet-table-wrap");
  const verifyPinned=async()=>{
   const initial=await table.evaluate(e=>{
    e.scrollLeft=0;e.scrollTop=0;
    const row=e.querySelector("tbody tr");
    const rect=el=>({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right});
    const name=row.querySelector(".diet-rn-name"),style=getComputedStyle(name);
    return {bed:rect(row.children[0]),rn:rect(row.children[1]),nameFits:name.scrollHeight<=name.clientHeight+1&&name.scrollWidth<=name.clientWidth+1,wrap:style.whiteSpace,scrolls:e.scrollWidth>e.clientWidth};
   });
   const shifted=await table.evaluate(e=>{
    e.scrollLeft=e.scrollWidth;e.scrollTop=e.scrollHeight;
    const row=e.querySelector("tbody tr:last-child"),head=e.querySelector("thead tr");
    const rect=el=>({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,top:el.getBoundingClientRect().top});
    return {bed:rect(row.children[0]),rn:rect(row.children[1]),header:rect(head.children[0]),container:rect(e),observ:rect(row.lastElementChild),scrollLeft:e.scrollLeft,scrollTop:e.scrollTop};
   });
   assert.equal(initial.scrolls,true);
   assert.equal(initial.nameFits,true);
   assert.equal(initial.wrap,"normal");
   assert.ok(shifted.scrollLeft>0&&shifted.scrollTop>0);
   assert.ok(Math.abs(initial.bed.left-shifted.bed.left)<2);
   assert.ok(Math.abs(initial.rn.left-shifted.rn.left)<2);
   assert.ok(Math.abs(shifted.header.top-shifted.container.top)<3);
   assert.ok(shifted.observ.right<=shifted.container.right+2);
   assert.ok(shifted.observ.left>=shifted.rn.right-2);
   assert.ok(shifted.rn.right<shifted.container.right-35);
  };
  await verifyPinned();
  await page.setViewportSize({width:390,height:844});
  await verifyPinned();
  await page.locator(".diet-archive summary").click();
  assert.match(await page.locator("#diet-history").innerText(),/Sem emissões arquivadas/);
  await page.evaluate(()=>{S.beds[2].status="Livre";renderDietMap()});
  assert.equal(await page.locator(".diet-bed-status").nth(2).textContent(),"Livre");
  await page.evaluate(()=>{S.beds[0].episodeId="synthetic-verified-episode";renderDietMap()});
  assert.equal(await page.locator("#diet-issue").isEnabled(),true);
  assert.match(await page.locator("#diet-status").innerText(),/Rascunho não emitido/);
  assert.equal(await page.evaluate(()=>syntheticWrites),0);
 }finally{await browser.close()}
});
