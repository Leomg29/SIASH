const test=require("node:test");
const assert=require("node:assert/strict");
const {censusWindow,censusAttention,effectiveAdmissionDate,validateConferenceMutation}=require("../census-window.cjs");
const at=(day,time)=>new Date(day+"T"+time+"-03:00");
test("23h54 permite censo anterior; 23h55 permite apenas preparar; 23h59 não fecha",()=>{
 assert.equal(censusWindow(at("2026-11-22","23:54:59")).phase,"expired");
 for(const time of ["23:55:00","23:59:59"]){
  const w=censusWindow(at("2026-11-22",time));
  assert.equal(w.phase,"preparation");assert.equal(w.canPrepare,true);assert.equal(w.canConfirm,false);
  assert.equal(w.referenceDate,"2026-11-22");
 }
});
test("00h00 a 00h09:59 permite confirmação humana do dia anterior",()=>{
 for(const time of ["00:00:00","00:05:00","00:09:59"]){
  const w=censusWindow(at("2026-11-23",time));
  assert.equal(w.phase,"confirmation");assert.equal(w.canConfirm,true);
  assert.equal(w.referenceDate,"2026-11-22");
 }
 assert.equal(censusAttention({now:at("2026-11-23","00:04:59")}).attention,"open");
 assert.equal(censusAttention({now:at("2026-11-23","00:05:00")}).attention,"warning");
});
test("00h10 sinaliza atraso, sem certificar contagem automaticamente",()=>{
 const w=censusAttention({now:at("2026-11-23","00:10:00")});
 assert.equal(w.phase,"expired");assert.equal(w.canConfirm,true);
 assert.equal(w.requiresJustification,false);assert.equal(w.attention,"overdue");
 assert.equal(censusAttention({now:at("2026-11-23","00:10:00"),officiallyClosed:true}).attention,"closed");
});
test("admissão 00h20 pertence ao novo dia, independente do registro",()=>{
 assert.equal(effectiveAdmissionDate({effectiveAt:"2026-11-23T00:20:00-03:00",recordedAt:"2026-11-23T04:00:00Z"}),"2026-11-23");
 assert.equal(effectiveAdmissionDate({effectiveAt:"2026-11-22T23:58:00-03:00",recordedAt:"2026-11-23T03:15:00Z"}),"2026-11-22");
});
test("não aceitar timestamp ambíguo ou admissão futura",()=>{
 assert.throws(()=>effectiveAdmissionDate({effectiveAt:"2026-11-23T00:20:00"}),/fuso/);
 assert.throws(()=>effectiveAdmissionDate({effectiveAt:"2026-11-23T01:00:00-03:00",recordedAt:"2026-11-23T03:00:00Z"}),/posterior/);
});

