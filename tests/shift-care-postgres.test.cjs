"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {spawn}=require("node:child_process"),{setTimeout:delay}=require("node:timers/promises");
test("PR99 PostgreSQL: immutable shift/checklist/SAE, 409, 422, official stamps and pending reopening",{skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:120000},async(t)=>{
 assert.match(process.env.DATABASE_URL||"",/siash_ci/);
 const {Pool}=require("pg"),bcrypt=require("bcryptjs"),db=new Pool({connectionString:process.env.DATABASE_URL,ssl:false});
 const port=18918,url="http://127.0.0.1:"+port;
 const child=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:String(port),PGSSLMODE:"disable",JWT_SECRET:"pr99-isolated-test-secret-2026-longer-than-32"},stdio:["ignore","pipe","pipe"]});
 let logs="";child.stdout.on("data",d=>logs+=d);child.stderr.on("data",d=>logs+=d);
 const clone=x=>structuredClone(x),shiftId="a05eab1c-69a0-4d16-aac2-138e19dfe012";
 try{
  for(let i=0;i<150;i++){try{if((await fetch(url+"/api/health")).ok)break}catch{}if(child.exitCode!==null)throw Error(logs);if(i===149)throw Error(logs);await delay(100)}
  const username="pr99_"+Date.now(),password="PR99Isolated!2026";
  await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,'operational')",[username,await bcrypt.hash(password,4)]);
  const login=await fetch(url+"/api/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({username,password})});
  assert.equal(login.status,200);const token=(await login.json()).token,headers={"content-type":"application/json",authorization:"Bearer "+token};
  const request=async(path,method,body)=>{const r=await fetch(url+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()}};
  const put=(payload,revision)=>request("/api/state","PUT",{payload,base_revision:revision});
  const beds=Array.from({length:10},(_,i)=>({n:i+1,isolation:i>=8,status:"Livre",profile:"Intensivo",rn:"",note:""}));
  const legacyEvent={text:"Histórico anterior sem UUID",when:"01/01/2024"};
  const state={beds,bedMoves:[],profileHistory:[],movements:[],daily:[],picc:[],piccEvents:[],pipa:[],shiftId,shiftClosed:false,events:[legacyEvent],checklist:[{text:"Receber plantão",status:"Pendente"}],care:{"1":{sae:"Pendente",episodeRn:"RN-A"}},shiftHistory:[],checklistHistory:[],careHistory:[],shiftEvents:[],pending:[{text:"Conferência legada de materiais",bed:"Leito 02",priority:"Alta",done:false}]};
  const payload={state,security:{},schema:"pr99-ci"};
  await db.query("INSERT INTO siash_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO NOTHING",[payload]);
  await db.query("UPDATE siash_state SET payload=$1,revision=1 WHERE id=1",[payload]);
  const historyBefore=Number((await db.query("SELECT COUNT(*) n FROM siash_state_history")).rows[0].n);
  const removal=clone(payload);removal.state.events=[];assert.equal((await put(removal,1)).status,422);
  const changed=clone(payload);changed.state.checklist[0].status="Realizado";assert.equal((await put(changed,1)).status,422);
  const care=clone(payload);care.state.care["1"].sae="Concluída";assert.equal((await put(care,1)).status,422);
  const closure=clone(payload);closure.state.shiftClosed=true;closure.state.shiftHistory.push({shiftId,events:clone(state.events),checklist:clone(state.checklist),care:clone(state.care),closedAt:"Aguardando servidor"});
  const ok=await put(closure,1);assert.equal(ok.status,200,JSON.stringify(ok.data));
  assert.equal(ok.data.shift_event_stamps.shiftHistory[0].event.recordedBy,username);
  assert.ok(ok.data.shift_event_stamps.shiftHistory[0].event.recordedAt);
  const persisted=(await db.query("SELECT payload,revision FROM siash_state WHERE id=1")).rows[0];
  assert.deepEqual(persisted.payload.state.events,[legacyEvent]);
  assert.equal(persisted.payload.state.shiftHistory[0].recordedBy,username);
  assert.equal((await put(payload,1)).status,409);
  const forged=clone(persisted.payload);forged.state.shiftHistory[0].recordedBy="intruso";assert.equal((await put(forged,2)).status,422);
  const next=clone(persisted.payload);next.state.shiftId="73f2c4b0-fc75-4bca-9b68-216e2fd9457c";next.state.shiftClosed=false;next.state.events=[];next.state.checklist=[{text:"Receber plantão",status:"Pendente"}];
  assert.equal((await put(next,2)).status,200);
  const row=(await db.query("SELECT payload,revision FROM siash_state WHERE id=1")).rows[0];assert.equal(Number(row.revision),3);assert.deepEqual(row.payload.state.shiftHistory[0],persisted.payload.state.shiftHistory[0]);
  assert.equal(Number((await db.query("SELECT COUNT(*) n FROM siash_state_history")).rows[0].n),historyBefore+2);
  const readFull=async()=> (await db.query(`
    SELECT to_jsonb(s) AS central,
      (SELECT jsonb_agg(h ORDER BY h.id) FROM siash_state_history h) AS history
    FROM siash_state s WHERE s.id=1`)).rows[0];
  let baseline=await readFull();
  const reject=async(change,error,path)=>{
   const candidate=clone(baseline.central.payload);
   change(candidate.state);
   const result=await put(candidate,baseline.central.revision);
   assert.deepEqual(result,{status:422,data:{error,path}});
   assert.deepEqual(await readFull(),baseline);
   t.diagnostic("422 "+error+" "+path+" | revisão "+baseline.central.revision+" intacta");
  };
  const closeCurrent=async()=>{
   const candidate=clone(baseline.central.payload),s=candidate.state;
   s.shiftHistory.push({shiftId:s.shiftId,events:s.events,checklist:s.checklist,care:s.care});
   s.shiftClosed=true;
   const response=await put(candidate,baseline.central.revision);
   assert.equal(response.status,200,JSON.stringify(response.data));
   baseline=await readFull();
  };
  await reject(s=>{
   s.shiftHistory.push({shiftId:s.shiftId,events:s.events,checklist:s.checklist,care:s.care});
   s.shiftClosed=true;s.checklist=[];
  },"SHIFT_CLOSURE_SNAPSHOT_INVALID","shiftHistory");
  await closeCurrent();
  const sealed=clone(baseline);
  for(const [id,key] of [["H01","shiftEvents"],["H02","checklistHistory"],["H03","careHistory"]]){
   await t.test(id+" bloqueia acréscimo em "+key,async()=>{
    await reject(s=>s[key].push({shiftId:s.shiftId,bed:1,episodeRn:"RN-A",text:"tardio"}),
      "SHIFT_CLOSED_IMMUTABLE",key+".0");
    if(id==="H01")await reject(s=>s.events.push({text:"tardio"}),"SHIFT_CLOSED_IMMUTABLE","shiftId");
   });
  }
  await t.test("H04 revisão central",async()=>assert.equal((await readFull()).central.revision,4));
  await t.test("H05 linha central e todos os snapshots PostgreSQL",async()=>assert.deepEqual(await readFull(),sealed));
  const open=(s,id)=>{s.shiftId=id;s.shiftClosed=false;s.events=[]};
  await t.test("H07 UUID encerrado inclusive variação de caixa",async()=>{
   for(const id of [shiftId,shiftId.toUpperCase()])await reject(s=>open(s,id),"SHIFT_ID_REUSE_BLOCKED","shiftId");
   await reject(s=>open(s,s.shiftId),"SHIFT_CLOSED_IMMUTABLE","shiftId");
  });
  await t.test("H09 autoria e horários oficiais",async()=>{
   for(const field of ["recordedBy","recordedAt","closedAt"])
    await reject(s=>s.shiftHistory[1][field]="forjado","SHIFT_HISTORY_IMMUTABLE","shiftHistory.1");
  });
  await t.test("H06 abertura legítima HTTP 200",async()=>{
   const candidate=clone(sealed.central.payload);
   open(candidate.state,require("node:crypto").randomUUID());
   assert.equal((await put(candidate,4)).status,200);
   baseline=await readFull();
   assert.equal(baseline.central.revision,5);
   assert.equal(baseline.central.payload.state.shiftId,candidate.state.shiftId);
  });
  await t.test("H10 plantão ativo HTTP 200 e carimbos oficiais",async()=>{
   const candidate=clone(baseline.central.payload),s=candidate.state;
   s.events.push({text:"Teste ativo"});
   s.checklist[0].status="Realizado";
   s.care["1"].sae="Concluída";
   const keys=["shiftEvents","checklistHistory","careHistory"];
   for(const key of keys)s[key].push({shiftId:s.shiftId,bed:1,episodeRn:"RN-A",text:"Teste ativo"});
   const response=await put(candidate,5);
   assert.equal(response.status,200,JSON.stringify(response.data));
   baseline=await readFull();
   assert.equal(baseline.central.revision,6);
   const saved=baseline.central.payload.state;
   for(const key of ["events","checklist","care"])assert.deepEqual(saved[key],s[key]);
   for(const key of keys){
    assert.equal(saved[key][0].recordedBy,username);
    assert.ok(Date.parse(saved[key][0].recordedAt));
    assert.equal(saved[key][0].shiftId,s.shiftId);
   }
  });
  await t.test("H08 legado sem UUID e histórico preservados",async()=>{
   const history=(await readFull()).central.payload.state.shiftHistory;
   assert.deepEqual(history,sealed.central.payload.state.shiftHistory);
   assert.deepEqual(history[0].events,[legacyEvent]);
  });
  await t.test("Rollback real após INSERT do histórico e falha no UPDATE central",async()=>{
   const target=new URL(process.env.DATABASE_URL);
   assert.ok(["localhost","127.0.0.1"].includes(target.hostname));
   assert.equal(target.pathname,"/siash_ci");
   const candidate=clone(baseline.central.payload),s=candidate.state;
   s.events.push({text:"Falha sintética"});
   s.shiftEvents.push({shiftId:s.shiftId,text:"Falha sintética"});
   // The constraint applies only in this isolated database and only to revision 7.
   await db.query("ALTER TABLE siash_state ADD CONSTRAINT ci_shift_rollback CHECK (revision <> 7)");
   try{
    assert.deepEqual(await put(candidate,6),{status:503,data:{error:"Persistência não confirmada. Confira a revisão antes de reenviar."}});
    assert.deepEqual(await readFull(),baseline);
   }finally{
    await db.query("ALTER TABLE siash_state DROP CONSTRAINT ci_shift_rollback");
   }
   assert.equal((await put(candidate,6)).status,200);
   const saved=await readFull();
   assert.equal(saved.central.revision,7);
   assert.equal(saved.history.length,baseline.history.length+1);
   assert.deepEqual(saved.central.payload.state.events,s.events);
  });
  await request("/api/pending","GET");await request("/api/pending","GET");
  const legacy=await db.query("SELECT COUNT(*)::int AS n FROM siash_pending_tasks WHERE legacy_key='siash-state-pending-0'");
  assert.equal(legacy.rows[0].n,1);
  const legacyTrail=await db.query("SELECT COUNT(*)::int AS n FROM siash_pending_history h JOIN siash_pending_tasks t ON t.id=h.task_id WHERE t.legacy_key='siash-state-pending-0'");
  assert.equal(legacyTrail.rows[0].n,1);
  const pending=await request("/api/pending","POST",{scope:"bed",bed:"1",priority:"Crítica",description:"Conferir material no leito"});assert.equal(pending.status,201);
  const id=pending.data.item.id;assert.equal((await request("/api/pending/"+id,"PATCH",{status:"Concluída"})).status,200);
  assert.equal((await request("/api/pending/"+id,"PATCH",{status:"Pendente"})).status,422);
  assert.equal((await request("/api/pending/"+id,"PATCH",{status:"Pendente",confirm_reopen:true,reason:"Reabertura solicitada para nova conferência"})).status,200);
  const trail=await request("/api/pending/"+id+"/history","GET");assert.equal(trail.status,200);
  assert.ok(trail.data.items.some(x=>x.actor===username&&x.action.includes("Reaberta:")));
 }finally{child.kill("SIGTERM");await db.end()}
});

