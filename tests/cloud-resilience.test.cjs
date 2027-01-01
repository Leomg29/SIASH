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
  const events=[], requests=[], timers=[];
  const status={textContent:'',classList:{toggle(){}}};
  const context={
    location:{protocol:'https:'},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
    localStorage:storage,document:{getElementById:id=>id==='cloud-status'?status:null},
    navigator:{onLine:true,locks:createExclusiveWebLocks()},window:{addEventListener:(...args)=>events.push(args)},
    console:{error(){}},alert:()=>{},Date,JSON,Number,Math,
    setTimeout:fn=>{const entry={fn,active:true};timers.push(entry);return entry},clearTimeout:entry=>{if(entry)entry.active=false},
    fetch:async(url,opts)=>{requests.push({url,opts});const next=responses.shift();if(next instanceof Error)throw next;if(!next)throw Error('Unexpected request');return {ok:next.status>=200&&next.status<300,status:next.status,json:async()=>next.body}}
  };
  vm.createContext(context);
  vm.runInContext(cloudSource,context);
  vm.runInContext('S={census:{test:1}}; SESSION={authenticated:true,user:"enfermeiro-teste",role:"operational"}; SIASH_CLOUD.token="token-ficticio"; SIASH_CLOUD.revision=1; normalize=()=>{};loadSharedPending=()=>{};securityState=()=>({})',context);
  async function tick(){let entry;while(timers.length&&!entry){const next=timers.shift();if(next.active)entry=next;}assert.ok(entry,'Nenhum timer agendado');entry.active=false;await entry.fn();await new Promise(resolve=>setImmediate(resolve));}
  return {context,data,requests,status,tick,eval:code=>vm.runInContext(code,context)};
}
test('consulta com deadline funciona sem AbortController e rejeita resposta tardia',async()=>{
 const h=harness();
 let release;
 h.context.fetch=()=>new Promise(resolve=>{release=resolve});
 const read=h.eval('cloudConflictRead()');
 const rejected=assert.rejects(read,/Tempo de consulta excedido/);
 await h.tick();
 await rejected;
 release({ok:true,status:200,json:async()=>({revision:2})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.eval('SIASH_CLOUD.revision'),1);
});
test('identidade semântica ignora apenas metadados externos',()=>{
 const h=harness();
 assert.equal(h.eval('cloudDraftContentEqual({user:"u",state:{date:"a"},updatedAt:"1",reason:"a"},{user:"u",state:{date:"a"},updatedAt:"2",reason:"b"})'),true);
 assert.equal(h.eval('cloudDraftContentEqual({user:"u",state:{updatedAt:"1"}},{user:"u",state:{updatedAt:"2"}})'),false);
 for(const key of ['user','revision','baseRevision','baseState','state']){
  assert.equal(h.eval('cloudDraftContentEqual({'+key+':1},{'+key+':2})'),false);
 }
});
test('rascunho é persistido antes da primeira requisição',async()=>{
 const h=harness({responses:[{status:200,body:{revision:2}}]});
 h.eval('scheduleCloudSave()');
 const stored=[...h.data.entries()].filter(([key])=>key.startsWith('siash_cloud_pending_v1:draft:'));
 assert.equal(stored.length,1);
 assert.equal(JSON.parse(stored[0][1]).state.census.test,1);
 assert.equal(h.data.has('siash_cloud_pending_v1'),false);
 assert.equal(h.requests.length,0);
 await h.tick();
 assert.equal(Boolean(h.eval('cloudPending()')),false);
 assert.match(h.status.textContent,/Sincronizado/);
});
test('HTTP 409 preserva rascunho e bloqueia novo envio',async()=>{
 const h=harness({responses:[{status:409,body:{conflict:true,error:'Conflito'}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.ok(Boolean(h.eval('cloudPending()')));
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.match(h.status.textContent,/CONFLITO/);
});
test('HTTP 401 preserva rascunho e bloqueia sincronização',async()=>{
 const h=harness({responses:[{status:401,body:{error:'Sessão expirada'}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'session-expired');
});
test('resposta perdida com revisão alterada bloqueia reenvio',async()=>{
 const h=harness({responses:[new Error('Network lost'),{status:200,body:{exists:true,revision:2}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.requests.length,2);
 assert.ok(Boolean(h.eval('cloudPending()')));
});
test('falha transitória com revisão inalterada agenda retry',async()=>{
 const h=harness({responses:[new Error('Network lost'),{status:200,body:{exists:true,revision:1}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),false);
 assert.match(h.status.textContent,/aguardando reconexão/);
 assert.ok(Boolean(h.eval('cloudPending()')));
});
test('novo login com rascunho pendente não substitui estado local',async()=>{
 const pending={user:'enfermeiro-teste',revision:1,state:{census:{test:42}}};
 const h=harness({initialPending:pending,responses:[{status:200,body:{exists:true,revision:2,payload:{state:{census:{test:0}}}}}]});
 await h.eval('cloudLoadAfterLogin()');
 assert.equal(h.eval('S.census.test'),42);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
});

test('dois usuários: o segundo salvamento com revisão antiga recebe 409 e preserva rascunho',async()=>{
 let serverRevision=1;
 const makeResponse=async(url,opts)=>{
   if(url==='/api/state'&&opts?.method==='PUT'){
     const body=JSON.parse(opts.body);
     if(body.base_revision!==serverRevision)return {status:409,body:{conflict:true,current_revision:serverRevision,error:'Conflito de revisão'}};
     serverRevision++;
     return {status:200,body:{revision:serverRevision}};
   }
   throw Error('Requisição inesperada: '+url);
 };
 const first=harness();
 const second=harness();
 // A resposta de ambos é calculada no momento do PUT contra o mesmo servidor fictício.
 for(const h of [first,second]){
   h.context.fetch=async(url,opts)=>{
     h.requests.push({url,opts});
     const r=await makeResponse(url,opts);
     return {ok:r.status>=200&&r.status<300,status:r.status,json:async()=>r.body};
   };
 }
 first.eval('scheduleCloudSave()');
 second.eval('scheduleCloudSave()');
 await first.tick();
 await second.tick();
 assert.equal(serverRevision,2);
 assert.equal(first.eval('SIASH_CLOUD.revision'),2);
 assert.equal(second.eval('SIASH_CLOUD.conflict'),true);
 assert.ok(Boolean(second.eval('cloudPending()')));
});
test('rascunho pertencente a outro usuário não é carregado',async()=>{
 const h=harness({initialPending:{user:'outro-usuario',revision:1,state:{census:{test:99}}}});
 await assert.rejects(async()=>h.eval('cloudLoadAfterLogin()'),/outro usuário/);
 assert.equal(h.eval('S.census.test'),1);
 assert.ok(Boolean(h.eval('cloudPending()')));
});

test('novo login offline recupera rascunho sem sobrescrever estado',async()=>{
 const pending={user:'enfermeiro-teste',revision:1,state:{census:{test:77}}};
 const h=harness({initialPending:pending,responses:[new Error('offline')]});
 await h.eval('cloudLoadAfterLogin()');
 assert.equal(h.eval('S.census.test'),77);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.match(h.status.textContent,/OFFLINE/);
 assert.ok(Boolean(h.eval('cloudPending()')));
});
test('erro HTTP 503 com revisão estável mantém rascunho e programa retry',async()=>{
 const h=harness({responses:[{status:503,body:{error:'temporariamente indisponível'}},{status:200,body:{exists:true,revision:1}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),false);
 assert.ok(Boolean(h.eval('cloudPending()')));
 assert.match(h.status.textContent,/aguardando reconexão/);
});

test('retry nao cria uma nova geracao de edicao',async()=>{
 const h=harness({responses:[{status:200,body:{revision:2}}]});
 h.eval('scheduleCloudSave()');
 const generation=h.eval('SIASH_CLOUD.editGeneration');
 h.eval('scheduleCloudSave({retry:true})');
 assert.equal(h.eval('SIASH_CLOUD.editGeneration'),generation);
 await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.revision'),2);
});
test('retry sem rascunho pendente nao envia dados',()=>{
 const h=harness();
 h.eval('scheduleCloudSave({retry:true})');
 assert.equal(h.requests.length,0);
 assert.equal(h.eval('SIASH_CLOUD.editGeneration'),0);
});

test('401 na consulta apos falha de PUT interrompe retry e preserva rascunho',async()=>{
 const h=harness({responses:[new Error('Network lost'),{status:401,body:{error:'Sessão expirada'}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'session-expired');
 assert.match(h.status.textContent,/Sessão expirada/);
});

test('banco central vazio não autoriza migrar o cache de outro plantão',async()=>{
 const h=harness({responses:[{status:200,body:{exists:false}}]});
 assert.equal(h.eval('preserveCloudDraft("pending")'),true);
 const bytes=[...h.data.entries()].find(([key])=>key.startsWith('siash_cloud_pending_v1:draft:'));
 h.eval('SESSION={authenticated:true,user:"outro-plantao",role:"operational"}');
 assert.equal(h.eval('cloudPending()'),null);
 await assert.rejects(h.eval('cloudLoadAfterLogin()'),/cache local pode conter estado de outro usuário/);
 assert.equal(h.requests.length,1);
 assert.equal(h.requests[0].opts.method,undefined);
 assert.equal(h.data.get(bytes[0]),bytes[1]);
});

test('migracao inicial utiliza revisao retornada pelo servidor',async()=>{
 const h=harness({responses:[{status:200,body:{exists:false}},{status:200,body:{ok:true,revision:7}}]});
 h.data.set('siash_utin_consolidada_v08',JSON.stringify({census:{test:1}}));
 const ok=await h.eval('cloudLoadAfterLogin()');
 assert.equal(ok,true);
 assert.equal(h.eval('SIASH_CLOUD.revision'),7);
 assert.equal(h.requests[1].url,'/api/state/init');
});
test('migracao sem revisao valida nao marca sincronizacao como concluida',async()=>{
 const h=harness({responses:[{status:200,body:{exists:false}},{status:200,body:{ok:true}}]});
 h.data.set('siash_utin_consolidada_v08',JSON.stringify({census:{test:1}}));
 await assert.rejects(h.eval('cloudLoadAfterLogin()'),/revisão válida/);
 assert.equal(h.eval('SIASH_CLOUD.revision'),1);
 assert.doesNotMatch(h.status.textContent,/Dados locais migrados/);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'revision-unavailable');
});

test('conflito HTTP 409 na migracao inicial preserva copia local',async()=>{
 const h=harness({responses:[{status:200,body:{exists:false}},{status:409,body:{conflict:true,error:'Estado central ja existe'}}]});
 h.data.set('siash_utin_consolidada_v08',JSON.stringify({census:{test:1}}));
 await assert.rejects(h.eval('cloudLoadAfterLogin()'),/Migração inicial não confirmada/);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 const draft=h.eval('cloudPending()');
 assert.equal(draft.reason,'initialization-conflict');
 assert.equal(draft.state.census.test,1);
});
test('queda de rede na migracao inicial exige conciliacao sem reenviar',async()=>{
 const h=harness({responses:[{status:200,body:{exists:false}},new Error('network interrupted')]});
 h.data.set('siash_utin_consolidada_v08',JSON.stringify({census:{test:1}}));
 await assert.rejects(h.eval('cloudLoadAfterLogin()'),/Migração inicial não confirmada/);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'initialization-unconfirmed');
 h.eval('scheduleCloudSave()');
 assert.equal(h.requests.length,2);
});

test('estado remoto existente sem payload valido nao aciona migracao inicial',async()=>{
 const h=harness({responses:[{status:200,body:{exists:true,revision:4}}]});
 h.data.set('siash_utin_consolidada_v08',JSON.stringify({census:{test:1}}));
 await assert.rejects(h.eval('cloudLoadAfterLogin()'),/estado existente sem dados válidos/);
 assert.equal(h.requests.length,1);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'remote-state-invalid');
});

test('falha de PUT seguida de falha no GET bloqueia retry e mantém rascunho',async()=>{
 const h=harness({responses:[new Error('PUT sem confirmação'),new Error('GET indisponível')]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.requests.length,2);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'confirmation-unknown');
 assert.match(h.status.textContent,/SALVAMENTO INCERTO/);
 h.eval('scheduleCloudSave({retry:true})');
 assert.equal(h.requests.length,2);
});
test('GET sem revisão após falha de PUT exige conciliação',async()=>{
 const h=harness({responses:[new Error('PUT sem confirmação'),{status:200,body:{exists:true}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').reason,'confirmation-unknown');
 assert.match(h.status.textContent,/SALVAMENTO INCERTO/);
});
test('GET com revisão não numérica não autoriza reenvio',async()=>{
 const h=harness({responses:[new Error('PUT sem confirmação'),{status:200,body:{exists:true,revision:'1'}}]});
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.requests.length,2);
 assert.ok(Boolean(h.eval('cloudPending()')));
});

test('confirmacao do servidor atualiza autor data e justificativa PIPA no estado local',async()=>{
 const h=harness({responses:[{status:200,body:{revision:2,pipa_cancellations:[{index:0,cancelledAt:'2026-11-20T12:00:00.000Z',cancelledBy:'enfermeiro-teste',cancelReason:'Duplicidade confirmada'}]}}]});
 h.eval('S.pipa=[{city:"Pirapora",month:"2026-11",qty:1,cancelledAt:"provisorio",cancelledBy:"local",cancelReason:"  Duplicidade confirmada  "}]');
 h.eval('scheduleCloudSave()');await h.tick();
 assert.equal(h.eval('S.pipa[0].cancelledAt'),'2026-11-20T12:00:00.000Z');
 assert.equal(h.eval('S.pipa[0].cancelledBy'),'enfermeiro-teste');
 assert.equal(h.eval('S.pipa[0].cancelReason'),'Duplicidade confirmada');
 assert.equal(h.eval('SIASH_CLOUD.revision'),2);
 assert.equal(Boolean(h.eval('cloudPending()')),false);
});

test('carimbo PIPA atrasado não substitui a edição posterior',async()=>{
 const h=harness();
 let release;
 h.context.fetch=()=>new Promise(resolve=>{release=resolve});
 h.eval('S.pipa=[{id:"pipa-test",city:"Pirapora",cancelledAt:"provisorio",cancelReason:"Primeira edição"}];scheduleCloudSave()');
 const firstSave=h.tick();
 await new Promise(resolve=>setImmediate(resolve));
 h.eval('S.pipa[0].cancelReason="Edição posterior";scheduleCloudSave()');
 release({ok:true,status:200,json:async()=>({revision:2,pipa_cancellations:[{index:0,cancelledAt:"2026-11-20T12:00:00.000Z",cancelledBy:"servidor",cancelReason:"Primeira edição"}]})});
 await firstSave;
 assert.equal(h.eval('S.pipa[0].cancelReason'),'Edição posterior');
 assert.equal(h.eval('cloudPending().state.pipa[0].cancelReason'),'Edição posterior');
 assert.equal(h.eval('cloudBaseSnapshot.pipa[0].cancelledBy'),'servidor');
});

test('race condition: dois plantoes editam mesmo leito; somente um commit e outro preserva rascunho',async()=>{
 let revision=1;
 let remoteBed={n:1,status:'Livre',patient:''};
 const requests=[];
 let release;
 const barrier=new Promise(resolve=>{release=resolve});
 let arrived=0;
 const server=async(url,opts)=>{
   assert.equal(url,'/api/state');
   assert.equal(opts.method,'PUT');
   const body=JSON.parse(opts.body);
   requests.push(body);
   arrived++;
   if(arrived===2)release();
   await barrier;
   // Equivalente ao SELECT FOR UPDATE + verificação de base_revision no PostgreSQL.
   if(body.base_revision!==revision){
     return {ok:false,status:409,json:async()=>({conflict:true,current_revision:revision,error:'Conflito de revisão'})};
   }
   remoteBed=JSON.parse(JSON.stringify(body.payload.state.beds[0]));
   revision++;
   return {ok:true,status:200,json:async()=>({revision})};
 };
 const a=harness(),b=harness();
 for(const [h,user,patient] of [[a,'plantao-a','RN-A'],[b,'plantao-b','RN-B']]){
   h.eval('SESSION.user='+JSON.stringify(user));
   h.eval('S.beds=[{n:1,status:"Ocupado",patient:'+JSON.stringify(patient)+'}]');
   h.context.fetch=async(url,opts)=>{h.requests.push({url,opts});return server(url,opts)};
   h.eval('scheduleCloudSave()');
 }
 await Promise.all([a.tick(),b.tick()]);
 assert.equal(requests.length,2,'ambos tentaram gravar a mesma revisão');
 assert.equal(revision,2,'apenas uma gravação pode avançar a revisão');
 const winner=remoteBed.patient==='RN-A'?a:b;
 const loser=winner===a?b:a;
 const losingPatient=winner===a?'RN-B':'RN-A';
 assert.equal(winner.eval('SIASH_CLOUD.revision'),2);
 assert.equal(loser.eval('SIASH_CLOUD.conflict'),true,'o perdedor deve sinalizar conflito');
 assert.equal(loser.eval('S.beds[0].patient'),losingPatient,'a edição local não pode ser substituída');
 assert.equal(loser.eval('cloudPending()').state.beds[0].patient,losingPatient,'o rascunho deve persistir');
 assert.match(loser.status.textContent,/CONFLITO/);
 loser.eval('scheduleCloudSave({retry:true})');
 assert.equal(loser.requests.length,1,'não reenviar automaticamente após 409');
});

test('GET atrasado no login não sobrescreve edição local feita durante a consulta',async()=>{
 let release;
 const waiting=new Promise(resolve=>{release=resolve});
 const h=harness();
 h.context.fetch=async()=>{await waiting;return {ok:true,status:200,json:async()=>({exists:true,revision:2,payload:{state:{beds:[{n:1,patient:'RN-remoto'}]}}})}};
 const loading=h.eval('cloudLoadAfterLogin()');
 h.eval('S.beds=[{n:1,patient:"RN-local"}];scheduleCloudSave()');
 release();
 await loading;
 assert.equal(h.eval('S.beds[0].patient'),'RN-local');
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('cloudPending()').state.beds[0].patient,'RN-local');
});

test('DOM clinico: HTTP 409 preserva formulario e apresenta comparacao local/remoto',async()=>{
 const h=harness({responses:[
  {status:409,body:{conflict:true,error:'Revisão obsoleta'}},
  {status:200,body:{exists:true,revision:2,payload:{state:{beds:[{n:1,patient:'RN-SERVIDOR'}]}}}}
 ]});
 const elements=new Map();
 for(const id of ['cloud-conflict-panel','cloud-conflict-local','cloud-conflict-remote','cloud-conflict-message','cloud-conflict-refresh','cloud-conflict-close'])
  elements.set(id,{hidden:true,textContent:'',onclick:null});
 const oldGet=h.context.document.getElementById;
 h.context.document.getElementById=id=>elements.get(id)||oldGet(id);
 h.eval('S.beds=[{n:1,patient:"RN-LOCAL"}];scheduleCloudSave()');
 await h.tick();
 assert.equal(h.eval('SIASH_CLOUD.conflict'),true);
 assert.equal(h.eval('S.beds[0].patient'),'RN-LOCAL');
 assert.equal(h.eval('cloudPending()').state.beds[0].patient,'RN-LOCAL');
 assert.equal(elements.get('cloud-conflict-panel').hidden,true);
 await h.eval('showCloudConflictPanel()');
 assert.equal(elements.get('cloud-conflict-panel').hidden,false);
 assert.match(elements.get('cloud-conflict-local').textContent,/RN-LOCAL/);
 assert.match(elements.get('cloud-conflict-remote').textContent,/RN-SERVIDOR/);
 assert.equal(h.eval('SIASH_CLOUD.revision'),1,'não atualizar revisão automaticamente');
 h.eval('scheduleCloudSave({retry:true})');
 assert.equal(h.requests.filter(r=>r.opts?.method==='PUT').length,1,'não reenviar dados conflitantes');
});

test('three-way merge: leitos distintos e PICC independente preservados',()=>{
 const h=harness();
 const result=JSON.parse(h.eval(`JSON.stringify(cloudThreeWayMerge(
 {beds:[{n:1,patient:"BASE1"},{n:4,patient:"BASE4"}],picc:[{bed:1,status:"Ativo"},{bed:4,status:"Ativo"}]},
 {beds:[{n:1,patient:"DIURNO"},{n:4,patient:"BASE4"}],picc:[{bed:1,status:"Ativo"},{bed:4,status:"Ativo"}]},
 {beds:[{n:1,patient:"BASE1"},{n:4,patient:"NOTURNO"}],picc:[{bed:1,status:"Retirado"},{bed:4,status:"Ativo"}]}
 ))`));
 assert.equal(result.conflicts.length,0);
 assert.equal(result.state.beds[0].patient,'DIURNO');
 assert.equal(result.state.beds[1].patient,'NOTURNO');
 assert.equal(result.state.picc[0].status,'Retirado');
});
test('three-way merge: mesmo campo impede reenvio sem escolha explicita',()=>{
 const h=harness();
 const result=JSON.parse(h.eval(`JSON.stringify(cloudThreeWayMerge(
 {beds:[{n:1,patient:"BASE"}]},
 {beds:[{n:1,patient:"DIURNO"}]},
 {beds:[{n:1,patient:"NOTURNO"}]}
 ))`));
 assert.equal(result.conflicts.length,1);
 assert.equal(result.conflicts[0].path,'beds[1].patient');
 assert.equal(result.state.beds[0].patient,'NOTURNO');
});
test('three-way merge: insercoes concorrentes em listas sem ID sao bloqueadas',()=>{
 const h=harness();
 const result=JSON.parse(h.eval(`JSON.stringify(cloudThreeWayMerge(
 {pipa:[]},{pipa:[{city:"A"}]},{pipa:[{city:"B"}]}
 ))`));
 assert.equal(result.conflicts.length,1);
 assert.equal(result.conflicts[0].path,'pipa');
});

test('DOM: conflito mesmo leito exige escolha antes do PUT conciliado',async()=>{
 const h=harness({responses:[
  {status:200,body:{exists:true,revision:2,payload:{state:{beds:[{n:1,patient:'RN-SERVIDOR'}]}}}},
  {status:200,body:{revision:3}},
  {status:200,body:{exists:true,revision:3,payload:{state:{beds:[{n:1,patient:'RN-LOCAL'}]}}}}
 ]});
 const els=new Map();
 const make=()=>({hidden:false,disabled:false,textContent:'',value:'',children:[],onclick:null,onchange:null,appendChild(x){this.children.push(x)},replaceChildren(){this.children=[]}});
 for(const id of ['cloud-conflict-panel','cloud-conflict-local','cloud-conflict-remote','cloud-conflict-message','cloud-conflict-refresh','cloud-conflict-close','cloud-conflict-confirm','cloud-conflict-resolutions'])els.set(id,make());
 h.context.document.getElementById=id=>els.get(id)||null;
 h.context.document.createElement=()=>make();
 await h.eval('renderAll=()=>{};S={beds:[{n:1,patient:"RN-LOCAL"}]};cloudSetBase({beds:[{n:1,patient:"RN-BASE"}]});preserveCloudDraft("conflict");SIASH_CLOUD.conflict=true');
 await h.eval('showCloudConflictPanel()');
 const button=els.get('cloud-conflict-confirm');
 assert.equal(button.disabled,true,'mesmo campo exige decisão explícita');
 const choice=els.get('cloud-conflict-resolutions').children[0].children[1];
 choice.value='local';choice.onchange();
 assert.equal(button.disabled,false);
 await button.onclick();
 const puts=h.requests.filter(r=>r.opts?.method==='PUT');
 assert.equal(puts.length,1);
 assert.equal(JSON.parse(puts[0].opts.body).base_revision,2);
 assert.equal(JSON.parse(puts[0].opts.body).payload.state.beds[0].patient,'RN-LOCAL');
 assert.equal(h.eval('SIASH_CLOUD.revision'),3);
 assert.equal(h.eval('SIASH_CLOUD.conflict'),false);
 assert.equal(Boolean(h.eval('cloudPending()')),false);
});

test('PICC e PIPA: duas insercoes concorrentes por lista preservam os quatro UUIDs',()=>{
 const h=harness();
 const base={picc:[],pipa:[]};
 const day={picc:[{id:'picc-day-uuid',bed:1,status:'Ativo'}],pipa:[{id:'pipa-day-uuid',city:'A',qty:1}]};
 const night={picc:[{id:'picc-night-uuid',bed:4,status:'Ativo'}],pipa:[{id:'pipa-night-uuid',city:'B',qty:1}]};
 const result=JSON.parse(h.eval('JSON.stringify(cloudThreeWayMerge('+JSON.stringify(base)+','+JSON.stringify(day)+','+JSON.stringify(night)+'))'));
 assert.deepEqual(result.conflicts,[]);
 assert.deepEqual(new Set(result.state.picc.map(x=>x.id)),new Set(['picc-day-uuid','picc-night-uuid']));
 assert.deepEqual(new Set(result.state.pipa.map(x=>x.id)),new Set(['pipa-day-uuid','pipa-night-uuid']));
 assert.equal(result.state.picc.length+result.state.pipa.length,4);
});
test('PICC e PIPA legados sem UUID bloqueiam conciliacao insegura',()=>{
 const h=harness();
 const result=JSON.parse(h.eval('JSON.stringify(cloudThreeWayMerge({picc:[{bed:1}]},{picc:[{bed:1},{id:"a",bed:2}]},{picc:[{bed:1},{id:"b",bed:3}]}))'));
 assert.equal(result.conflicts[0].path,'picc');
});

test('retrocompatibilidade: PICC legado sem UUID permite retirada quando servidor nao alterou registro',()=>{
 const h=harness();
 const base={picc:[{bed:1,insertDate:'2026-10-01',status:'Ativo'}],pipa:[{date:'2026-10-10',month:'2026-10',city:'Cidade A',qty:1,postDischargeConfirmed:true}]};
 const local=JSON.parse(JSON.stringify(base));local.picc[0].status='Retirado';local.picc[0].removalDate='2026-11-21';
 const result=JSON.parse(h.eval('JSON.stringify(cloudThreeWayMerge('+JSON.stringify(base)+','+JSON.stringify(local)+','+JSON.stringify(base)+'))'));
 assert.equal(result.conflicts.length,0);
 assert.equal(result.state.picc[0].status,'Retirado');
 assert.equal(result.state.picc[0].removalDate,'2026-11-21');
 assert.equal(result.state.pipa[0].qty,1);
 assert.equal(result.state.picc[0].id,undefined);
});
test('retrocompatibilidade: PICC legado concorrente exige revisao manual sem perda de dados',()=>{
 const h=harness();
 const base={picc:[{bed:1,insertDate:'2026-10-01',status:'Ativo'}]};
 const local=JSON.parse(JSON.stringify(base)),server=JSON.parse(JSON.stringify(base));
 local.picc[0].status='Retirado';server.picc[0].external='2 cm';
 const result=JSON.parse(h.eval('JSON.stringify(cloudThreeWayMerge('+JSON.stringify(base)+','+JSON.stringify(local)+','+JSON.stringify(server)+'))'));
 assert.equal(result.conflicts[0].path,'picc');
 assert.equal(result.state.picc[0].external,'2 cm');
});

test('aceitação do servidor retira todas as cópias antigas da fila ativa e preserva auditoria',async()=>{
 const h=harness({responses:[{status:200,body:{exists:true,revision:100,payload:{state:{beds:[{n:6,status:'Ocupado',rn:'RN-SERVIDOR'}]}}}}]});
 const seeded=h.eval(`(()=>{
  const make=(state,updatedAt)=>{
   const draft={user:SESSION.user,reason:'pending',revision:89,baseRevision:89,baseState:{beds:[]},state,updatedAt};
   const key=cloudDraftKey(draft),raw=JSON.stringify(draft);localStorage.setItem(key,raw);
   return {key,raw,draft};
  };
  const first=make({beds:[{n:5,status:'Ocupado',rn:'RN-LOCAL'}]},'2027-01-01T10:00:00.000Z');
  const second=make({beds:[{n:4,status:'Ocupado',rn:'RN-OUTRO-RASCUNHO'}]},'2027-01-01T09:00:00.000Z');
  localStorage.setItem(SIASH_PENDING_KEY+':parked:'+encodeURIComponent(SESSION.user),first.raw);
  cloudDraftSelection={session:SESSION,key:first.key};
  return {first,second};
 })()`);
 const cleared=await h.eval('clearCloudDraft('+JSON.stringify(seeded.first.draft)+',{beds:[{n:6,status:"Ocupado",rn:"RN-SERVIDOR"}]},{submittedState:'+JSON.stringify(seeded.first.draft.state)+',preserveOriginal:true})');
 assert.equal(cleared,true);
 assert.equal(await h.eval('retireUserCloudDrafts(SESSION.user,{beds:[{n:6,status:"Ocupado",rn:"RN-SERVIDOR"}]})'),true);
 assert.equal(h.eval('cloudPending()'),null,'nenhuma cópia antiga pode voltar à fila ativa');
 assert.equal(h.eval('restoreParkedCloudDraft()'),true,'a rotina de login não deve restaurar a cópia estacionada');
 assert.equal(h.eval('cloudPending()'),null);
 const retained=[...h.data.keys()].filter(key=>key.startsWith('siash_cloud_pending_v1:retained:'));
 assert.equal(retained.length,2,'as duas versões distintas permanecem preservadas');
 assert.equal([...h.data.keys()].some(key=>key.startsWith('siash_cloud_pending_v1:draft:')),false);
 assert.equal(h.data.has('siash_cloud_pending_v1:parked:'+encodeURIComponent('enfermeiro-teste')),false);
 await h.eval('cloudLoadAfterLogin()');
 assert.equal(h.eval('S.beds[0].rn'),'RN-SERVIDOR','após recarregar, o estado central deve ser carregado');
 assert.equal(h.eval('cloudPending()'),null);
});
