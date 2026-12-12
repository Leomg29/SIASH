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
  const events=[], requests=[], timers=[], alerts=[], confirms=[];
  const status={textContent:'',classList:{toggle(){}}};
  const context={
    location:{protocol:'https:'},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    localStorage:storage,document:{getElementById:id=>id==='cloud-status'?status:null},
    navigator:{onLine:true,locks:createExclusiveWebLocks()},window:{addEventListener:(...args)=>events.push(args)},
    console:{error(){}},alert:message=>alerts.push(message),confirm:message=>{confirms.push(message);return confirms.length===1},Date,JSON,Number,Math,
    setTimeout:fn=>{const entry={fn,active:true};timers.push(entry);return entry},clearTimeout:entry=>{if(entry)entry.active=false},
    fetch:async(url,opts)=>{requests.push({url,opts});const next=responses.shift();if(next instanceof Error)throw next;if(!next)throw Error('Unexpected request');return {ok:next.status>=200&&next.status<300,status:next.status,json:async()=>next.body}}
  };
  vm.createContext(context);
  vm.runInContext(cloudSource,context);
  vm.runInContext('S={census:{test:1}}; SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"}; SIASH_CLOUD.token="token-ficticio"; SIASH_CLOUD.revision=1; normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({})',context);
  async function tick(){let entry;while(timers.length&&!entry){const next=timers.shift();if(next.active)entry=next;}assert.ok(entry,'Nenhum timer agendado');entry.active=false;await entry.fn();await new Promise(resolve=>setImmediate(resolve));}
  return {context,data,requests,status,tick,events,timers,alerts,confirms,eval:code=>vm.runInContext(code,context)};
}

function setup(options){
 const h=harness(options), panel={hidden:true}, review={hidden:true}, message={hidden:true,textContent:''}, remoteEl={textContent:''}, localEl={textContent:''}, refresh={}, feedback={textContent:''};
 const get=h.context.document.getElementById;
 h.context.document.getElementById=id=>({'cloud-conflict-panel':panel,'cloud-review':review,'cloud-review-message':message,'cloud-conflict-remote':remoteEl,'cloud-conflict-local':localEl,'cloud-conflict-refresh':refresh,'cloud-conflict-message':feedback}[id]||get(id));
 return {...h,panel,review,message,remoteEl,localEl,refresh,feedback,events:h.events};
}
const pending={user:'enfermeiro-teste',revision:1,state:{census:{test:2}}};
const remote={status:200,body:{exists:true,revision:2,payload:{state:{census:{test:3}}}}};
test('I01 normal',async()=>{const h=setup({responses:[remote]});await h.eval('cloudLoadAfterLogin()');assert.equal(h.panel.hidden,true)});
for(const id of ['I02 login','I03 reload simulado','I12 falha de rede imediata'])test(id,async()=>{const h=setup({initialPending:pending,responses:[id.startsWith('I12')?Error('offline'):remote]});await h.eval('cloudLoadAfterLogin()');assert.equal(h.panel.hidden,true);assert.deepEqual(JSON.parse(h.data.get('siash_cloud_pending_v1')),pending);assert.equal(h.review.hidden,false)});
test('I05 autoria',async()=>{const h=setup({initialPending:{...pending,user:'outro'}});await assert.rejects(h.eval('cloudLoadAfterLogin()'),/outro usuário/);assert.equal(h.panel.hidden,true);assert.equal(JSON.parse(h.data.get('siash_cloud_pending_v1')).user,'outro')});
test('I29 HTTP 409',async()=>{const h=setup({responses:[{status:409,body:{conflict:true}},remote]});h.eval('scheduleCloudSave()');await h.tick();assert.equal(h.panel.hidden,true);assert.equal(h.eval('SIASH_CLOUD.conflict'),true);assert.ok(h.eval('cloudPending()'));assert.equal(h.review.hidden,false)});
test('I27 revisão manual',async()=>{const h=setup({initialPending:pending,responses:[remote]});h.eval('updateCloudBadge("Pendente",true)');assert.equal(typeof h.review.onclick,'function');await h.review.onclick();assert.equal(h.panel.hidden,false)});

for(const status of [422,428])test(`I29 HTTP ${status}`,async()=>{const h=setup({responses:[{status,body:{conflict:true}}]});h.eval('scheduleCloudSave()');await h.tick();assert.equal(h.panel.hidden,true);assert.equal(h.eval('SIASH_CLOUD.conflict'),true);assert.ok(h.eval('cloudPending()'));assert.equal(h.review.hidden,false)});
test('I05 B cannot open or read A via manual action',async()=>{const h=setup({initialPending:{...pending,user:'A'}});h.eval('updateCloudBadge("Pendente",true)');assert.equal(h.review.hidden,true);await h.review.onclick();assert.equal(h.panel.hidden,true);assert.equal(h.localEl.textContent,'');assert.equal(h.requests.length,0);assert.equal(JSON.parse(h.data.get('siash_cloud_pending_v1')).user,'A')});
test('I12 manual GET never responds',async()=>{const h=setup({initialPending:pending});h.context.fetch=()=>new Promise(()=>{});h.eval('updateCloudBadge("Pendente",true)');const read=h.review.onclick();assert.equal(h.remoteEl.textContent,'Consultando servidor...');await h.tick();await read;assert.match(h.remoteEl.textContent,/Consulta indisponível/);assert.deepEqual(JSON.parse(h.data.get('siash_cloud_pending_v1')),pending)});
test('I14 manual GET responses out of order',async()=>{const h=setup({initialPending:pending});const releases=[];h.context.fetch=()=>new Promise(resolve=>releases.push(resolve));h.eval('updateCloudBadge("Pendente",true)');const first=h.review.onclick();const second=h.refresh.onclick();assert.equal(releases.length,2);const response=n=>({ok:true,status:200,json:async()=>({exists:true,revision:n,payload:{state:{census:{test:n}}}})});releases[1](response(3));await second;const latest=h.remoteEl.textContent;assert.match(latest,/3/);releases[0](response(2));await first;assert.equal(h.remoteEl.textContent,latest);assert.deepEqual(JSON.parse(h.data.get('siash_cloud_pending_v1')),pending)});
test('I28 storage event updates indicator in other tab',()=>{const h=setup();h.eval('updateCloudBadge("Pendente",true)');assert.equal(h.message.hidden,true);h.data.set('siash_cloud_pending_v1',JSON.stringify(pending));const listener=h.events.find(e=>e[0]==='storage');assert.ok(listener);listener[1]({key:'siash_cloud_pending_v1'});assert.equal(h.message.hidden,false);assert.equal(h.review.hidden,false)});