test("9.4.19 · dupla custódia em PostgreSQL isolado",{skip:process.env.SIASH_ISOLATED_CI!=="1",timeout:120000},async t=>{
 const target=new URL(process.env.DATABASE_URL);
 assert.ok(["localhost","127.0.0.1"].includes(target.hostname));assert.equal(target.pathname,"/siash_ci");
 const db=new (require("pg").Pool)({connectionString:target.href,ssl:false});
 const {randomUUID,createHash}=require("node:crypto");
 const secret="shift-synthetic-local-integration-2026",url="http://127.0.0.1:18919/api",path="/shift-recoveries";
 const password="Synthetic!UTIN2026",tokens={},users=["late_a","late_b","late_s","late_o"];
 const [a,b,s,o]=users;
 let server;
 async function start(){
  server=spawn(process.execPath,["server.js"],{env:{...process.env,PORT:"18919",JWT_SECRET:secret,PGSSLMODE:"disable"},stdio:"inherit"});
  for(let i=0;i<150;i++){
   try{if((await fetch(url+"/health")).ok)return}catch{}
   if(server.exitCode!==null)throw Error("Servidor indisponível");
   await delay(100);
  }
  throw Error("Inicialização indisponível");
 }
 async function stop(){
  if(server&&server.exitCode===null&&server.signalCode===null)await new Promise(done=>{server.once("exit",done);server.kill()});
 }
 async function call(user,route=path,body,method=body?"POST":"GET"){
  const response=await fetch(url+route,{method,headers:{authorization:"Bearer "+tokens[user],"content-type":"application/json"},body:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
 }
 const expect=(result,http,error)=>{
  assert.equal(result.status,http,JSON.stringify(result.data));if(error)assert.equal(result.data.error,error);
  return result.data;
 };
 const digest=r=>createHash("sha256").update(JSON.stringify(r,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest("hex");
 const state=async()=> (await db.query("SELECT to_jsonb(s) AS central,(SELECT jsonb_agg(h ORDER BY h.id) FROM siash_state_history h) AS history FROM siash_state s WHERE id=1")).rows[0];
 const proof={},shiftId=randomUUID(),nextId=randomUUID();
 const occurredAt=new Date().toISOString();
 function draft(user=a,attrs={}){
  const original={recordId:randomUUID(),shiftId,author:user,occurredAt,kind:"event",type:"Comunicação",text:"Evidência sintética",...attrs};
  return {original,proof:proof[user],digest:digest(original),justification:"Recuperação sintética após falha de rede"};
 }
 const request=async(user=a,body=draft(user))=>expect(await call(user,path,body),201);
 const decide=(user,row,status="approved",reason="Conferência independente sintética")=>call(user,path+"/"+row.protocol+"/decision",{status,reason,digest:row.digest});
 const run=(name,fn)=>t.test(name,fn);
 try{
  await start();
  const hash=await require("bcryptjs").hash(password,4);
  for(const user of users){
   await db.query("INSERT INTO siash_users(username,password_hash,role) VALUES($1,$2,$3)",[user,hash,user===s?"clinical_supervisor":user===o?"owner":"operational"]);
   tokens[user]=expect(await call(user,"/login",{username:user,password}),200).token;
  }
  const initial={shiftId,shiftClosed:false,shiftStarted:new Date(Date.now()-60000).toISOString(),shiftHistory:[{text:"Legado sem UUID"}],
   beds:Array.from({length:10},(_,i)=>({n:i+1,status:"Livre",profile:"Intensivo",rn:"",note:"",isolation:i>=8})),
   checklist:[],care:{},events:[],daily:[],shiftEvents:[],checklistHistory:[],careHistory:[],movements:[],bedMoves:[],profileHistory:[],picc:[],pipa:[]};
  const episodeId=randomUUID();
  Object.assign(initial.beds[0],{status:"Ocupado",rn:"Sintético 1"});
  initial.movements.push({type:"Admissão",id:episodeId,bed:"1",rn:"Sintético 1",recordedBy:a,recordedAt:occurredAt});
  initial.checklist.push({text:"Conferir",status:"Pendente"});
  await db.query("INSERT INTO siash_state(id,payload,revision) VALUES(1,$1,100) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,revision=100",[{state:initial}]);
  for(const user of users)proof[user]=expect(await call(user,"/state"),200).shiftProof;
  const put=async(row,patch)=>expect(await call(a,"/state",{payload:{state:{...row.payload.state,...patch}},base_revision:Number(row.revision)},"PUT"),200);
  const closure={shiftId,startedAt:initial.shiftStarted,events:[],checklist:initial.checklist,care:{}};
  await put((await state()).central,{shiftClosed:true,shiftHistory:[...initial.shiftHistory,closure]});
  await put((await state()).central,{shiftId:nextId,shiftClosed:false});
  const before=await state(),body=draft();
  let first,approved;
  await run("A01 autor autenticado e autoria declarada",async()=>{
   first=await request(a,body);assert.equal(first.status,"pending");assert.equal(first.evidence.author,"declared");assert.equal(first.requester,a);assert.deepEqual(first.original,body.original);
  });
  await run("A02 rascunho de terceiro",async()=>expect(await call(b,path,body),403,"AUTHOR_MISMATCH"));
  await run("A03 operacional sem decisão",async()=>expect(await decide(b,first),403,"REVIEW_FORBIDDEN"));
  await run("A04 supervisor efetiva",async()=>{
   approved=expect(await decide(s,first),200);assert.equal(approved.status,"approved");assert.ok(approved.supplement_id);assert.equal(approved.reviewer,s);
  });
  await run("A05 proprietário efetiva",async()=>assert.ok(expect(await decide(o,await request()),200).supplement_id));
  for(const [id,user] of [["A06",s],["A07",o]])await run(id+" dupla custódia "+user,async()=>{
   const row=await request(user);
   for(const action of ["approved","rejected"])expect(await decide(user,row,action),403,"SELF_REVIEW_FORBIDDEN");
  });
  await run("A08 rejeição auditada",async()=>{
   const row=expect(await decide(o,await request(),"rejected"),200);
   assert.equal(row.status,"rejected");assert.equal(row.supplement_id,null);assert.ok(row.reason&&row.decided_at);
  });
  await run("A09 justificativas obrigatórias",async()=>{
   expect(await decide(s,await request(),"approved"," "),422,"INVALID_DECISION");
   expect(await call(a,path,{...draft(),justification:""}),422,"JUSTIFICATION_REQUIRED");
  });
  await run("A10 sessão expirada ou revogada",async()=>{
   tokens.expired=require("jsonwebtoken").sign({u:b},secret,{expiresIn:-1});
   expect(await call("expired"),401);
   await db.query("UPDATE siash_users SET password_hash=$1 WHERE username=$2",[await require("bcryptjs").hash(password,4),b]);
   expect(await call(b),401,"SESSION_REVOKED");
   tokens[b]=expect(await call(b,"/login",{username:b,password}),200).token;
  });
  await run("A10b revogação isolada da sessão após logout",async()=>{
   tokens.second=expect(await call(b,"/login",{username:b,password}),200).token;
   expect(await call("second",path+"/logout",{}),200);
   expect(await call("second"),401,"SESSION_REVOKED");
   expect(await call(b),200);
  });
  await run("A11 revogação antes da decisão",async()=>{
   const row=await request();
   await db.query("UPDATE siash_users SET role='operational' WHERE username=$1",[s]);
   try{expect(await decide(s,row),403,"REVIEW_FORBIDDEN")}
   finally{await db.query("UPDATE siash_users SET role='clinical_supervisor' WHERE username=$1",[s])}
  });
  await run("A12 isolamento da lista",async()=>assert.deepEqual(expect(await call(b),200).items,[]));
  await run("B01 referência imutável de origem",()=>{
   assert.equal(approved.shift_id,shiftId);assert.equal(approved.closure_id,before.central.payload.state.shiftHistory.at(-1).id);
  });
  for(const [id,value] of [["B02",nextId],["B03",randomUUID()]])await run(id+" UUID incompatível",async()=>{
   expect(await call(a,path,draft(a,{shiftId:value})),422,"ORIGIN_UNVERIFIED");
  });
  await run("B02b via comum não reincorpora complemento no próximo plantão",async()=>{
   const payload=structuredClone(before.central.payload);
   payload.state.shiftEvents.push({...first.original,shiftId:nextId});
   expect(await call(a,"/state",{payload,base_revision:102},"PUT"),422,"SHIFT_RECORD_IDENTITY_CONFLICT");
   assert.deepEqual(await state(),before);
  });
  await run("B04 histórico encerrado e auditoria imutáveis",async()=>{
   const payload=structuredClone(before.central.payload);payload.state.shiftHistory.at(-1).events.push({text:"indevido"});
   expect(await call(a,"/state",{payload,base_revision:102},"PUT"),422,"SHIFT_HISTORY_IMMUTABLE");
   await assert.rejects(db.query("UPDATE siash_shift_requests SET justification='Texto incorreto'"),/Immutable/);
   await assert.rejects(db.query("DELETE FROM siash_shift_decisions WHERE FALSE"),/Immutable/);
  });
  await run("B05 alteração de autor com outra sessão",async()=>expect(await call(b,path,{...draft(b),proof:proof[a]}),422,"ORIGIN_UNVERIFIED"));
  await run("B06 horário oficial indevido",async()=>expect(await call(a,path,draft(a,{recordedAt:occurredAt})),422,"INVALID_RECORD"));
  await run("B07 conteúdo ou hash alterado",async()=>{
   expect(await call(a,path,{...body,digest:"0".repeat(64)}),422,"CONTENT_MISMATCH");
   expect(await call(a,path,draft(a,{recordId:body.original.recordId,text:"Substituição"})),409,"RECORD_CONFLICT");
   expect(await decide(s,{...first,digest:"0".repeat(64)}),422,"CONTENT_MISMATCH");
  });
  await run("B08 episódio incompatível",async()=>expect(await call(a,path,draft(a,{bed:"1",episodeId:randomUUID()})),422,"EPISODE_MISMATCH"));
  await run("B08b cuidado com admissão confirmada e checklist sem alterar estado ativo",async()=>{
   const record=draft(a,{kind:"care",bed:"1",episodeRn:"Sintético 1",episodeId,previous:null,next:{episodeRn:"Sintético 1",sae:"Concluída"}});
   delete record.original.text;delete record.original.type;record.digest=digest(record.original);
   assert.ok(expect(await decide(s,await request(a,record)),200).supplement_id);
   const checklist=draft(a,{kind:"checklist",index:0,text:"Conferir",previousStatus:"Pendente",newStatus:"Realizado"});
   delete checklist.original.type;checklist.digest=digest(checklist.original);
   assert.ok(expect(await decide(o,await request(a,checklist)),200).supplement_id);
   assert.deepEqual(await state(),before);
  });
  await run("B09 identidade ausente",async()=>expect(await call(a,path,draft(a,{recordId:null})),422,"IDENTITY_REQUIRED"));
  await run("B10 legado preservado",async()=>assert.deepEqual((await state()).central.payload.state.shiftHistory,before.central.payload.state.shiftHistory));
  await run("C01 solicitação simultânea",async()=>{
   const d=draft(),results=await Promise.all([call(a,path,d),call(a,path,d)]);
   assert.deepEqual(results.map(r=>r.status).sort(),[200,201]);assert.equal(results[0].data.protocol,results[1].data.protocol);
  });
  for(const [id,status] of [["C02","approved"],["C03","rejected"]])await run(id+" decisões concorrentes "+status,async()=>{
   const row=await request(),results=await Promise.all([decide(s,row),decide(o,row,status)]);
   assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
   const saved=(await db.query("SELECT * FROM siash_shift_decisions WHERE protocol=$1",[row.protocol])).rows;
   assert.equal(saved.length,1);assert.equal(saved[0].status,results.find(r=>r.status===200).data.status);
  });
  await run("C04 retransmissão idempotente",async()=>{
   assert.equal(expect(await call(a,path,body),200).protocol,first.protocol);
   assert.deepEqual(expect(await decide(s,first),200),approved);
  });
  for(const [id,timing] of [["C05","BEFORE"],["C06","AFTER"]])await run(id+" falha "+timing+" e rollback",async()=>{
   const row=await request();
   await db.query(`CREATE FUNCTION ci_fail_shift() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic'; END $$;
    CREATE ${timing==="AFTER"?"CONSTRAINT":""} TRIGGER ci_fail_shift ${timing} INSERT ON siash_shift_decisions
    ${timing==="AFTER"?"DEFERRABLE INITIALLY DEFERRED":""} FOR EACH ROW EXECUTE FUNCTION ci_fail_shift()`);
   try{
    expect(await decide(o,row),503,"RECOVERY_UNCONFIRMED");
    assert.equal((await call(a)).data.items.find(x=>x.protocol===row.protocol).status,"pending");
   }finally{await db.query("DROP TRIGGER ci_fail_shift ON siash_shift_decisions; DROP FUNCTION ci_fail_shift()")}
   assert.ok(expect(await decide(o,row),200).supplement_id);
  });
  await run("C07 confirmação persistida sem consumir resposta",async()=>{
   const row=await request();
   const res=await fetch(url+path+"/"+row.protocol+"/decision",{method:"POST",headers:{authorization:"Bearer "+tokens[o],"content-type":"application/json"},body:JSON.stringify({status:"approved",reason:"Conferência independente sintética",digest:row.digest})});
   await res.body.cancel();
   const saved=(await db.query("SELECT supplement_id FROM siash_shift_decisions WHERE protocol=$1",[row.protocol])).rows[0];
   assert.equal(expect(await decide(o,row),200).supplement_id,saved.supplement_id);
  });
  await run("C08 idempotência após reinício",async()=>{
   await stop();await start();assert.deepEqual(expect(await call(a,path,body),200),approved);assert.deepEqual(expect(await decide(s,first),200),approved);
  });
  await run("C09 decisão encerrada",async()=>expect(await decide(o,first,"rejected"),409,"ALREADY_DECIDED"));
  await run("C10 estado central e todos os snapshots intactos",async()=>assert.deepEqual(await state(),before));
 }finally{await stop();await db.end()}
});
