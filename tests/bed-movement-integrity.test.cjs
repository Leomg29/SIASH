"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {validateBedMovementMutation:check}=require("../bed-movement-integrity.cjs");
const beds=()=>Array.from({length:10},(_,i)=>({n:i+1,status:"Livre",profile:"Intensivo",rn:"",isolation:i>=8}));
const wrap=state=>({state});
test("preserves all three historical event streams, including legacy records",()=>{
 const before=wrap({beds:beds(),bedMoves:[{when:"legacy",origin:1,target:2}],profileHistory:[{when:"old",bed:2}],movements:[{type:"Alta"}]});
 assert.equal(check(before,before).ok,true);
 for(const key of ["bedMoves","profileHistory","movements"]){
   const after=structuredClone(before);after.state[key]=[];
   assert.equal(check(before,after).code,"BED_HISTORY_IMMUTABLE",key);
   const edit=structuredClone(before);edit.state[key][0].when="rewritten";
   assert.equal(check(before,edit).code,"BED_HISTORY_IMMUTABLE",key);
 }
 const append=structuredClone(before);append.state.bedMoves.push({origin:2,target:3});
 assert.equal(check(before,append).ok,true);
});
test("rejects duplicate, missing and invalid beds on changes",()=>{
 const before=wrap({beds:beds()});
 for(const mutated of [
   beds().slice(0,9),
   beds().map((x,i)=>({...x,n:i===9?9:x.n})),
   beds().map((x,i)=>({...x,status:i===0?"Invalid":x.status})),
   beds().map((x,i)=>({...x,status:i===0?"Ocupado":x.status})),
   beds().map((x,i)=>({...x,rn:i===0?"RN1":x.rn})),
   beds().map((x,i)=>({...x,profile:i===0?"Unknown":x.profile}))
 ]){
  assert.equal(check(before,wrap({beds:mutated})).code,"BED_STATE_INVALID");
 }
});
test("permits a valid occupied bed and separate intermediate profile",()=>{
 const before=wrap({beds:beds()});
 const after=structuredClone(before);after.state.beds[0].status="Ocupado";after.state.beds[0].rn="RN-001";after.state.beds[0].profile="Intermediário";
 assert.equal(check(before,after).ok,true);
 assert.equal(after.state.beds[8].isolation,true);
});
test("does not rewrite unchanged legacy bed data",()=>{
 const legacy=wrap({beds:[{n:1,status:"Legacy"}],bedMoves:[]});
 const next=structuredClone(legacy);next.state.movements=[{when:"new"}];
 assert.equal(check(legacy,next).ok,true);
});

test("JSONB reordered object keys do not falsely trigger historical mutation",()=>{
 const before=wrap({bedMoves:[{when:"old",origin:1,target:2,note:"ok"}]});
 const after=wrap({bedMoves:[{note:"ok",target:2,origin:1,when:"old"}]});
 assert.equal(check(before,after).ok,true);
});

test("legacy 10-bed records without canonical status are not rewritten or rejected",()=>{
 const before=wrap({beds:Array.from({length:10},(_,i)=>({n:i+1,patient:"LEGACY"}))});
 const after=structuredClone(before);after.state.beds[0].patient="LEGACY-UPDATED";
 assert.equal(check(before,after).ok,true);
});

