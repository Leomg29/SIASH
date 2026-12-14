const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createExclusiveWebLocks} = require('./helpers/web-locks.cjs');

// Testes da lógica real do início de app.js em sandbox sem rede e sem banco.
const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const end = source.indexOf('async function uploadDocCloud(');
assert.ok(end > 0, 'Bloco cloud não encontrado');
const cloudSource = source.slice(0, end);
function harness({responses=[],initialPending=null}={}){
  const data = new Map();
  if(initialPending)data.set('siash_cloud_pending_v1',JSON.stringify(initialPending));
  const storage={get length(){return data.size},key:index=>[...data.keys()][index]??null,getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
  const events=[], requests=[], timers=[], cancelled=new Set();
  const status={textContent:'',classList:{toggle(){}}};
  const context={
    location:{protocol:'https:'},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    localStorage:storage,document:{getElementById:id=>id==='cloud-status'?status:null},
    navigator:{onLine:true,locks:createExclusiveWebLocks()},window:{addEventListener:(...args)=>events.push(args)},
    console:{error(){}},alert:()=>{},Date,JSON,Number,Math,
    setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout:id=>{cancelled.add(id)},
    fetch:async(url,opts)=>{requests.push({url,opts});const next=responses.shift();if(next instanceof Error)throw next;if(!next)throw Error('Unexpected request');return {ok:next.status>=200&&next.status<300,status:next.status,json:async()=>next.body}}
  };
  vm.createContext(context);
  vm.runInContext(cloudSource,context);
  vm.runInContext('S={census:{test:1}}; SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"}; SIASH_CLOUD.token="token-ficticio"; SIASH_CLOUD.revision=1; normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({})',context);
  let timerHead=0;async function tick(){let fn;while(timers.length){const next=timers.shift();if(cancelled.has(++timerHead))continue;fn=next;break;}assert.ok(fn,'Nenhum timer agendado');await fn();await new Promise(resolve=>setImmediate(resolve));}
  return {context,data,requests,status,tick,eval:code=>vm.runInContext(code,context)};
}

const draft=(state={census:{test:1}},extra={})=>({user:"enfermeiro-teste",revision:1,state,...extra});
const remote=(state,revision=2)=>({status:200,body:{exists:true,revision,payload:{state}}});
test("reconexão com conflito confirma conteúdo sem PUT",async()=>{
 const h=harness({initialPending:draft(),responses:[remote({census:{test:1}})]});
 h.eval("SIASH_CLOUD.conflict=true");await h.eval("recoverCloudPending()");
 assert.equal(h.requests.length,1);assert.equal(h.requests[0].opts.method,undefined);assert.equal(h.data.has("siash_cloud_pending_v1"),false);
});
test("base comprovada permite envio após consulta",async()=>{
 const h=harness({initialPending:draft(undefined,{baseRevision:1,baseState:{census:{test:0}}}),responses:[remote({census:{test:0}},1),{status:200,body:{revision:2}}]});
 await h.eval("recoverCloudPending()");await h.tick();assert.equal(h.requests[1].opts.method,"PUT");
});
test("resposta incompleta não autoriza PUT",async()=>{
 const h=harness({initialPending:draft(),responses:[{status:200,body:{exists:true,revision:1}}]});
 await h.eval("recoverCloudPending()");assert.equal(h.requests.length,1);assert.ok(h.data.has("siash_cloud_pending_v1"));
});
test("perda de resposta com conteúdo idêntico",async()=>{
 const h=harness({responses:[Error("network"),remote({census:{test:1}})]});h.eval("scheduleCloudSave()");await h.tick();assert.equal(h.requests.length,2);assert.equal(h.data.has("siash_cloud_pending_v1"),false);
});
test("divergência sem base preservada",async()=>{
 const h=harness({initialPending:draft(),responses:[remote({census:{test:9}})]});await h.eval("recoverCloudPending()");assert.equal(h.eval("SIASH_CLOUD.conflict"),true);assert.ok(h.data.has("siash_cloud_pending_v1"));
});
test("falha de limpeza não declara sucesso",async()=>{
 const h=harness({initialPending:draft(),responses:[remote({census:{test:1}})]});h.context.localStorage.removeItem=()=>{};await h.eval("recoverCloudPending()");assert.ok(h.data.has("siash_cloud_pending_v1"));assert.match(h.status.textContent,/ERRO/);
});
test("resposta atrasada preserva edição",async()=>{
 const h=harness({initialPending:draft()});let release;h.context.fetch=()=>new Promise(r=>release=r);const p=h.eval("recoverCloudPending()");await h.eval("S.census.test=7;SIASH_CLOUD.editGeneration++;preserveCloudDraft('pending')");release({ok:true,json:async()=>remote({census:{test:1}}).body});await p;assert.equal(h.eval("cloudPending().state.census.test"),7);assert.equal(JSON.parse(h.data.get("siash_cloud_pending_v1")).state.census.test,1);
});
test("rascunho de outro profissional não é consultado",async()=>{
 const h=harness({initialPending:draft(undefined,{user:"outro"})});await h.eval("recoverCloudPending()");assert.equal(h.requests.length,0);assert.ok(h.data.has("siash_cloud_pending_v1"));
});

test("risco 1: Chromium real offline e online consulta antes de PUT",{timeout:60000},async()=>{
 const {chromium}=require("playwright"),http=require("node:http");
 const calls=[];let browser,context;
 const server=http.createServer((req,res)=>{
  if(req.url==="/api/state"){calls.push(req.method);res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(req.method==="GET"?remote({census:{test:0}},1).body:{revision:2}));return;}
  res.writeHead(200,{"Content-Type":"text/html"});res.end("<html><body></body></html>");
 });
 try{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch();context=await browser.newContext();const page=await context.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.addScriptTag({content:cloudSource});
  await page.evaluate(()=>{S={census:{test:1}};SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"};SIASH_CLOUD.token="synthetic";SIASH_CLOUD.revision=1;normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({});cloudSetBase({census:{test:0}});preserveCloudDraft("network");SIASH_CLOUD.conflict=true;});
  await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);
  assert.deepEqual(calls,[]);
  await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
  await page.waitForFunction(()=>cloudPending()===null);
  assert.deepEqual(calls,["GET","PUT"]);
 }finally{await context?.close();await browser?.close();await new Promise(resolve=>server.close(resolve));}
});
test("risco 2: outra aba altera rascunho durante consulta",async()=>{
 const h=harness({initialPending:draft()});let release;
 h.context.fetch=()=>new Promise(r=>release=r);
 const p=h.eval("recoverCloudPending()");
 const newer=JSON.stringify(draft({census:{test:99}}));h.data.set("siash_cloud_pending_v1",newer);
 release({ok:true,json:async()=>remote({census:{test:1}}).body});await p;
 assert.equal(h.data.get("siash_cloud_pending_v1"),newer);
});
test("risco 3: exceções de leitura gravação e remoção preservam cópia",async()=>{
 for(const operation of ["getItem","setItem","removeItem"]){
  const h=harness({initialPending:draft(),responses:[remote({census:{test:1}})]});
  h.context.localStorage[operation]=()=>{throw Error("storage unavailable")};
  await h.eval("recoverCloudPending()");
  assert.ok(h.data.has("siash_cloud_pending_v1"));assert.match(h.status.textContent,/ERRO/);
 }
});
test("risco 4: deadline de consulta sem PUT",async()=>{
 const h=harness({initialPending:draft()});
 h.context.window.setTimeout=h.context.setTimeout;
 h.context.fetch=()=>new Promise(()=>{});
 const p=h.eval("recoverCloudPending()");await h.tick();await p;
 assert.ok(h.data.has("siash_cloud_pending_v1"));assert.match(h.status.textContent,/SALVAMENTO INCERTO/);
});

test("sem Web Locks recusa remover e alerta o autor",async()=>{
 const h=harness({initialPending:draft(),responses:[remote({census:{test:1}})]});
 delete h.context.navigator.locks;
 await h.eval("recoverCloudPending()");
 assert.equal(h.data.has("siash_cloud_pending_v1"),true);
 assert.match(h.status.textContent,/ERRO/);
});
test("chave opaca não revela conteúdo clínico e mantém uma cópia",async()=>{
 const data={census:{test:1},clinicalMarker:"RN_TEST_SYNTHETIC"};
 const h=harness({initialPending:draft(data),responses:[remote(data)]});
 h.eval("S="+JSON.stringify(data));
 await h.eval("recoverCloudPending()");
 const keys=[...h.data.keys()].filter(k=>k.startsWith("siash_cloud_pending_v1:recovery:"));
 assert.equal(keys.length,1);
 assert.equal(keys[0].includes("RN_TEST_SYNTHETIC"),false);
 assert.equal(keys[0].includes("census"),false);
 assert.equal(JSON.parse(h.data.get(keys[0])).state.clinicalMarker,"RN_TEST_SYNTHETIC");
});
test("dois usuários no mesmo navegador preservam autoria",async()=>{
 const h=harness({initialPending:draft(undefined,{user:"profissional-a"})});
 h.eval('SESSION.user="profissional-b"');
 await h.eval("recoverCloudPending()");
 assert.equal(JSON.parse(h.data.get("siash_cloud_pending_v1")).user,"profissional-a");
 assert.equal(h.requests.length,0);
});
test("remoção seguida de falha de leitura não declara sucesso nem perde backup",async()=>{
 const h=harness({initialPending:draft(),responses:[remote({census:{test:1}})]});
 const read=h.context.localStorage.getItem,remove=h.context.localStorage.removeItem;
 let didRemove=false;
 h.context.localStorage.removeItem=k=>{remove(k);if(k==="siash_cloud_pending_v1")didRemove=true};
 h.context.localStorage.getItem=k=>{if(didRemove&&k==="siash_cloud_pending_v1")throw Error("read after deletion failed");return read(k)};
 await h.eval("recoverCloudPending()");
 assert.equal(didRemove,true);
 assert.ok([...h.data.keys()].some(k=>k.startsWith("siash_cloud_pending_v1:recovery:")));
 assert.doesNotMatch(h.status.textContent,/Sincronizado/);
});
test("persistência síncrona sem Web Locks mantém cada versão e bloqueia remoção",async()=>{
 const h=harness({responses:[remote({census:{test:2}})]});
 delete h.context.navigator.locks;
 assert.equal(h.eval('preserveCloudDraft("pending")'),true);
 const first=[...h.data.entries()].find(([key])=>key.startsWith("siash_cloud_pending_v1:draft:"));
 assert.equal(h.eval('preserveCloudDraft("pending")'),true);
 assert.equal(h.data.get(first[0]),first[1]);
 assert.equal(h.eval('S.census.test=2;preserveCloudDraft("pending")'),true);
 const snapshots=[...h.data.entries()].filter(([key])=>key.startsWith("siash_cloud_pending_v1:draft:"));
 assert.equal(snapshots.length,2);
 assert.equal(h.data.get(first[0]),first[1]);
 await h.eval("recoverCloudPending()");
 assert.equal(h.requests.length,1);
 assert.equal(h.requests[0].opts.method,undefined);
 for(const [key,value] of snapshots)assert.equal(h.data.get(key),value);
});

test("confirmar dois snapshots separadamente mantém só a última cópia confirmada",async()=>{
 const h=harness();
 assert.equal(h.eval('preserveCloudDraft("pending")'),true);
 const first=h.eval('cloudPending()');
 assert.equal(h.eval('S.census.test=2;preserveCloudDraft("pending")'),true);
 const second=h.eval('cloudPending()');
 const firstKey=h.eval('cloudDraftEntries().find(entry=>entry.draft.state.census.test===1).key');
 const secondKey=h.eval('cloudDraftEntries().find(entry=>entry.draft.state.census.test===2).key');
 assert.notEqual(firstKey,secondKey);
 h.context.first=first;h.context.second=second;
 assert.equal(await h.eval("clearCloudDraft(first,first.state)"),true);
 assert.equal(h.data.has(firstKey),false);
 assert.equal(h.data.has(secondKey),true);
 assert.deepEqual(h.eval("cloudPending()"),second);
 assert.equal(await h.eval("clearCloudDraft(second,second.state)"),true);
 assert.equal(h.data.has(secondKey),false);
 const confirmed=[...h.data.entries()].filter(([key])=>key.startsWith("siash_cloud_pending_v1:recovery:"));
 assert.equal(confirmed.length,1);
 assert.equal(JSON.parse(confirmed[0][1]).state.census.test,2);
});

test("deadline controlado de 15 segundos bloqueia PUT",async()=>{
 const h=harness({initialPending:draft()});
 h.context.fetch=(url,opts={})=>{h.requests.push({url,opts});return new Promise(()=>{})};
 const p=h.eval("recoverCloudPending()");await h.tick();await p;
 assert.equal(h.requests.filter(r=>r.opts.method==="PUT").length,0);
 assert.ok(h.data.has("siash_cloud_pending_v1"));
});
test("Chromium real com duas páginas mantém rascunho mais recente",{timeout:60000},async()=>{
 const {chromium}=require("playwright"),http=require("node:http");
 let browser,context,server,reply,signal;
 const requestSeen=new Promise(resolve=>{signal=resolve});
 server=http.createServer((req,res)=>{
  if(req.url==="/api/state"&&req.method==="GET"){reply=res;signal();return}
  res.writeHead(200,{"Content-Type":"text/html"});res.end("<html><body></body></html>");
 });
 try{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch();context=await browser.newContext();
  const a=await context.newPage(),b=await context.newPage();
  for(const p of [a,b]){
   await p.goto("http://127.0.0.1:"+server.address().port);
   await p.addScriptTag({content:cloudSource});
   await p.evaluate(()=>{S={census:{test:1}};SESSION={authenticated:true,user:"profissional-a",role:"operational"};SIASH_CLOUD.token="synthetic";SIASH_CLOUD.revision=1;normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({})});
  }
  assert.equal(await a.evaluate(()=>!!navigator.locks),true);
  assert.equal(await b.evaluate(()=>!!navigator.locks),true);
  assert.equal(await a.evaluate(()=>preserveCloudDraft("pending")),true);
  const recovery=a.evaluate(()=>recoverCloudPending());
  await requestSeen;
  assert.equal(await b.evaluate(async()=>{S={census:{test:99}};SIASH_CLOUD.editGeneration++;return await preserveCloudDraft("pending")}),true);
  assert.equal(await a.evaluate(()=>cloudDraftEntries().filter(entry=>entry.draft.user===SESSION.user).length),2);
  reply.writeHead(200,{"Content-Type":"application/json"});
  reply.end(JSON.stringify(remote({census:{test:1}}).body));
  await recovery;
  assert.equal(await a.evaluate(()=>cloudPending().state.census.test),99);
  assert.equal(await a.evaluate(()=>cloudDraftEntries().filter(entry=>entry.draft.user===SESSION.user).length),1);
  await b.evaluate(()=>{SESSION={authenticated:true,user:"profissional-b",role:"operational"}});
  assert.equal(await b.evaluate(()=>cloudPending()),null);
 }finally{
  await context?.close();await browser?.close();
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
 }
});

test("Chromium: reconexão após encerramento e troca de plantão preserva rascunho original",{timeout:60000},async()=>{
 const {chromium}=require("playwright"),http=require("node:http");
 const a="11111111-1111-4111-8111-111111111111",b="22222222-2222-4222-8222-222222222222";
 const base={shiftId:a,shiftStarted:"2026-12-14T10:00:00.000Z",shiftClosed:false,events:[],shiftEvents:[]};
 const local={...base,events:[{type:"Registro sintético offline"}],shiftEvents:[{type:"Registro sintético offline",shiftId:a}]};
 const central={...base,shiftId:b,shiftStarted:"2026-12-14T22:00:00.000Z",shiftHistory:[{shiftId:a,events:[],checklist:[],care:{}}]};
 const calls=[];let browser,context;
 const server=http.createServer((req,res)=>{
  if(req.url==="/api/state"){calls.push(req.method);res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(remote(central,3).body));return;}
  res.writeHead(200,{"Content-Type":"text/html"});res.end("<html><body></body></html>");
 });
 try{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch();context=await browser.newContext();const page=await context.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.addScriptTag({content:cloudSource});
  await page.evaluate(({base,local})=>{S=local;SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"};SIASH_CLOUD.token="synthetic";SIASH_CLOUD.revision=1;normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({});cloudSetBase(base);},{base,local});
  await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);
  assert.equal(await page.evaluate(()=>preserveCloudDraft("offline")),true);
  await page.evaluate(()=>{SIASH_CLOUD.conflict=true});
  await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
  await page.waitForFunction(()=>SIASH_CLOUD.conflict&&!SIASH_CLOUD.syncing);
  await page.evaluate(()=>recoverCloudPending());
  assert.ok(calls.includes("GET"));assert.equal(calls.includes("PUT"),false);
  assert.deepEqual(await page.evaluate(()=>cloudPending().state),local);
  await page.evaluate(()=>{SESSION={authenticated:true,user:"outro",role:"operational"}});
  assert.equal(await page.evaluate(()=>cloudPending()),null);
  await page.evaluate(()=>{SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"}});
  assert.deepEqual(await page.evaluate(()=>cloudPending().state),local);
 }finally{await context?.close();await browser?.close();if(server.listening)await new Promise(resolve=>server.close(resolve));}
});
