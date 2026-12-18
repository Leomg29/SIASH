"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {setTimeout:delay}=require("node:timers/promises");
const isolated=process.env.SIASH_ISOLATED_CI==="1";
test("Chromium: enfermeiro solicita, preserva formulário em 409, supervisor independente decide e auditoria aparece",{skip:!isolated,timeout:120000},async()=>{
 const {Pool}=require("pg"),{chromium}=require("playwright"),bcrypt=require("bcryptjs");
 const db=new Pool({connectionString:process.env.DATABASE_URL,ssl:false});
 const port=18794,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"siash-late-census-browser-secret-32"},stdio:["ignore","pipe","pipe"]});
 let output="";child.stdout.on("data",d=>output+=d);child.stderr.on("data",d=>output+=d);
 let browser;
 try{
  for(let i=0;i<150;i++){try{if((await fetch(url+"/api/health")).ok)break}catch{}if(child.exitCode!==null)throw Error(output);if(i===149)throw Error(output);await delay(100)}
  const prefix="lateui_"+Date.now(),nurse=prefix+"_n",supervisor=prefix+"_s",password="LateBrowser!2026";
  for(const [user,role] of [[nurse,"operational"],[supervisor,"owner"]])await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,$3)",[user,await bcrypt.hash(password,4),role]);
  async function token(user){const r=await fetch(url+"/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:user,password})});assert.equal(r.status,200);return (await r.json()).token}
  const nurseToken=await token(nurse),superToken=await token(supervisor);
  await db.query("INSERT INTO siash_state(id,payload,revision) VALUES(1,$1,1) ON CONFLICT(id) DO NOTHING",[{state:{daily:[],beds:[],movements:[],bedMoves:[],profileHistory:[],picc:[],piccEvents:[],pipa:[],docs:[],pending:[],events:[],checklist:[],care:{}},security:{}}]);
  const state=await db.query("SELECT revision FROM siash_state WHERE id=1");const revision=Number(state.rows[0].revision);
  const referenceDate=new Date(Date.now()-160*86400000).toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
  browser=await chromium.launch({headless:true});
  async function open(user,role,authToken){
   const page=await browser.newPage();
   await page.goto(url,{waitUntil:"domcontentloaded"});
   await page.evaluate(({user,role,authToken,revision,referenceDate})=>{
    document.querySelector("#app-view")?.classList.remove("hidden");
    document.querySelector("#view-lancamento")?.classList.remove("hidden");
    SESSION={authenticated:true,user,role};
    SIASH_CLOUD.token=authToken;SIASH_CLOUD.revision=revision;
    lateCensusSetStatus({attention:"overdue",referenceDate});
   },{user,role,authToken,revision,referenceDate});
   return page;
  }
  const nursePage=await open(nurse,"operational",nurseToken);
  assert.equal(await nursePage.locator("#census-late-open").isVisible(),false);
  assert.equal(await nursePage.locator("#census-close").isVisible(),true);
  assert.equal(await nursePage.locator("#census-close").isEnabled(),true);
  assert.equal(await nursePage.locator("#d-internados").isEnabled(),true);
  // Exercise retained historical controls in the isolated fixture only; production keeps them hidden.
  await nursePage.evaluate(()=>document.querySelector("#census-late-section").classList.remove("hidden"));
  await nursePage.locator("#census-late-open").click();
  await nursePage.locator("#census-late-date").fill(referenceDate);
  await nursePage.locator("#census-late-count").fill("4");
  await nursePage.locator("#census-late-justification").fill("Intercorrência assistencial no plantão noturno");
  await nursePage.locator("#census-late-evidence").fill("Registros do plantão e mapa de leitos");
  await nursePage.evaluate(revision=>{SIASH_CLOUD.revision=revision+1},revision);
  await nursePage.locator("#census-late-submit").click();
  await nursePage.waitForFunction(()=>document.querySelector("#census-late-form-status")?.textContent?.includes("409"),null,{timeout:10000});
  assert.equal(await nursePage.locator("#census-late-justification").inputValue(),"Intercorrência assistencial no plantão noturno");
  assert.equal(await nursePage.locator("#census-late-evidence").inputValue(),"Registros do plantão e mapa de leitos");
  await nursePage.evaluate(revision=>{SIASH_CLOUD.revision=revision},revision);
  await nursePage.locator("#census-late-submit").click();
  await nursePage.waitForFunction(()=>document.querySelector("#census-late-form-status")?.textContent?.includes("Protocolo:"),null,{timeout:10000});
  const requests=await db.query("SELECT protocol FROM siash_census_late_requests WHERE reference_date=$1",[referenceDate]);
  assert.equal(requests.rows.length,1);const protocol=requests.rows[0].protocol;
  await nursePage.evaluate(()=>lateCensusLoadRequests());
  await nursePage.waitForFunction(()=>document.querySelector("#census-late-requests")?.textContent?.includes("Autoaprovação proibida"),null,{timeout:10000});
  assert.equal(await nursePage.locator("#census-late-requests button").filter({hasText:"Analisar solicitação"}).count(),0);
  const supervisorPage=await open(supervisor,"owner",superToken);
  assert.equal(await supervisorPage.locator("#census-late-section").isVisible(),false);
  await supervisorPage.evaluate(()=>{document.querySelector("#census-late-section").classList.remove("hidden");return lateCensusLoadRequests()});
  await supervisorPage.locator("#census-late-requests button").filter({hasText:"Analisar solicitação"}).first().click();
  await supervisorPage.locator("#census-late-review-reason").fill("Evidências verificadas por supervisor independente");
  await supervisorPage.locator("#census-late-approve").click();
  await supervisorPage.waitForFunction(()=>document.querySelector("#census-late-events")?.textContent?.includes("regularizacao_aprovada"),null,{timeout:10000});
  assert.match(await supervisorPage.locator("#census-late-events").innerText(),/Tardio \/ Regularização/);
  const events=await db.query("SELECT event_type FROM siash_census_late_events WHERE protocol=$1 ORDER BY id",[protocol]);
  assert.equal(events.rows.at(-1).event_type,"regularizacao_aprovada");
 }finally{await browser?.close();child.kill("SIGTERM");await db.end()}
});

