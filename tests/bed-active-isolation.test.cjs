const test=require('node:test'),assert=require('node:assert/strict');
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
