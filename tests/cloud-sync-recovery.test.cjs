const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Testes da lógica real do início de app.js em sandbox sem rede e sem banco.
const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const end = source.indexOf('async function uploadDocCloud(');
assert.ok(end > 0, 'Bloco cloud não encontrado');
const cloudSource = source.slice(0, end);
function harness({responses=[],initialPending=null}={}){
  const data = new Map();
  if(initialPending)data.set('siash_cloud_pending_v1',JSON.stringify(initialPending));
  const storage={getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
  const events=[], requests=[], timers=[];
  const status={textContent:'',classList:{toggle(){}}};
  const context={
    location:{protocol:'https:'},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    localStorage:storage,document:{getElementById:id=>id==='cloud-status'?status:null},
    navigator:{onLine:true},window:{addEventListener:(...args)=>events.push(args)},
    console:{error(){}},alert:()=>{},Date,JSON,Number,Math,
    setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout:()=>{},
    fetch:async(url,opts)=>{requests.push({url,opts});const next=responses.shift();if(next instanceof Error)throw next;if(!next)throw Error('Unexpected request');return {ok:next.status>=200&&next.status<300,status:next.status,json:async()=>next.body}}
  };
  vm.createContext(context);
  vm.runInContext(cloudSource,context);
  vm.runInContext('S={census:{test:1}}; SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"}; SIASH_CLOUD.token="token-ficticio"; SIASH_CLOUD.revision=1; normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({})',context);
  async function tick(){const fn=timers.shift();assert.ok(fn,'Nenhum timer agendado');await fn();await new Promise(resolve=>setImmediate(resolve));}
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
 const h=harness({initialPending:draft()});let release;h.context.fetch=()=>new Promise(r=>release=r);const p=h.eval("recoverCloudPending()");h.eval("S.census.test=7;SIASH_CLOUD.editGeneration++;preserveCloudDraft('pending')");release({ok:true,json:async()=>remote({census:{test:1}}).body});await p;assert.equal(JSON.parse(h.data.get("siash_cloud_pending_v1")).state.census.test,7);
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
  await page.waitForFunction(()=>localStorage.getItem("siash_cloud_pending_v1")===null);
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
