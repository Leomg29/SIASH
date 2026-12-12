"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {spawn}=require("node:child_process"),{setTimeout:delay}=require("node:timers/promises");
test("PR99 Chromium: shift warning, closure, immutable history, care and HTTP409 draft",{skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:120000},async()=>{
 assert.match(process.env.DATABASE_URL||"",/siash_ci/);
 const {chromium}=require("playwright"),port=18919,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"pr99-browser-isolated-secret-2026-longer-than-32"},stdio:["ignore","pipe","pipe"]});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);let browser;
 try{
  for(let i=0;i<150;i++){try{if((await fetch(url+"/api/health")).ok)break}catch{}if(child.exitCode!==null)throw Error(logs);if(i===149)throw Error(logs);await delay(100)}
  browser=await chromium.launch({headless:true});const page=await browser.newPage();await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.evaluate(()=>{document.querySelector("#app-view").classList.remove("hidden");document.querySelector("#view-plantao").classList.remove("hidden");normalize();renderAll()});
  let warning="";page.once("dialog",async d=>{warning=d.message();await d.accept()});
  await page.locator("#close-shift").click();
  assert.match(warning,/Checklist pendente:/);assert.match(warning,/Nenhuma tarefa será concluída automaticamente/);
  assert.equal(await page.evaluate(()=>S.shiftHistory.length),1);
  assert.equal(await page.evaluate(()=>S.shiftClosed),true);
  assert.match(await page.locator("#shift-history").innerText(),/Aguardando servidor/);
  page.once("dialog",d=>d.accept());await page.locator("#reset-shift").click();
  assert.equal(await page.evaluate(()=>S.shiftHistory.length),1);
  assert.equal(await page.evaluate(()=>S.shiftClosed),false);
  assert.equal(await page.evaluate(()=>S.checklist.every(x=>x.status==="Pendente")),true);
  assert.equal(await page.evaluate(()=>S.events.length),0);
  await page.evaluate(()=>setCheck(0,"Realizado"));
  assert.equal(await page.evaluate(()=>S.checklistHistory.length),1);
  assert.equal(await page.evaluate(()=>S.shiftHistory[0].checklist[0].status),"Pendente");
  // A new bed episode must be explicitly confirmed, never copied from an earlier RN.
  await page.evaluate(()=>{S.beds[0].status="Ocupado";S.beds[0].rn="RN-ISOLATED";S.care[1]={sae:"Pendente",episodeRn:"RN-OLD"};renderAll()});
  assert.notEqual(await page.evaluate(()=>S.beds[0].rn),await page.evaluate(()=>S.care[1].episodeRn));
  let episodeAlert="";
  page.once("dialog",async d=>{episodeAlert=d.message();await d.dismiss()});
  await page.evaluate(()=>{document.querySelector("#care-bed").value="1";document.querySelector("#care-save").click()});
  assert.match(episodeAlert,/Mudança de ocupação detectada/);
  assert.equal(await page.evaluate(()=>S.care[1].episodeRn),"RN-OLD");
  // Reopening a completed shared task requires explicit confirmation and justification.
  let reopenBody=null;
  await page.route("**/api/pending/99",async route=>{reopenBody=JSON.parse(route.request().postData());await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({item:{id:99,status:"Pendente"}})})});
  await page.route("**/api/pending",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({items:[]})}));
  await page.evaluate(()=>{sharedPending=[{id:99,status:"Concluída",scope:"bed",bed:"1",priority:"Crítica",description:"Rever material",created_by:"qa",created_at:"2026-11-20T12:00:00Z"}];SIASH_CLOUD.token="isolated-browser-token";renderPending()});
  const answers=["accept","Justificativa documental para reabertura"];
  page.on("dialog",async d=>{const answer=answers.shift();if(d.type()==="prompt")await d.accept(answer);else await d.accept()});
  await page.evaluate(()=>changeSharedPending(99,"Pendente"));
  await page.waitForFunction(()=>sharedPending.length===0);
  assert.equal(reopenBody?.confirm_reopen,true);
  assert.match(reopenBody?.reason||"",/Justificativa documental/);
  page.removeAllListeners("dialog");
  // Simulate a real conflict response and assert local draft persistence.
  await page.route("**/api/state",async route=>{
   if(route.request().method()==="PUT")return route.fulfill({status:409,contentType:"application/json",body:JSON.stringify({error:"Conflito entre plantões",conflict:true,current_revision:2})});
   return route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({exists:true,revision:2,payload:{state:{}}})});
  });
  await page.evaluate(()=>{SIASH_CLOUD.enabled=true;SIASH_CLOUD.token="isolated-browser-token";SIASH_CLOUD.revision=1;SIASH_CLOUD.conflict=false;scheduleCloudSave()});
  await page.waitForFunction(()=>SIASH_CLOUD.conflict===true,{timeout:10000});
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem(STORE)).shiftHistory.length),1);
  assert.equal(await page.evaluate(()=>S.checklistHistory.length),1);
 }finally{await browser?.close();child.kill("SIGTERM")}
});
for(const move of [false,true,"conflict"]) test(move==="conflict"?"942 Chromium · perfil offline e remanejamento concorrente em dois contextos":move?"Remanejamento 05 → 06 após reconexão sem recarregar":"Perfil offline do leito 05 e confirmação de auditoria",{skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:120000},async()=>{
 assert.match(process.env.DATABASE_URL||"",/siash_ci/);
 const {Pool}=require("pg"),bcrypt=require("bcryptjs"),db=new Pool({connectionString:process.env.DATABASE_URL,ssl:false});
 const port=18928,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"pr99-isolated-test-secret-2026-longer-than-32"},stdio:["ignore","pipe","pipe"]});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);
 const clone=x=>structuredClone(x),shiftId="a05eab1c-69a0-4d16-aac2-138e19dfe012";
 let browser;
 try{
  for(let i=0;i<150;i++){try{if((await fetch(url+"/api/health")).ok)break}catch{}if(child.exitCode!==null)throw Error(logs);if(i===149)throw Error(logs);await delay(100)}
  const username="pr99_"+Date.now(),password="PR99Isolated!2026";
  await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[username,await bcrypt.hash(password,4)]);
  const login=await fetch(url+"/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username,password})});
  assert.equal(login.status,200);const token=(await login.json()).token,headers={"content-type":"application/json",authorization:"Bearer "+token};
  browser=await require("playwright").chromium.launch();
  const page=await browser.newPage({timezoneId:"America/Sao_Paulo",viewport:{width:360,height:800}});
  page.on("dialog",d=>d.accept());
  await page.goto(url);
  await page.clock.setFixedTime(new Date("2026-12-12T18:59:00-03:00"));
  const state=await page.evaluate(({username,token,shiftId})=>{
   S=blankState();normalize();
   Object.assign(S.beds[4],{status:"Ocupado",rn:"RN-05",profile:"Intermediário"});
   S.shiftId=shiftId;
   SESSION={authenticated:true,user:username,role:"operational"};
   Object.assign(SIASH_CLOUD,{enabled:true,token,revision:1,conflict:false});
   cloudSetBase(S);renderAll();
   return S;
  },{username,token,shiftId});
  await db.query("INSERT INTO siash_state(id,payload,revision) VALUES(1,$1,1) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,revision=1",[{state,security:{}}]);
  await page.context().setOffline(true);
  await page.evaluate(()=>{
   $("profile-bed").value="5";$("profile-new").value="Intensivo";
   $("profile-form").requestSubmit();
  });
  await page.waitForFunction(()=>SIASH_CLOUD.conflict&&!SIASH_CLOUD.syncing);
  await page.evaluate(()=>{
   if(!cloudPending())throw Error("Rascunho ausente após falha de rede");
  });
  const draft=await page.evaluate(()=>cloudPending());
  assert.equal(draft.state.beds[4].profile,"Intensivo");
  await page.clock.setFixedTime(new Date("2026-12-12T19:01:00-03:00"));
  const legacy=clone(draft.state);legacy.shiftEvents=[];
  const rejected=await fetch(url+"/api/state",{method:"PUT",headers,body:JSON.stringify({base_revision:1,payload:{state:legacy,security:{}}})});
  assert.equal(rejected.status,422);
  assert.equal((await rejected.json()).error,"SHIFT_EVENTS_AUDIT_REQUIRED");
  assert.deepEqual(await page.evaluate(()=>cloudPending()),draft);
  assert.equal(draft.state.shiftEvents.length,1);
  // A second browser with a pre-fix draft must not invent missing audit records.
  const other=await browser.newPage({viewport:{width:360,height:800}});
  await other.goto(url);
  const outcome=await other.evaluate(async({legacy,state,username,token})=>{
   SESSION={authenticated:true,user:username,role:"operational"};
   Object.assign(SIASH_CLOUD,{token,revision:1,conflict:true});
   $("app-view").classList.remove("hidden");
   S=legacy;cloudSetBase(state);preserveCloudDraft("conflict");
   const before=cloudPending();
   await showCloudConflictPanel();
   await $("cloud-conflict-confirm").onclick();
   const status=bedSyncStatus();
   discardCloudPendingDraft();
   await showCloudConflictPanel();
   discardCloudPendingDraft();
   const header=document.querySelector(".topbar");
   return {status,notice:$("cloud-status").textContent,kept:cloudStatesEqual(before,cloudPending()),
    fits:header.clientWidth>0&&header.scrollWidth<=header.clientWidth,
    labels:[409,428,422].map(status=>cloudFailureLabel({status,message:"test"}))};
  },{legacy,state,username,token});
  assert.match(outcome.status,/422.*plantão/);
  assert.doesNotMatch(outcome.notice,/409|PIPA/);
  assert.equal(outcome.notice.split("Revisão encerrada").length,2);
  assert.ok(outcome.kept&&outcome.fits);
  assert.match(outcome.labels[0],/409/);
  assert.match(outcome.labels[1],/428/);
  assert.match(outcome.labels[2],/422/);
  await other.close();
  if(move==="conflict"){
   assert.doesNotMatch(await page.locator("#cloud-status").textContent(),/Sincronizado/);
   const peer=await browser.newPage();
   peer.on("dialog",d=>d.accept());
   await peer.goto(url);
   const saved=peer.waitForResponse(r=>r.url()===url+"/api/state"&&r.request().method()==="PUT");
   await peer.evaluate(({state,username,token})=>{
    S=state;SESSION={authenticated:true,user:username,role:"operational"};
    Object.assign(SIASH_CLOUD,{enabled:true,token,revision:1,conflict:false});
    cloudSetBase(S);renderAll();
    $("move-origin").value="5";$("move-target").value="6";$("move-bed-form").requestSubmit();
   },{state,username,token});
   assert.equal((await saved).status(),200);
   await peer.waitForFunction(()=>!SIASH_CLOUD.syncing&&SIASH_CLOUD.revision===2);
   assert.match(await peer.locator("#cloud-status").textContent(),/Sincronizado/);
   assert.doesNotMatch(await peer.locator("#bed-sync-status").textContent(),/Sincronizando/);
   const snapshot=async()=>(await db.query("SELECT revision,payload,(SELECT count(*) FROM siash_state_history) AS snapshots FROM siash_state WHERE id=1")).rows[0];
   const before=await snapshot(),central=before.payload.state;
   assert.equal(central.beds[5].profile,"Intermediário");
   assert.equal(central.bedMoves[0].recordedAt,central.shiftEvents[0].recordedAt);
   const put=(state,base_revision)=>fetch(url+"/api/state",{method:"PUT",headers,body:JSON.stringify({base_revision,payload:{state,security:{}}})});
   assert.equal((await put(draft.state,1)).status,409);
   assert.equal((await put({...central,profileHistory:draft.state.profileHistory},2)).status,422);
   await page.context().setOffline(false);
   await page.evaluate(async()=>{await recoverCloudPending();await showCloudConflictPanel()});
   assert.doesNotMatch(await page.locator("#bed-sync-status").textContent(),/Falha de conexão|Sincronizado/);
   for(let i=0;i<2;i++){
    assert.equal(await page.locator("#cloud-conflict-confirm").isDisabled(),true);
    assert.match(await page.locator("#cloud-conflict-message").textContent(),/internação/);
    assert.match(await page.locator("#cloud-conflict-resolutions").textContent(),/Leito 6 · RN-05 · Intermediário/);
    assert.equal(await page.locator("#cloud-conflict-resolutions select").count(),0);
    await page.evaluate(()=>discardCloudPendingDraft());
    assert.deepEqual(await page.evaluate(()=>cloudPending()),draft);
    if(!i)await page.evaluate(()=>showCloudConflictPanel());
   }
   await page.evaluate(()=>{SESSION={...SESSION,user:"outro"}});
   assert.notEqual(await page.evaluate(()=>cloudPending()?.user),username);
   assert.deepEqual(await snapshot(),before);
   return;
  }
  await page.context().setOffline(false);
  await page.evaluate(async()=>{
   renderClock();await showCloudConflictPanel();
   const btn=$("cloud-conflict-confirm");
   if(btn.disabled)throw Error($("cloud-conflict-message").textContent);
   await btn.onclick();
  });
  assert.equal(await page.evaluate(()=>cloudPending()),null,await page.locator("#cloud-conflict-message").textContent());
  if(move){
   const before=(await (await fetch(url+"/api/state",{headers})).json()).payload.state;
   assert.equal(before.shiftEvents.length,1);
   const response=page.waitForResponse(r=>r.url()===url+"/api/state"&&r.request().method()==="PUT");
   await page.evaluate(()=>{
    $("move-origin").value="5";$("move-target").value="6";
    $("move-bed-form").requestSubmit();
   });
   const put=await response;
   assert.equal(put.status(),200,await put.text());
   await page.waitForFunction(()=>!SIASH_CLOUD.syncing&&SIASH_CLOUD.revision===3);
   assert.equal(await page.evaluate(()=>cloudPending()),null);
   await page.reload();
   const after=await page.evaluate(()=>S);
   assert.equal(after.beds[4].status,"Livre");
   assert.equal(after.beds[5].rn,"RN-05");
   assert.equal(after.beds[5].profile,"Intensivo");
   assert.deepEqual(after.profileHistory,before.profileHistory);
   assert.equal(after.bedMoves.length,1);
   assert.equal(after.bedMoves[0].recordedBy,username);
   assert.equal(after.shiftEvents.length,2);
   assert.deepEqual(after.shiftEvents[0],before.shiftEvents[0]);
   const event=after.shiftEvents[1];
   assert.equal(event.recordedBy,username);
   assert.equal(event.shiftId,shiftId);
   assert.ok(event.id&&event.recordedAt&&event.id!==after.shiftEvents[0].id);
   const remote=await (await fetch(url+"/api/state",{headers})).json();
   assert.equal(remote.revision,3);
   assert.deepEqual(remote.payload.state.shiftEvents,after.shiftEvents);
   assert.deepEqual(remote.payload.state.bedMoves,after.bedMoves);
   return;
  }
  await page.reload();
  const saved=await page.evaluate(()=>S);
  assert.equal(saved.beds[4].profile,"Intensivo");
  assert.equal(saved.shiftEvents[0].shiftId,shiftId);
  assert.equal(saved.shiftEvents[0].recordedBy,username);
  assert.ok(saved.shiftEvents[0].id&&saved.shiftEvents[0].recordedAt);
  assert.equal(saved.profileHistory[0].recordedBy,username);
  const remote=await (await fetch(url+"/api/state",{headers})).json();
  assert.equal(remote.revision,2);
  assert.deepEqual(remote.payload.state.shiftEvents,saved.shiftEvents);
 }finally{await browser?.close();child.kill();await db.end()}
});