test("occupied destination, profile without audit and wrong isolation rejected",()=>{
 const before=wrap({beds:beds(),bedMoves:[],profileHistory:[]});
 before.state.beds[0]={...before.state.beds[0],status:"Ocupado",rn:"RN-A"};
 before.state.beds[1]={...before.state.beds[1],status:"Ocupado",rn:"RN-B"};
 const wrong=structuredClone(before);wrong.state.beds[0].rn="RN-B";
 assert.equal(check(before,wrong).code,"BED_OCCUPANT_REPLACEMENT_BLOCKED");
 const profile=structuredClone(before);profile.state.beds[0].profile="Intermediário";
 assert.equal(check(before,profile).code,"BED_PROFILE_AUDIT_REQUIRED");
 profile.state.profileHistory.push({bed:1,rn:"RN-A",from:"Intensivo",to:"Intermediário"});
 assert.equal(check(before,profile).ok,true);
 const isolation=structuredClone(before);isolation.state.beds[8].isolation=false;
 assert.equal(check(before,isolation).code,"BED_ISOLATION_INVALID");
 const occupied=structuredClone(before);
 occupied.state.beds[0].status="Livre";occupied.state.beds[0].rn="";
 occupied.state.beds[1].rn="RN-A";
 occupied.state.bedMoves.push({origin:1,target:2,rn:"RN-A",profile:"Intensivo"});
 assert.equal(check(before,occupied).code,"BED_MOVE_INVALID");
});
test("physical move into free bed retains RN profile and preserves historical event",()=>{
 const before=wrap({beds:beds(),bedMoves:[]});
 before.state.beds[0]={...before.state.beds[0],status:"Ocupado",rn:"RN-A",profile:"Intermediário"};
 const after=structuredClone(before);
 after.state.beds[0]={...after.state.beds[0],status:"Livre",rn:"",profile:"Intensivo"};
 after.state.beds[8]={...after.state.beds[8],status:"Ocupado",rn:"RN-A",profile:"Intermediário"};
 after.state.bedMoves.push({origin:1,target:9,rn:"RN-A",profile:"Intermediário"});
 assert.equal(check(before,after).ok,true);
});
test("clinical bed events carry the trusted episode identity when available",()=>{
 const before=wrap({beds:beds(),bedMoves:[],profileHistory:[],events:[],shiftEvents:[],shiftId:"s"});
 before.state.beds[4]={...before.state.beds[4],status:"Ocupado",rn:"RN-SYNTH",profile:"Intermediário",note:"",episodeId:"123e4567-e89b-42d3-a456-426614174000"};
 const moved=structuredClone(before),when="2026-12-30T12:00:00.000Z",baseRevision=12;
 moved.state.beds[4]={...moved.state.beds[4],status:"Livre",rn:"",profile:"Intensivo"};delete moved.state.beds[4].episodeId;
 moved.state.beds[5]={...moved.state.beds[5],status:"Ocupado",rn:"RN-SYNTH",profile:"Intermediário",note:"Remanejado do leito 5",episodeId:"123e4567-e89b-42d3-a456-426614174000"};
 moved.state.bedMoves.push({when,baseRevision,origin:5,target:6,rn:"RN-SYNTH",profile:"Intermediário",note:"",episodeId:"123e4567-e89b-42d3-a456-426614174000"});
 const event={when,baseRevision,bed:"6",type:"Remanejamento físico de leito",text:"RN remanejado fisicamente do leito 5 para o leito 6, mantendo perfil Intermediário."};
 moved.state.events.push(event);moved.state.shiftEvents.push({...event,shiftId:"s"});
 assert.equal(check(before,moved,12).ok,true);
 const forged=structuredClone(moved);forged.state.bedMoves[0].episodeId="123e4567-e89b-42d3-a456-426614174001";
 assert.equal(check(before,forged,12).ok,false);
});
test("server stamps are authoritative and do not alter legacy events",()=>{
 const {stampNewEvents}=require("../bed-movement-integrity.cjs");
 const before=wrap({movements:[{when:"old"}]});
 const after=wrap({movements:[{when:"old"},{when:"new",recordedBy:"forged",id:"forged"}]});
 const result=stampNewEvents(before,after,"nurse-ci",new Date("2026-11-22T12:00:00Z"));
 assert.equal(result.ok,true);
 assert.deepEqual(after.state.movements[0],{when:"old"});
 assert.equal(after.state.movements[1].recordedBy,"nurse-ci");
 assert.notEqual(after.state.movements[1].id,"forged");
 assert.equal(after.state.movements[1].timeZone,"America/Sao_Paulo");
});

