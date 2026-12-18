'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const src=fs.readFileSync('app.js','utf8');
const start=src.indexOf('function monthCoverage('),end=src.indexOf('function allMonths()',start);
assert.ok(start>=0&&end>start);
const monthCoverage=vm.runInNewContext(src.slice(start,end)+';monthCoverage');
test('calendar coverage counts actual month length including leap years',()=>{
 assert.equal(monthCoverage('2026-06',30).incomplete,false);
 assert.equal(monthCoverage('2026-07',30).incomplete,true);
 assert.equal(monthCoverage('2026-02',28).incomplete,false);
 assert.equal(monthCoverage('2028-02',28).incomplete,true);
 assert.equal(monthCoverage('2028-02',28).calendarDays,29);
});
test('incomplete months are disclosed in indicators and comparison',()=>{
 assert.match(src,/Cobertura parcial:/);
 assert.match(src,/const coverage=monthCoverage\(m,c\.days\)/);
 assert.match(src,/const coverageNote=data\.some\(x=>monthCoverage\(x\.m,x\.days\)\?\.incomplete\)/);
});
const stats=rows=>vm.runInNewContext(src.slice(src.indexOf('function monthStats('),src.indexOf('function monthCoverage('))+';monthStats("2026-06")',{S:{daily:rows,settings:{beds:10},picc:[]},monthOf:d=>d.slice(0,7),pipaMonthTotal:()=>0,piccDaysInMonth:()=>0,thermalMonthCount:()=>0});
const row=(day,internados,altas=0)=>({date:"2026-06-"+String(day).padStart(2,"0"),internados,altas,transferencias:0,obitos:0});
test('occupancy and stay use matching valid census dates',()=>{
 const c=stats([row(1,7,2),row(2,9,2),row(3,null,8),row(4,5,3),row(4,6,4)]);
 assert.equal(c.pd,16);assert.equal(c.ld,20);assert.equal(c.occ,80);assert.equal(c.losOuts,4);assert.equal(c.los,4);
});
test('missing or invalid exits and zero exits do not fabricate stay',()=>{
 for(const v of [null,"",false,-1,1.5])assert.equal(stats([row(1,7,v)]).los,null);
 assert.equal(stats([row(1,7)]).los,null);
 assert.equal(stats([row(1,0,1)]).los,0);
});
test('June historical occupancy reference',()=>{
 const c=stats(Array.from({length:30},(_,i)=>row(i+1,i<18?7:6,1)));
 assert.equal(c.pd,198);assert.equal(c.ld,300);assert.equal(c.occ,66);assert.equal(c.los,6.6);
});

function januaryComparison(rows){
 const nodes={};
 const context={S:{daily:rows,settings:{beds:10},picc:[]},monthOf:d=>d.slice(0,7),pipaMonthTotal:()=>0,piccDaysInMonth:()=>0,thermalMonthCount:()=>0,
  monthCoverage,currentMonth:()=>"2027-01",pad:n=>String(n).padStart(2,'0'),fmt:(v,n)=>v.toFixed(n).replace('.',','),$:id=>nodes[id]??={}};
 vm.runInNewContext(src.slice(src.indexOf('function monthStats('),src.indexOf('function monthCoverage('))+src.slice(src.indexOf('function renderComparison()'),src.indexOf('function addMonths('))+';renderComparison()',context);
 return nodes;
}
test('Janeiro de 2027 sem dezembro não gera tendência nem permanência fictícia',()=>{
 const view=januaryComparison([{...row(1,0),date:'2027-01-01'}]);
 assert.match(view['comparison-text'].textContent,/2026-11.*2026-12.*2027-01.*Sem comparação/);
 assert.match(view['comparison-occ'].innerHTML,/—.*0,00%/);
 assert.doesNotMatch(view['comparison-los'].innerHTML,/0,00/);
});
test('Virada com cobertura parcial, dias ausentes e Canguru incluído nas altas',()=>{
 const view=januaryComparison([{...row(1,8),date:'2026-12-31'},...([7,7,9].map((v,i)=>({...row(1,v,1),date:'2027-01-0'+(i+1),altaCanguru:1})))]);
 assert.match(view['comparison-occ'].innerHTML,/80,00%.*76,67%/);
 assert.match(view['comparison-los'].innerHTML,/7,67/);
 assert.match(view['comparison-text'].textContent,/3\/31 dias.*caiu 3,33 p.p.*Cobertura parcial/);
});
test('Gráficos preservam zero medido e ausência de denominador',()=>{
 const code=fs.readFileSync('indicator-charts.js','utf8');
 const chart=vm.runInNewContext(code.slice(code.indexOf('function chartValue('),code.indexOf('function monthlyChart('))+';chartValue');
 assert.equal(chart({days:0,occ:0},'occ'),null);
 assert.equal(chart({days:1,occ:0},'occ'),0);
 assert.equal(chart({days:1,los:null},'los'),null);
 assert.equal(chart({days:1,los:0},'los'),0);
});

test('thermal-only months remain selectable without duplicating census months or cancelled PIPA',()=>{
 const S={daily:[{date:'2026-11-01'}],picc:[],pipa:[{month:'2026-09',cancelledAt:'2026-09-02'}],thermalEvents:[{date:'2026-10-01'},{date:'2026-11-02'}]};
 const months=vm.runInNewContext(src.match(/^function allMonths.*$/m)[0]+';allMonths()', {S,currentMonth:()=> '2026-12',monthOf:d=>d.slice(0,7)});
 assert.deepEqual([...months],['2026-10','2026-11','2026-12']);
});

test('daily redraw follows corrected PICC insertion date without clearing manual entries',()=>{
 const fields={'d-date':{value:'2026-12-18'},'d-vm':{value:'3'}};
 const S={picc:[{date:'2026-12-18'}]};
 const context={S,$:id=>fields[id]??={},monthOf:d=>d.slice(0,7),monthStats:()=>({rows:[],los:null}),piccInsertDate:x=>x.date,pipaCountOn:()=>0,pipaDailyAudit:()=>({}),thermalCount:()=>0,renderThermalEvents(){},renderCensusConference(){}};
 const draw=vm.runInNewContext(['piccInsertedOn','renderDaily'].map(name=>src.match(new RegExp('^function '+name+'.*$','m'))[0]).join('\n')+';renderDaily',context);
 draw();assert.equal(fields['d-picc'].value,1);
 S.picc[0].date='2026-12-17';draw();assert.equal(fields['d-picc'].value,0);
 assert.equal(fields['d-vm'].value,'3');
});

test('active PICC chart uses the same legacy-inclusive count as monthly stats',()=>{
 assert.match(fs.readFileSync('indicator-charts.js','utf8'),/const activePiccs=stats\.piccActive;/);
});