for(const draft of [null,pending])test(`I12 login deadline draft=${!!draft}`,async()=>{
 const h=setup({initialPending:draft});let release;h.context.fetch=()=>new Promise(r=>release=r);
 const read=h.eval('cloudLoadAfterLogin()');const settled=read.then(value=>({value}),error=>({error}));
 try{await h.tick();const result=await settled;assert.match(h.status.textContent,/OFFLINE|indisponível/i);assert.equal(h.panel.hidden,true);if(draft){assert.equal(result.value,true);assert.deepEqual(JSON.parse(h.data.get('siash_cloud_pending_v1')),draft)}else assert.match(result.error.message,/Tempo de consulta/);assert.equal(h.timers.filter(t=>t.active).length,0)}finally{release?.({ok:true,status:200,json:async()=>remote.body})}
});
test('I14 login GET older response cannot replace newer state',async()=>{
 const h=setup(), releases=[];h.context.fetch=()=>new Promise(r=>releases.push(r));
 const a=h.eval('cloudLoadAfterLogin()'),b=h.eval('cloudLoadAfterLogin()');
 const response=n=>({ok:true,status:200,json:async()=>({exists:true,revision:n,payload:{state:{census:{test:n}}}})});
 try{releases[1](response(3));await b;releases[0](response(2));await a;assert.equal(h.eval('S.census.test'),3);assert.equal(h.eval('SIASH_CLOUD.revision'),3);assert.equal(h.timers.filter(t=>t.active).length,0)}finally{releases.forEach(r=>r(response(3)))}
});

for(const [name,responses,pattern] of [
 ['session',[{status:401,body:{}}],/Sessão expirada/],
 ...[409,422,428].map(status=>['conflict '+status,[{status,body:{}}],/Rascunho preservado/]),
 ['revision changed',[Error('offline'),remote],/revisão remota diferente/],
 ['invalid revision',[Error('offline'),{status:200,body:{exists:true}}],/revisão inválida/],
 ['session check',[Error('offline'),{status:401,body:{}}],/Sessão expirada durante/],
 ['unknown receipt',[Error('offline'),Error('offline')],/Gravação não confirmada/]
])test('context notice '+name,async()=>{const h=setup({responses});h.eval('scheduleCloudSave()');await h.tick();assert.equal(h.alerts.length,0);assert.match(h.status.textContent,pattern);assert.ok(h.eval('cloudPending()'));assert.equal(h.panel.hidden,true);assert.equal(h.eval('SIASH_CLOUD.conflict'),true)});
test('context notice login race',async()=>{const h=setup();let release;h.context.fetch=()=>new Promise(r=>release=r);const read=h.eval('cloudLoadAfterLogin()');h.eval('SIASH_CLOUD.editGeneration++');release({ok:true,status:200,json:async()=>remote.body});await read;assert.equal(h.alerts.length,0);assert.match(h.status.textContent,/Edição durante/);assert.ok(h.eval('cloudPending()'))});
test('manual discard rejects foreign and requires two confirmations',async()=>{
 const key='siash_cloud_pending_v1';
 const original={...pending,id:'rascunho-revisao-01'};
 const h=setup({initialPending:original,responses:[remote,remote,remote]});
 const raw=h.data.get(key);
 const entries=[...h.data];
 h.eval('updateCloudBadge("Pendente",true)');
 await h.review.onclick();
 assert.equal(h.panel.hidden,false);
 assert.deepEqual(JSON.parse(h.localEl.textContent),original.state);

 h.eval('discardCloudPendingDraft()');
 assert.equal(h.panel.hidden,true);
 assert.equal(h.data.get(key),raw);
 assert.deepEqual([...h.data],entries);
 assert.equal(h.review.hidden,false);
 await h.eval("S=cloudPending().state;recoverCloudPending()");
 assert.equal(h.requests.length,2);
 assert.deepEqual([...h.data],entries);

 h.eval('SESSION={...SESSION,user:"outro-usuario"};updateCloudReview()');
 h.localEl.textContent='';
 await h.review.onclick();
 assert.equal(h.review.hidden,true);
 assert.equal(h.panel.hidden,true);
 assert.equal(h.localEl.textContent,'');
 assert.equal(h.requests.length,2);
 h.eval('discardCloudPendingDraft()');
 assert.equal(h.alerts.length,1);
 assert.equal(h.confirms.length,0);
 assert.equal(h.eval('preserveCloudDraft("tentativa de substituição")'),false);
 assert.deepEqual([...h.data],entries);

 h.eval('SESSION={...SESSION,user:"enfermeiro-teste"};updateCloudReview()');
 await h.review.onclick();
 assert.equal(h.panel.hidden,false);
 assert.deepEqual(JSON.parse(h.localEl.textContent),original.state);
 assert.deepEqual([...h.data],entries);
 assert.ok(h.requests.every(({opts})=>!opts.method||opts.method==='GET'));
});