const shift=require("../shift-care-integrity.cjs");
const source=require("node:fs").readFileSync(require.resolve("../app.js"),"utf8");
const merge942=Function(source.slice(source.indexOf("function cloudThreeWayMerge"),source.indexOf("const SIASH_PENDING_KEY"))+source.slice(source.indexOf("function cloudStatesEqual"),source.indexOf("// Only envelope"))+";return cloudThreeWayMerge")();
function fixture942(){
 const base={beds:beds(),events:[],shiftEvents:[],bedMoves:[],profileHistory:[]};
 Object.assign(base.beds[5],{rn:"RN-T",profile:"Intermediário",status:"Ocupado"});
 const local=structuredClone(base),server=structuredClone(base),when="2026-12-12T17:47:00.000Z",baseRevision=92;
 local.beds[5].profile="Intensivo";
 local.profileHistory.push({bed:6,rn:"RN-T",from:"Intermediário",to:"Intensivo",when,baseRevision,note:""});
 Object.assign(server.beds[4],base.beds[5],{n:5,note:"B"});
 Object.assign(server.beds[5],base.beds[4],{n:6});
 server.bedMoves.push({origin:6,target:5,rn:"RN-T",profile:"Intermediário",when,baseRevision,note:"B"});
 for(const [s,type,bed,text] of [[local,"Alteração de perfil assistencial","6","Perfil alterado de Intermediário para Intensivo, sem mudança física de leito."],[server,"Remanejamento físico de leito","5","RN remanejado fisicamente do leito 6 para o leito 5, mantendo perfil Intermediário."]]){
  s.events.push({type,bed,text,when,baseRevision});s.shiftEvents.push({shiftId:"legado",...s.events[0]});
 }
 shift.stampShiftMutation(wrap(base),wrap(server),"teste");
 require("../bed-movement-integrity.cjs").stampNewEvents(wrap(base),wrap(server),"teste");
 return {base,local,server};
}
for(const events of ["local","server"])for(const shiftEvents of ["local","server"])test("942 rev93 "+events+"/"+shiftEvents,()=>{
 const f=fixture942(),p=merge942(f.base,f.local,f.server);
 assert.deepEqual(p.conflicts.map(c=>c.path).sort(),["events","shiftEvents"]);
 assert.deepEqual(p.state.beds,f.server.beds);
 assert.equal(p.state.profileHistory.length,1);
 const next=wrap({...p.state,events:f[events].events,shiftEvents:f[shiftEvents].shiftEvents}),prev=wrap(f.server);
 assert.ok(!shift.validateShiftMutation(prev,next).ok||!check(prev,next,93).ok);
});
test("942 snapshot válido, reenvio idempotente e carimbos imutáveis",()=>{
 const {base,local}=fixture942();
 assert.ok(check(wrap(base),wrap(local),92).ok);
 shift.stampShiftMutation(wrap(base),wrap(local),"teste");
 require("../bed-movement-integrity.cjs").stampNewEvents(wrap(base),wrap(local),"teste");
 assert.ok(check(wrap(local),wrap(structuredClone(local)),93).ok);
 const edited=structuredClone(local);edited.profileHistory[0].recordedAt="edit";
 assert.equal(check(wrap(local),wrap(edited),93).code,"BED_HISTORY_IMMUTABLE");
 edited.shiftEvents[0].text="edit";
 assert.equal(shift.validateShiftMutation(wrap(local),wrap(edited)).code,"SHIFT_HISTORY_IMMUTABLE");
});
for(const [name,edit] of Object.entries({
 "histórico órfão":s=>s.beds[5].profile="Intermediário",
 "evento órfão":s=>{s.profileHistory=[];s.beds[5].profile="Intermediário"},
 "duplicação":s=>s.profileHistory.push({...s.profileHistory[0]}),
 "autoria forjada":s=>s.profileHistory[0].recordedBy="outro",
 "hora alterada":s=>s.events[0].when="2021-01-01T00:00:00.000Z",
 "plantão errado":s=>s.shiftEvents[0].shiftId="outro",
 "texto adulterado":s=>s.shiftEvents[0].text="adulterado",
 "sem auditoria":s=>s.shiftEvents=[],
 "identidade divergente":s=>s.beds[5].rn="RN-B",
 "metadado de internação trocado":s=>s.beds[5].episodeId="outro"
}))test("942 bloqueia "+name,()=>{
 const {base,local}=fixture942();edit(local);
 assert.equal(check(wrap(base),wrap(local),92).ok,false);
});
for(const [name,edit] of Object.entries({
 "alta":b=>Object.assign(b,{status:"Livre",rn:""}),
 "nova admissão":b=>b.rn="RN-B",
 "remanejamentos sucessivos com retorno":()=>{},
 "perfil simultâneo":b=>b.profile="Intensivo"
}))test("942 revisão obsoleta após "+name,()=>{
 const {base,local}=fixture942();edit(base.beds[5]);
 assert.equal(check(wrap(base),wrap(local),94).ok,false);
});

{
const {validateBedMovementMutation:validate}=require('../bed-movement-integrity.cjs');
function setup(n){
 const beds=Array.from({length:10},(_,i)=>({n:i+1,isolation:i>=8,status:'Livre',profile:'Intensivo',rn:'',note:''}));
 Object.assign(beds[n-1],{status:'Ocupado',rn:'sim',profile:'Intermediário'});
 return {state:{beds,bedMoves:[],events:[],shiftEvents:[],shiftId:'s'}};
}
for(let n=1;n<=10;n++)test('Isolamento independente no leito '+n,()=>{
 const a=setup(n),b=structuredClone(a);
 b.state.beds[n-1].activeIsolation=true;
 assert.equal(validate(a,b,7).ok,true);
 assert.equal(validate(b,a,8).ok,true);
 b.state.beds[n-1].isolation=n<9;
 assert.equal(validate(a,b,7).ok,false);
});
test('Recusa isolamento ativo em leito livre',()=>{
 const a=setup(1),b=structuredClone(a);
 b.state.beds[8].activeIsolation=true;
 assert.equal(validate(a,b,7).ok,false);
});
test('Transfere isolamento com RN sem mudar quarto privativo',()=>{
 const a=setup(9);a.state.beds[8].activeIsolation=true;
 const b=structuredClone(a),s=b.state,when=new Date().toISOString(),baseRevision=7;
 s.bedMoves.push({origin:9,target:1,profile:'Intermediário',rn:'sim',when,baseRevision,note:''});
 const e={when,baseRevision,bed:'1',type:'Remanejamento físico de leito',text:'RN remanejado fisicamente do leito 9 para o leito 1, mantendo perfil Intermediário.'};
 s.events.push(e);s.shiftEvents.push({...e,shiftId:'s'});
 Object.assign(s.beds[0],{status:'Ocupado',rn:'sim',profile:'Intermediário',note:'Remanejado do leito 9',activeIsolation:true});
 Object.assign(s.beds[8],{status:'Livre',rn:'',profile:'Intensivo'});delete s.beds[8].activeIsolation;
 assert.deepEqual(validate(a,b,7),{ok:true});
 delete s.beds[0].activeIsolation;
 assert.equal(validate(a,b,7).ok,false);
});
}
test("opens advanced cloud audit automatically when bed history diverges",()=>{
 assert.match(source,/if\(advanced\)advanced\.open=changed\.length>0;/);
});