test("Chromium: recupera lançamento legado individual sem substituir o censo central",{skip:!isolated,timeout:120000},async()=>{
 const {Pool}=require("pg"),{chromium}=require("playwright"),bcrypt=require("bcryptjs");
 assert.equal(new URL(process.env.DATABASE_URL).hostname,"127.0.0.1");
 assert.equal(new URL(process.env.DATABASE_URL).pathname,"/siash_ci");
 const db=new Pool({connectionString:process.env.DATABASE_URL,ssl:false});
 const port=18794,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"siash-legacy-draft-browser-secret-32"},stdio:["ignore","pipe","pipe"]});
 let browser;
 let output="";child.stdout.on("data",d=>output+=d);child.stderr.on("data",d=>output+=d);
 try{
  for(let attempt=0;attempt<150;attempt++){
   try{if((await fetch(url+"/api/health")).ok)break}catch{}
   if(child.exitCode!==null||attempt===149)throw Error(output);
   await delay(100);
  }
  const user="legacy_draft_"+Date.now(),password="LegacyBrowser!2026";
  await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[user,await bcrypt.hash(password,4)]);
  const login=await fetch(url+"/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:user,password})});
  assert.equal(login.status,200);const {token}=await login.json();
  const stateQuery="SELECT payload,revision FROM siash_state WHERE id=1";
  let before=(await db.query(stateQuery)).rows[0];
  if(!before){
   const initialized=await fetch(url+"/api/state/init",{method:"PUT",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({payload:{state:{daily:[]}}})});
   assert.ok(initialized.ok);
   before=(await db.query(stateQuery)).rows[0];
  }
  const centralDate="2020-01-26",localDate="2020-01-25";
  // Seed only synthetic data in the workflow's disposable database.
  const central={...before.payload.state,daily:[...before.payload.state.daily.filter(row=>row.date!==centralDate&&row.date!==localDate),{date:centralDate,internados:9}]};
  await db.query("UPDATE siash_state SET payload=$1 WHERE id=1",[{...before.payload,state:central}]);
  const local={...central,reviewOnly:{note:"Divergência sintética sem identidade"},daily:[...central.daily.filter(row=>row.date!==centralDate),{date:localDate,internados:7}]};
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  await page.route("**/api/docs/**",route=>route.abort());
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.evaluate(async({user,token,local})=>{
   SESSION={authenticated:true,user,role:"operational"};
   SIASH_CLOUD.token=token;
   document.getElementById("app-view").classList.remove("hidden");
   localStorage.setItem(SIASH_PENDING_KEY,JSON.stringify({user,state:local}));
   await cloudLoadAfterLogin();
  },{user,token,local});
  await page.locator("#cloud-review").click();
  const confirm=page.locator("#cloud-conflict-confirm");
  const record=page.locator("#cloud-conflict-resolutions label").filter({hasText:localDate});
  await record.locator("select").selectOption("local",{timeout:10000});
  assert.equal(await confirm.isEnabled(),true);
  let puts=0;
  await page.route("**/api/state",async route=>{
   if(route.request().method()!=="PUT")return route.continue();
   puts++;
   if(puts===1)return route.abort("timedout");
   const response=await route.fetch();
   assert.equal(response.status(),200);
   await route.abort();
  });
  await confirm.click();
  await page.waitForFunction(()=>document.querySelector("#cloud-conflict-message").textContent.includes("Conciliação não confirmada"),null,{timeout:10000});
  assert.equal(await page.evaluate(()=>cloudPending().user),user);
  assert.equal(Number((await db.query(stateQuery)).rows[0].revision),Number(before.revision));
  await page.locator("#cloud-conflict-refresh").click();
  await record.locator("select").selectOption("local");
  await confirm.click();
  await page.waitForFunction(()=>document.querySelector("#cloud-conflict-message").textContent.includes("Conciliação não confirmada"),null,{timeout:10000});
  assert.equal(await page.evaluate(()=>cloudPending().user),user);
  assert.equal(Number((await db.query(stateQuery)).rows[0].revision),Number(before.revision)+1);
  await page.locator("#cloud-conflict-refresh").click();
  const pendingReview=page.locator("#cloud-conflict-resolutions label").filter({hasText:"reviewOnly"}).locator("select");
  await pendingReview.waitFor();
  assert.equal(await confirm.isEnabled(),false);
  assert.equal(await page.evaluate(()=>cloudPending().state.reviewOnly.note),"Divergência sintética sem identidade");
  await pendingReview.selectOption("server");
  await confirm.click();
  await page.waitForFunction(()=>document.querySelector("#cloud-conflict-panel").hidden,null,{timeout:10000})
   .catch(async error=>{throw Error(await page.locator("#cloud-conflict-message").innerText(),{cause:error});});
  assert.equal(puts,2);
  const saved=(await db.query(stateQuery)).rows[0];
  assert.equal(Number(saved.revision),Number(before.revision)+1);
  assert.equal(saved.payload.state.daily.find(row=>row.date===centralDate).internados,9);
  assert.equal(saved.payload.state.daily.find(row=>row.date===localDate).internados,7);
  assert.equal(await page.evaluate(()=>cloudPending()),null);
  const audit=await db.query("SELECT payload,reason FROM siash_state_history WHERE saved_by=$1 AND reason LIKE $2",[user,'%"legacy-daily-recovery"%']);
  assert.equal(audit.rows.length,1);
  assert.deepEqual(JSON.parse(audit.rows[0].reason),{action:"legacy-daily-recovery",baseRevision:Number(before.revision),recoveredDates:[localDate]});
  assert.deepEqual(audit.rows[0].payload.state,central);
  const rejected=await fetch(url+"/api/state",{method:"PUT",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
   body:JSON.stringify({payload:{...saved.payload,state:{...saved.payload.state,daily:[{date:localDate,internados:3}]}},base_revision:Number(saved.revision),recovery:"legacy-daily"})});
  assert.equal(rejected.status,422);
  assert.equal((await rejected.json()).error,"LEGACY_DRAFT_RECOVERY_INVALID");
  assert.deepEqual((await db.query(stateQuery)).rows[0],saved);
 }finally{
  await browser?.close();
  if(child.exitCode===null){const exited=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await exited;}
  await db.end();
 }
});