test("pendência continua visível após 00h10, sem fechamento automático",()=>{
 for(const time of ["00:10:01","00:11:00","08:42:00","23:54:59"]){
  const w=censusAttention({now:at("2026-11-23",time)});
  assert.equal(w.attention,"overdue");assert.equal(w.canConfirm,true);
  assert.equal(w.referenceDate,"2026-11-22");
 }
});
test("API de janela apenas consulta o estado e usa relógio do servidor",()=>{
 const fs=require("node:fs"),path=require("node:path");
 const server=fs.readFileSync(path.join(__dirname,"../server.js"),"utf8");
 const start=server.indexOf('app.get("/api/census/window-status"');
 const end=server.indexOf('app.get("/api/census/midnight-status"',start);
 assert.ok(start>0&&end>start);
 const route=server.slice(start,end);
 assert.match(route,/const now=new Date\(\)/);
 assert.match(route,/SELECT payload FROM siash_state/);
 assert.doesNotMatch(route,/INSERT INTO|UPDATE siash_|DELETE FROM|pool\.query\("INSERT/i);
});

test("servidor bloqueia antes da meia-noite e aceita atraso",()=>{
 const after={internados:4,censusConference:{referenceDate:"2026-11-22",count:4,responsible:"Enfermeiro"}};
 for(const time of ["23:59:59","00:10:00","08:00:00"]){
  const day=time.startsWith("23")?"2026-11-22":"2026-11-23";
  const result=validateConferenceMutation({before:{internados:4},after,referenceDate:"2026-11-22",now:at(day,time)});
  assert.equal(result.ok,time!=="23:59:59");if(!result.ok)assert.equal(result.code,"CENSUS_OUTSIDE_WINDOW");
 }
 assert.equal(validateConferenceMutation({before:{internados:4},after,referenceDate:"2026-11-22",now:at("2026-11-23","00:05:00")}).ok,true);
});
test("conferência já existente é imutável, inclusive exclusão",()=>{
 const original={referenceDate:"2026-11-22",count:4,responsible:"Equipe",registeredAt:"2026-11-23T03:01:00Z"};
 const before={internados:4,censusConference:original};
 assert.equal(validateConferenceMutation({before,after:{internados:4},referenceDate:"2026-11-22",now:at("2026-11-23","00:05:00")}).code,"CENSUS_CONFERENCE_IMMUTABLE");
 assert.equal(validateConferenceMutation({before,after:{internados:4,censusConference:{...original,count:5}},referenceDate:"2026-11-22",now:at("2026-11-23","00:05:00")}).code,"CENSUS_CONFERENCE_IMMUTABLE");
});

test("reenvio idêntico não cria nova conferência e histórico não admite alteração",()=>{
 const existing={referenceDate:"2026-11-22",count:4,responsible:"Noturno",registeredAt:"2026-11-23T03:05:00.000Z",registeredBy:"enfermeiro"};
 const before={internados:4,censusConference:existing};
 const unchanged={internados:4,censusConference:{...existing}};
 assert.deepEqual(validateConferenceMutation({before,after:unchanged,referenceDate:"2026-11-22",now:at("2026-11-23","00:07:00")}),{ok:true,changed:false});
 assert.equal(validateConferenceMutation({before,after:{internados:4,censusConference:{...existing,registeredBy:"outro"}},referenceDate:"2026-11-22",now:at("2026-11-23","00:07:00")}).code,"CENSUS_CONFERENCE_IMMUTABLE");
});

const {censusReminderPolicy}=require("../census-window.cjs");
test("development suppresses reminders without changing confirmation window",()=>{
 const now=at("2026-12-04","08:00:00"),w=censusAttention({now});
 assert.equal(censusReminderPolicy({mode:"development",referenceDate:w.referenceDate,now}).remindersEnabled,false);
 assert.equal(w.canConfirm,true);assert.equal(w.attention,"overdue");
});
test("activation excludes historical references and preserves midnight boundary",()=>{
 const startDate="2026-12-04";
 for(const [day,time,expected] of [["2026-12-03","23:55:00",false],["2026-12-04","00:05:00",false],["2026-12-04","23:55:00",true],["2026-12-05","00:05:00",true]]){
  const now=at(day,time),w=censusAttention({now});
  assert.equal(censusReminderPolicy({mode:"operational",startDate,referenceDate:w.referenceDate,now}).remindersEnabled,expected);
 }
});
test("default and invalid modes suppress reminders; invalid operational date is rejected",()=>{
 assert.deepEqual(censusReminderPolicy(),{mode:"development",remindersEnabled:false,reason:"development"});
 assert.deepEqual(censusReminderPolicy({mode:"unknown"}),{mode:"development",remindersEnabled:false,reason:"development"});
 assert.throws(()=>censusReminderPolicy({mode:"operational",startDate:"2026-02-30"}));
});

test("census display distinguishes missing count from explicit zero and current occupancy",()=>{
 const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
 const source=fs.readFileSync(path.join(__dirname,"../app.js"),"utf8");
 const code=source.slice(source.indexOf("function renderCensusConference("),source.indexOf("function renderDaily("));
 for(const raw of [undefined,null,"",false,-1,11,1.5,0,7,"7"]){
  const elements=new Map(),S={daily:[{date:"2026-12-04",internados:raw}],beds:[{status:"Ocupado"},{status:"Livre"},{status:"Ocupado"}]};
  const before=JSON.stringify(S),ctx={S,dateBR:x=>x,$:id=>{if(!elements.has(id))elements.set(id,{});return elements.get(id)}};
  vm.runInNewContext(code+';renderCensusConference("2026-12-04")',ctx);
  const valid=[0,7,"7"].includes(raw);
  assert.equal(elements.get("census-daily-count").textContent,valid?Number(raw):"—");
  assert.equal(elements.get("census-beds-occupied").textContent,2);
  assert.equal(elements.get("census-difference").textContent,valid?(2-Number(raw)>0?"+":"")+(2-Number(raw)):"—");
  assert.equal(JSON.stringify(S),before);
 }
});

test("only exact operational mode with official start enables reminders",()=>{
 const now=at("2026-12-05","00:05:00"),referenceDate="2026-12-04",startDate="2026-12-04";
 for(const mode of [undefined,"","OPERATIONAL"," operational",null])assert.equal(censusReminderPolicy({mode,startDate,referenceDate,now}).remindersEnabled,false);
 assert.equal(censusReminderPolicy({mode:"operational",referenceDate,now}).remindersEnabled,false);
 assert.equal(censusReminderPolicy({mode:"operational",startDate,referenceDate,now}).remindersEnabled,true);
 assert.equal(censusReminderPolicy({mode:"operational",startDate,referenceDate:"2026-12-03",now}).remindersEnabled,false);
});
