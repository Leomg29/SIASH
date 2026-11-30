const test=require("node:test");
const assert=require("node:assert/strict");
const {decideMidnightClosure,midnightBrazilUtc}=require("../census-midnight.cjs");
const now=new Date("2026-11-22T03:01:00.000Z");
const base={referenceDate:"2026-11-21",admissionRecord:{count:0,everAdmitted:false,recordedAt:"2026-11-22T02:58:00.000Z"},now};
test("00:00 Brasilia sem admissao exige conferencia manual",()=>{
 const result=decideMidnightClosure({...base,daily:{date:base.referenceDate,internados:4,admissoes:0}});
 assert.equal(result.status,"pending");
 assert.match(result.reason,/manual/i);
});
test("00:00 com admissao exige conferencia manual",()=>{
 assert.equal(decideMidnightClosure({...base,daily:{internados:4,admissoes:1}}).status,"pending");
});
test("fechamento manual anterior nao pode ser sobrescrito",()=>{
 assert.equal(decideMidnightClosure({...base,daily:{internados:4,admissoes:0,censusConference:{referenceDate:"2026-11-21",registeredAt:"2026-11-22T11:42:33Z",responsible:"Enfermagem",count:4}}}).status,"manual");
});
test("sem registro diario ou com estado atualizado apos 00:00 nao fecha",()=>{
 assert.equal(decideMidnightClosure({...base,daily:null}).status,"pending");
 assert.equal(decideMidnightClosure({...base,admissionRecord:{count:0,everAdmitted:false,recordedAt:"2026-11-22T03:00:01.000Z"},daily:{internados:4,admissoes:0}}).status,"pending");
});
test("alterações de PICC, SAE e leitos não invalidam carimbo próprio de admissões",()=>{
 const result=decideMidnightClosure({...base,daily:{internados:4,admissoes:0,picc:2,sae:"evoluída",bedsUpdatedAt:"2026-11-22T03:01:00Z"}});
 assert.equal(result.status,"pending");
});
test("admissão previamente registrada não pode ser ocultada por contador zerado",()=>{
 const result=decideMidnightClosure({...base,daily:{internados:4,admissoes:0},admissionRecord:{count:0,everAdmitted:true,recordedAt:"2026-11-22T02:58:00Z"}});
 assert.equal(result.status,"pending");
});
test("conferência manual válida da data anterior encerra pendência mesmo sem carimbo de admissão",()=>{
 const result=decideMidnightClosure({...base,daily:{internados:4,admissoes:0,censusConference:{referenceDate:"2026-11-21",registeredAt:"2026-11-22T11:42:33Z",responsible:"Enfermagem",count:4}},admissionRecord:null});
 assert.equal(result.status,"manual");
 assert.equal(result.referenceDate,"2026-11-21");
});
test("conferência da data errada ou contagem divergente não libera o alerta",()=>{
 for(const conference of [
  {referenceDate:"2026-11-22",registeredAt:"2026-11-22T11:42:33Z",responsible:"Enfermagem",count:4},
  {referenceDate:"2026-11-21",registeredAt:"2026-11-22T11:42:33Z",responsible:"Enfermagem",count:5}
 ])assert.equal(decideMidnightClosure({...base,daily:{internados:4,admissoes:0,censusConference:conference}}).status,"pending");
});
test("meia-noite America/Sao_Paulo independe do fuso do processo",()=>{
 assert.equal(midnightBrazilUtc("2026-11-22").toISOString(),"2026-11-22T03:00:00.000Z");
});

test("nenhuma combinacao de admissoes e carimbos autoriza fechamento automatico",()=>{
 for(const admissions of [0,1,2,null,-1])for(const record of [null,base.admissionRecord,{count:0,everAdmitted:true,recordedAt:"2026-11-22T02:00:00Z"}]){
  const result=decideMidnightClosure({...base,daily:{date:base.referenceDate,internados:4,admissoes:admissions},admissionRecord:record});
  assert.equal(result.status,"pending");
 }
});
test("conferencia sem responsavel, horario ou contagem valida permanece pendente",()=>{
 for(const changes of [{responsible:" "},{registeredAt:"invalido"},{count:11},{count:-1},{count:null}]){
  const conference={referenceDate:base.referenceDate,registeredAt:"2026-11-22T11:42:33Z",responsible:"Enfermagem",count:4,...changes};
  assert.equal(decideMidnightClosure({...base,daily:{internados:4,censusConference:conference}}).status,"pending");
 }
});

test("reconciliações paralelas compartilham a leitura e não reutilizam dados concluídos",async()=>{
 const {createMidnightReconciliation}=require("../census-midnight.cjs");
 const days=[],release=[];
 const reconcile=createMidnightReconciliation(day=>{
  days.push(day);
  return new Promise((resolve,reject)=>release.push({resolve,reject}));
 });
 const first=reconcile(now),parallel=reconcile(now);
 const next=reconcile(new Date("2026-11-23T03:01:00Z"));
 await Promise.resolve();
 assert.deepEqual(days,["2026-11-21"]);
 release[0].resolve(null);
 for(const pending of [first,parallel])assert.equal((await pending).status,"pending");
 await Promise.resolve();
 assert.deepEqual(days,["2026-11-21","2026-11-22"]);
 release[1].resolve(null);
 assert.equal((await next).referenceDate,"2026-11-22");
 const retry=reconcile(now);
 const rejection=assert.rejects(retry,/indisponível/);
 await Promise.resolve();
 release[2].reject(Error("indisponível"));
 await rejection;
 const recovered=reconcile(now);
 await Promise.resolve();
 release[3].resolve(null);
 assert.equal((await recovered).status,"pending");
 assert.equal(days.length,4);
});