test("Chromium: primeira conferência tardia registra 7 à meia-noite com 9 leitos ocupados",{skip:!isolated,timeout:120000},async(t)=>{
 assert.equal(process.env.DATABASE_URL,"postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci");
 const {Pool}=require("pg"),{chromium}=require("playwright"),bcrypt=require("bcryptjs");
 const db=new Pool({connectionString:process.env.DATABASE_URL,ssl:false});
 const port=18794,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"siash-historical-census-browser-secret"},stdio:["ignore","pipe","pipe"]});
 let output="",browser;
 child.stdout.on("data",chunk=>output+=chunk);
 child.stderr.on("data",chunk=>output+=chunk);
 try{
  for(let i=0;i<150;i++){
   try{if((await fetch(url+"/api/health")).ok)break}catch{}
   if(child.exitCode!==null||i===149)throw Error(output);
   await delay(100);
  }
  const password="CensusSynthetic!2026",nurse="census_n_"+Date.now(),reader="census_r_"+Date.now();
  for(const user of [nurse,reader])await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[user,await bcrypt.hash(password,4)]);
  async function authenticate(user){
   const response=await fetch(url+"/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username:user,password})});
   assert.equal(response.status,200);
   return (await response.json()).token;
  }
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  const messages=[];
  page.on("dialog",dialog=>{messages.push(dialog.message());return dialog.accept();});
  await page.route("**/api/docs/**",route=>route.abort());
  await page.goto(url,{waitUntil:"domcontentloaded"});
  const reference="2020-04-12",zeroDate="2020-04-11",capacityDate="2020-04-13";
  const midnight=new Date("2020-04-13T03:00:00Z");
  const initial=await page.evaluate(()=>S);
  const admissions=Array.from({length:9},(_,i)=>({
   id:"synthetic-admission-"+i,rn:"SYN-"+i,bed:i+1,type:"Admissão",
   recordedAt:new Date(midnight.getTime()+(i<7?-3600000:3600000)).toISOString()
  }));
  assert.equal(admissions.filter(event=>new Date(event.recordedAt)<midnight).length,7);
  const internalTransfer={id:"synthetic-internal-transfer",type:"Transferência interna",origin:1,target:10,
   rn:admissions[0].rn,recordedAt:new Date(midnight.getTime()+7200000).toISOString()};
  initial.picc=[{when:"28/02/2024 10:00",status:"Ativo",bed:"1",vein:"Basílica"}];
  initial.pipa=[{month:"2024-02",city:"Ibiaí",qty:2,note:"Sintético",updated:"2024"}];
  initial.movements=[...admissions,internalTransfer];
  initial.beds=initial.beds.map((bed,i)=>{
   const occupant=i===9?admissions[0]:i>0?admissions[i]:null;
   return occupant?{...bed,status:"Ocupado",rn:occupant.rn}:bed;
  });
  const currentDate=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo"}).format(new Date());
  initial.daily=[{date:zeroDate,internados:0,admissoes:0},{date:reference,internados:7,admissoes:7},
   {date:capacityDate,internados:11,admissoes:2},{date:currentDate,internados:9,admissoes:0}];
  const stateQuery="SELECT payload,revision FROM siash_state WHERE id=1";
  const seeded=await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload RETURNING revision",[{state:initial}]);
  const revision=Number(seeded.rows[0].revision);
  async function showDaily(tab,user,token){
   await tab.evaluate(async({user,token})=>{
    SESSION={authenticated:true,user,role:"operational"};
    SIASH_CLOUD.token=token;
    await cloudLoadAfterLogin();
    document.getElementById("app-view").classList.remove("hidden");
    document.getElementById("view-lancamento").classList.remove("hidden");
   },{user,token});
  }
  await showDaily(page,nurse,await authenticate(nurse));
  const selectDate=async(tab,date)=>{await tab.locator("#d-date").fill(date);await tab.locator("#d-date").dispatchEvent("change");};
  await selectDate(page,capacityDate);
  await page.locator("#census-closer").fill("Enfermeiro sintético");
  await page.locator("#census-close").click();
  assert.ok(messages.some(message=>message.includes("capacidade de leitos")));
  assert.equal(Number((await db.query(stateQuery)).rows[0].revision),revision);
  await selectDate(page,currentDate);
  await page.locator("#census-close").click();
  assert.ok(messages.some(message=>message.includes("datas encerradas")));
  assert.equal(Number((await db.query(stateQuery)).rows[0].revision),revision);
  await selectDate(page,reference);
  assert.equal(await page.locator("#d-internados").inputValue(),"7");
  assert.equal(await page.locator("#census-beds-occupied").innerText(),"9");
  assert.match(await page.locator("#census-closure-status").innerText(),/Sem conferência/);
  const start=Date.now();
  const save=page.waitForResponse(response=>response.url()===url+"/api/state"&&response.request().method()==="PUT");
  await page.locator("#census-close").click();
  const receipt=await save;assert.equal(receipt.status(),200,await receipt.text());
  const persisted=(await db.query(stateQuery)).rows[0];
  const historical=persisted.payload.state.daily.find(row=>row.date===reference);
  assert.equal(Number(persisted.revision),revision+1);
  assert.equal(historical.internados,7);
  assert.equal(historical.censusConference.count,7);
  assert.equal(historical.censusConference.referenceDate,reference);
  assert.equal(historical.censusConference.registeredBy,nurse);
  assert.equal(historical.censusConference.bedOccupancyAtRegistration,9);
  assert.ok(Date.parse(historical.censusConference.registeredAt)>=start);
  assert.deepEqual(persisted.payload.state.movements,[...admissions,internalTransfer]);
  await page.reload({waitUntil:"domcontentloaded"});
  await showDaily(page,nurse,await authenticate(nurse));
  await selectDate(page,reference);
  assert.match(await page.locator("#census-closure-status").innerText(),/7 RN/);
  const second=await browser.newPage();
  await second.route("**/api/docs/**",route=>route.abort());
  await second.goto(url,{waitUntil:"domcontentloaded"});
  await showDaily(second,reader,await authenticate(reader));
  await selectDate(second,reference);
  assert.equal(await second.locator("#d-internados").inputValue(),"7");
  assert.equal(await second.locator("#census-beds-occupied").innerText(),"9");
  assert.deepEqual(await second.evaluate(()=>{const {pd,adm,transf}=monthStats("2020-04");return {pd,adm,transf};}),{pd:7,adm:9,transf:0});
  await page.locator("#census-closer").fill("Enfermeiro sintético");
  await page.locator("#census-close").click();
  assert.ok(messages.some(message=>message.includes("Censo já confirmado")));
  assert.equal(Number((await db.query(stateQuery)).rows[0].revision),revision+1);
  await selectDate(page,zeroDate);
  assert.equal(await page.locator("#d-internados").inputValue(),"0");
  await page.locator("#census-closer").fill("Enfermeiro sintético");
  const zeroSave=page.waitForResponse(response=>response.url()===url+"/api/state"&&response.request().method()==="PUT");
  await page.locator("#census-close").click();
  assert.equal((await zeroSave).status(),200);
  assert.equal((await db.query(stateQuery)).rows[0].payload.state.daily.find(row=>row.date===zeroDate).censusConference.count,0);
  await t.test("quatro plantões sequenciais, rascunho por usuário e reinício do Chromium",async()=>{
   const fs=require("node:fs/promises");
   const profile=await fs.mkdtemp(require("node:path").join(require("node:os").tmpdir(),"siash-handoff-"));
   const users=[nurse,reader,"census_third_"+Date.now(),"census_fourth_"+Date.now()];
   for(const user of users.slice(2))await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[user,await bcrypt.hash(password,4)]);
   const authorize=(token)=>({authorization:"Bearer "+token,"content-type":"application/json"});
   const token=require("jsonwebtoken").sign({u:nurse,role:"operational"},"siash-historical-census-browser-secret",{expiresIn:-1});
   const expired=await fetch(url+"/api/state",{headers:authorize(token)});
   assert.equal(expired.status,401);
   const ownDate="2020-05-01",secondDate="2020-05-02";
   let context,tab;
   async function launch(){
    context=await chromium.launchPersistentContext(profile,{headless:true});
    await context.route("**/api/docs/**",route=>route.abort());
    tab=context.pages()[0];
    tab.on("dialog",dialog=>dialog.accept());
    await tab.goto(url,{waitUntil:"domcontentloaded"});
   }
   async function login(user){
    await tab.locator("#login-user").fill(user);
    await tab.locator("#login-pass").fill(password);
    await tab.locator("#login-btn").click();
    await tab.waitForFunction(()=>!document.getElementById("app-view").classList.contains("hidden"));
    assert.equal(await tab.locator("#logged-user").textContent(),user);
   }
   async function logout(){
    await tab.locator("#logout-btn").click();
    await tab.waitForFunction(()=>!document.getElementById("login-view").classList.contains("hidden"));
   }
   try{
    await launch();
    await login(users[0]);
    await tab.evaluate(({user,date})=>{
     S.daily.push({date,internados:2,admissoes:0});
     localStorage.setItem(SIASH_PENDING_KEY,JSON.stringify({user,state:S}));
     SIASH_CLOUD.conflict=true;
    },{user:users[0],date:ownDate});
    await logout();
    await login(users[1]);
    assert.equal(await tab.evaluate(date=>S.daily.some(row=>row.date===date),ownDate),false);
    assert.equal(await tab.evaluate(()=>cloudPending()),null);
    const independent=tab.waitForResponse(response=>response.url()===url+"/api/state"&&response.request().method()==="PUT");
    await tab.evaluate(date=>{S.daily.push({date,internados:3,admissoes:0});save();},secondDate);
    assert.equal((await independent).status(),200);
    await tab.waitForFunction(()=>!SIASH_CLOUD.syncing&&cloudPending()===null);
    await logout();
    for(const user of users.slice(2)){
     await login(user);
     assert.equal(await tab.evaluate(date=>S.daily.some(row=>row.date===date),ownDate),false);
     assert.equal(await tab.evaluate(()=>cloudPending()),null);
     await logout();
    }
    await context.close();context=null;
    await launch();
    await login(users[0]);
    await tab.locator("#cloud-review").click();
    const choice=tab.locator("#cloud-conflict-resolutions label").filter({hasText:ownDate}).locator("select");
    await choice.selectOption("local");
    await tab.locator("#cloud-conflict-confirm").click();
    await tab.waitForFunction(()=>document.getElementById("cloud-conflict-panel").hidden);
    const recovered=(await db.query(stateQuery)).rows[0].payload.state.daily;
    assert.equal(recovered.find(row=>row.date===ownDate).internados,2);
    assert.equal(recovered.find(row=>row.date===secondDate).internados,3);
    // Actual backend handoff while the original author is offline.
    const crypto=require("node:crypto"),shiftA=crypto.randomUUID(),shiftB=crypto.randomUUID();
    const read=async()=> (await db.query(stateQuery)).rows[0];
    const put=async(row,state,actor)=>fetch(url+"/api/state",{method:"PUT",headers:authorize(await authenticate(actor)),body:JSON.stringify({payload:{...row.payload,state},base_revision:Number(row.revision)})});
    let row=await read();
    const initial={...row.payload.state,shiftId:shiftA,shiftClosed:false};
    assert.equal((await put(row,initial,users[0])).status,200);
    await tab.reload({waitUntil:"domcontentloaded"});
    await login(users[0]);
    await tab.waitForFunction(id=>S.shiftId===id,shiftA);
    await context.setOffline(true);
    await tab.waitForFunction(()=>!navigator.onLine);
    const partial=await tab.evaluate(()=>{
     const untouched=structuredClone(S);
     for(const text of ["Primeiro sintético","Segundo sintético"]){
      const event={type:"Comunicação",text};
      S.events.push(event);shiftAudit("event",event);
     }
     if(!preserveCloudDraft("offline"))throw Error("Versão parcial indisponível");
     const copy=cloudPending().state;
     S=untouched;
     return copy;
    });
    await tab.waitForFunction(()=>Date.now()>Date.parse(cloudPending().updatedAt));
    const original=await tab.evaluate(()=>{
     const event={type:"Registro assistencial sintético offline",text:"Continuidade de plantão"};
     S.events.push(event);shiftAudit("event",event);
     SIASH_CLOUD.editGeneration++;
     if(!preserveCloudDraft("offline"))throw Error("Rascunho não preservado");
     SIASH_CLOUD.conflict=true;
     return cloudPending().state;
    });
    row=await read();
    const s=row.payload.state;
    const closed={...s,shiftClosed:true,shiftHistory:[...(s.shiftHistory||[]),{shiftId:shiftA,startedAt:s.shiftStarted,closedAt:"Aguardando servidor",events:s.events||[],checklist:s.checklist||[],care:s.care||{}}]};
    assert.equal((await put(row,closed,users[1])).status,200);
    row=await read();
    const opened={...row.payload.state,shiftId:shiftB,shiftClosed:false,shiftStarted:new Date().toISOString(),events:[]};
    assert.equal((await put(row,opened,users[1])).status,200);
    const afterHandoff=await read();
    await context.setOffline(false);
    await tab.waitForFunction(()=>navigator.onLine);
    assert.deepEqual(await tab.evaluate(()=>cloudPending().state),original);
    assert.deepEqual(await read(),afterHandoff);
    await context.close();context=null;
    await launch();
    await login(users[1]);
    assert.equal(await tab.evaluate(()=>cloudPending()),null);
    assert.equal(await tab.evaluate(()=>S.shiftId),shiftB);
    await logout();
    await login(users[0]);
    await tab.locator("#cloud-review").click();
    await tab.waitForFunction(()=>document.getElementById("cloud-conflict-message").textContent.includes("Conciliação de plantão bloqueada"));
    assert.equal(await tab.locator("#cloud-conflict-confirm").isEnabled(),false);
    assert.deepEqual(await tab.evaluate(()=>cloudPending().state),original);
    assert.deepEqual(await read(),afterHandoff);
    // Two authenticated sessions compete for the same revision. Exactly one closure wins.
    const otherModules=state=>{
     const {shiftId,shiftHistory,shiftClosed,shiftStarted,events,...rest}=state;
     return rest;
    };
    let current=afterHandoff;
    const ids=[shiftA,shiftB,crypto.randomUUID(),crypto.randomUUID()];
    for(let i=1;i<3;i++){
     const active=current.payload.state;
     const snapshot={shiftId:active.shiftId,startedAt:active.shiftStarted,events:active.events,
      checklist:active.checklist||[],care:active.care||{}};
     const closing={...active,shiftClosed:true,shiftHistory:[...active.shiftHistory,snapshot]};
     const results=await Promise.all([put(current,closing,users[i]),put(current,closing,users[i+1])]);
     assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
     const conflict=await results.find(r=>r.status===409).json();
     assert.equal(conflict.conflict,true);
     const closedRow=await read();
     assert.equal(Number(closedRow.revision),Number(current.revision)+1);
     assert.equal(conflict.current_revision,Number(closedRow.revision));
     assert.equal(closedRow.payload.state.shiftHistory.at(-1).recordedBy,users[i+results.findIndex(r=>r.status===200)]);
     const opening={...closedRow.payload.state,shiftId:ids[i+1],shiftClosed:false,events:[],shiftStarted:new Date().toISOString()};
     assert.equal((await put(closedRow,opening,users[i+1])).status,200);
     current=await read();
     assert.equal(current.payload.state.shiftId,ids[i+1]);
     assert.deepEqual(current.payload.state.shiftHistory.slice(-i-1).map(h=>h.shiftId),ids.slice(0,i+1));
     assert.deepEqual(otherModules(current.payload.state),otherModules(initial));
     assert.deepEqual(current.payload.state.events,[]);
     assert.deepEqual(await tab.evaluate(()=>cloudPending().state),original);
    }

    // Lose a real committed response on shift D, then retry with the same base.
    // The offline draft from A remains in the original author's browser.
    const fourth=await browser.newPage();
    try{
     await fourth.goto(url,{waitUntil:"domcontentloaded"});
     const headers=authorize(await authenticate(users[3]));
     const state=structuredClone(current.payload.state);
     const entry={text:"Confirmação sintética D"};
     state.events.push(entry);
     state.shiftEvents=[...(state.shiftEvents||[]),{...entry,shiftId:ids[3]}];
     const body=JSON.stringify({payload:{...current.payload,state},base_revision:Number(current.revision)});
     let committed;
     await fourth.route("**/api/state?lost=1",async route=>{
      const response=await route.fetch();
      committed=response.status();
      await route.abort("connectionreset");
     });
     const lost=await fourth.evaluate(async({headers,body})=>{
      try{await fetch("/api/state?lost=1",{method:"PUT",headers,body});return false}
      catch(error){return error.name==="TypeError"}
     },{headers,body});
     assert.equal(lost,true);
     assert.equal(committed,200);
     const confirmed=await read();
     assert.equal(Number(confirmed.revision),Number(current.revision)+1);
     assert.deepEqual(confirmed.payload.state.events,[entry]);
     assert.equal(confirmed.payload.state.shiftEvents.at(-1).recordedBy,users[3]);
     assert.equal((await put(current,state,users[3])).status,409);
     assert.deepEqual(await read(),confirmed);
     assert.deepEqual(confirmed.payload.state.shiftHistory,current.payload.state.shiftHistory);
     for(const key of ["picc","pipa","daily","movements","beds"])
      assert.deepEqual(confirmed.payload.state[key],initial[key]);
     assert.deepEqual(await tab.evaluate(()=>cloudPending().state),original);
    }finally{await fourth.close()}
    const stable=await read();
    const pendingState=()=>tab.evaluate(()=>cloudPending()?.state);
    const submit=async item=>{
     await item.locator("textarea").fill("Recuperação após indisponibilidade sintética");
     const res=tab.waitForResponse(r=>r.url().endsWith("/api/shift-recoveries")&&r.request().method()==="POST");
     await item.getByText("Solicitar recuperação tardia",{exact:true}).click();
     const response=await res;
     assert.equal(response.status(),201,await response.text());
     return response.json();
    };
    const firstItem=tab.locator("#late-author article").first();
    const backup=tab.locator("#late-author details");
    await backup.locator("summary").click();
    const passphrase="Teste-local-protegido";
    for(const field of await backup.locator("input").all())await field.fill(passphrase);
    const received=tab.waitForEvent("download");
    await backup.locator("button").click();
    const download=await received;
    const envelope=JSON.parse(await fs.readFile(await download.path(),"utf8"));
    const key=crypto.pbkdf2Sync(passphrase,Buffer.from(envelope.kdf.salt),envelope.kdf.iterations,32,"sha256");
    const aes=crypto.createDecipheriv("aes-256-gcm",key,Buffer.from(envelope.iv));
    const ciphertext=Buffer.from(envelope.ciphertext);
    aes.setAuthTag(ciphertext.subarray(-16));
    assert.deepEqual(JSON.parse(Buffer.concat([aes.update(ciphertext.subarray(0,-16)),aes.final()]).toString()).state,original);
    await download.delete();
    const submitted=await submit(firstItem);
    assert.equal(submitted.shift_id,shiftA);
    assert.equal(submitted.status,"pending");
    assert.deepEqual(await pendingState(),original);
    t.diagnostic("D01–D07 D15 D17 offline, encerramento, abertura, reconexão, reinício, autor, solicitação, isolamento e quatro plantões");
    const manager=await browser.newPage();
    async function openAs(p,user){
     p.on("dialog",d=>d.accept());
     await p.route("**/api/docs/**",r=>r.abort());
     await p.goto(url,{waitUntil:"domcontentloaded"});
     await p.fill("#login-user",user);await p.fill("#login-pass",password);
     await p.click("#login-btn");await p.waitForSelector("#app-view:not(.hidden)");
    }
    await db.query("UPDATE siash_users SET role='clinical_supervisor' WHERE username=$1",[users[2]]);
    await openAs(manager,users[2]);
    const recoveryButton=manager.locator("#late-open");
    assert.equal(await recoveryButton.innerText(),"Recuperar registros pendentes");
    await recoveryButton.hover();
    const restingBox=await recoveryButton.boundingBox();
    const shadow=()=>recoveryButton.evaluate(el=>getComputedStyle(el).boxShadow);
    const restingShadow=await shadow();
    await manager.mouse.down();
    const pressedShadow=await shadow();
    assert.match(pressedShadow,/inset/);
    assert.notEqual(pressedShadow,restingShadow);
    assert.deepEqual(await recoveryButton.boundingBox(),restingBox);
    await manager.mouse.move(1,1);
    await manager.mouse.up();
    await manager.waitForFunction(expected=>getComputedStyle(document.querySelector("#late-open")).boxShadow===expected,restingShadow);
    assert.equal(await manager.locator("#late-panel").isVisible(),false);
    await manager.click("#late-open");
    assert.equal(await manager.locator("#late-help").isVisible(),true);
    const card=id=>manager.locator("#late-list article").filter({hasText:id});
    const item=card(submitted.protocol);
    await item.waitFor();
    assert.ok((await item.innerText()).includes(submitted.digest));
    assert.ok((await item.innerText()).includes(submitted.original.text));
    await item.locator("textarea").fill("Conferência de registro sintético");
    let decision;
    await manager.route("**/shift-recoveries/*/decision",async route=>{
     const response=await route.fetch();
     decision=await response.json();
     await route.abort("connectionreset");
    },{times:1});
    await item.getByText("Aprovar e efetivar",{exact:true}).click();
    await item.getByText(/Sem confirmação/).waitFor();
    assert.ok(decision.supplement_id);
    assert.deepEqual(await pendingState(),original);
    await manager.click("#late-refresh");
    await card(submitted.protocol).getByText(/Aprovada e efetivada/).waitFor();
    const saved=await db.query("SELECT * FROM siash_shift_decisions WHERE protocol=$1",[submitted.protocol]);
    assert.equal(saved.rowCount,1);assert.equal(saved.rows[0].supplement_id,decision.supplement_id);
    assert.equal(saved.rows[0].reviewer,users[2]);
    t.diagnostic("D08 D09 D14 decisão persistida apesar de resposta interrompida");
    await tab.click("#cloud-conflict-refresh");
    const archive=p=>p.locator("#late-author button").filter({hasText:"Confirmar recuperação"});
    await tab.locator("#late-author").getByText(/Aprovada e efetivada/).waitFor();
    assert.ok((await tab.locator("#late-author").innerText()).includes(decision.supplement_id));
    assert.equal(await archive(tab).count(),1,await tab.evaluate(()=>{
     const p=cloudPending();return JSON.stringify(Object.keys(p.state).filter(k=>!cloudStatesEqual(p.state[k],p.baseState[k])));
    }));
    await tab.evaluate(()=>Object.defineProperty(navigator,"locks",{configurable:true,value:undefined})&&true);
    await archive(tab).click();
    await tab.locator("#late-author").getByText(/Web Locks indisponível/).waitFor();
    assert.deepEqual(await pendingState(),original);
    await tab.evaluate(()=>delete navigator.locks);
    const twin=await context.newPage();
    await openAs(twin,users[0]);
    await twin.click("#cloud-review");await archive(twin).waitFor();
    await Promise.all([archive(tab).click(),archive(twin).click()]);
    await tab.waitForFunction(()=>cloudDraftEntries().length===1);
    assert.deepEqual(await pendingState(),partial);
    assert.deepEqual(await twin.evaluate(()=>cloudPending()?.state),partial);
    await twin.close();
    t.diagnostic("D10 D11 D16 D18 confirmação, Web Locks, duas abas e retenção da outra versão");
    if(await tab.locator("#cloud-conflict-panel").isVisible())await tab.click("#cloud-conflict-close");
    await tab.click("#cloud-review");
    const partialRequest=await submit(firstItem);
    await manager.click("#late-refresh");
    const partialCard=card(partialRequest.protocol);
    await partialCard.locator("textarea").fill("Aprovação parcial sintética");
    await partialCard.getByText("Aprovar e efetivar",{exact:true}).click();
    await partialCard.getByText(/Aprovada e efetivada/).waitFor();
    await tab.click("#cloud-conflict-refresh");
    await firstItem.getByText(/Aprovada e efetivada/).waitFor();
    assert.equal(await archive(tab).count(),0);
    assert.deepEqual(await pendingState(),partial);
    const rejected=await submit(tab.locator("#late-author article").nth(1));
    await manager.click("#late-refresh");
    const rejectCard=card(rejected.protocol);
    await rejectCard.locator("textarea").fill("Rejeição fundamentada sintética");
    await rejectCard.getByText("Rejeitar",{exact:true}).click();
    await rejectCard.getByText(/Rejeitada/).waitFor();
    await tab.click("#cloud-conflict-refresh");
    await tab.locator("#late-author h4").filter({hasText:"Rejeitada"}).waitFor();
    assert.deepEqual(await pendingState(),partial);
    assert.equal(await archive(tab).count(),0);
    assert.deepEqual(await read(),stable);
    t.diagnostic("D12 D13 E09 rejeição e aprovação parcial mantêm rascunho e estado central");
    await manager.close();
   }finally{
    await context?.close();
    await fs.rm(profile,{recursive:true,force:true});
   }
  });
 }finally{
  await browser?.close();
  if(child.exitCode===null){const exited=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await exited;}
  await db.end();
 }
});
