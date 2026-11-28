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
  const local={...central,daily:[...central.daily.filter(row=>row.date!==centralDate),{date:localDate,internados:7}]};
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  await page.route("**/api/docs/**",route=>route.abort());
  await page.goto(url,{waitUntil:"domcontentloaded"});
  await page.evaluate(async({user,token,local})=>{
   SESSION={authenticated:true,user,role:"operational"};
   SIASH_CLOUD.token=token;
   localStorage.setItem(SIASH_PENDING_KEY,JSON.stringify({user,state:local}));
   await cloudLoadAfterLogin();
  },{user,token,local});
  const confirm=page.locator("#cloud-conflict-confirm");
  const record=page.locator("#cloud-conflict-resolutions label").filter({hasText:localDate});
  await record.locator("select").selectOption("local",{timeout:10000});
  assert.equal(await confirm.isEnabled(),true);
  let puts=0;
  await page.route("**/api/state",async route=>{
   if(route.request().method()!=="PUT")return route.continue();
   puts++;
   const response=await route.fetch();
   assert.equal(response.status(),200);
   await route.abort();
  });
  await confirm.click();
  await page.waitForFunction(()=>document.querySelector("#cloud-conflict-message").textContent.includes("Conciliação não confirmada"),null,{timeout:10000});
  assert.equal(await page.evaluate(()=>cloudPending().user),user);
  assert.equal(Number((await db.query(stateQuery)).rows[0].revision),Number(before.revision)+1);
  await page.locator("#cloud-conflict-refresh").click();
  await confirm.click();
  await page.waitForFunction(()=>document.querySelector("#cloud-conflict-panel").hidden,null,{timeout:10000})
   .catch(async error=>{throw Error(await page.locator("#cloud-conflict-message").innerText(),{cause:error});});
  assert.equal(puts,1);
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
