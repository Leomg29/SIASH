"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {resolve}=require("node:path");
const {chromium}=require("playwright");

test("Chromium: registered-name change reconciles the same diet episode without duplicate admission or rewriting issued history",{timeout:30000},async()=>{
 const root=resolve(__dirname,"..");
 const html=readFileSync(resolve(root,"index.html"),"utf8");
 const section=html.match(/<section id="view-dietas"[\s\S]*?<\/section>/)?.[0];
 assert.ok(section,"Diet map section must exist");
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage();
  await page.setContent('<main>'+section+'</main>');
  await page.addScriptTag({path:resolve(root,"diet-map.js")});
  const seeded=await page.evaluate(()=>{
   const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
   const episodeId="a1234567-b123-4123-8123-123456789abc";
   const oldName="RN DE MARIA APARECIDA",newName="ANA BEATRIZ DA SILVA";
   const rows=Array.from({length:10},(_,i)=>({bed:i+1,rn:i===0?oldName:"",episodeId:i===0?episodeId:null,mode:"unica",milk1:i===0?"LHP":"",vol1:i===0?"20":"",milk2:"",vol2:"",interval:i===0?"3/3 h":"",note:i===0?"Prescrição conferida":""
   }));
   const daily=[{date,internados:1,admissoes:1,altas:0,transferencias:0,obitos:0}];
   window.S={beds:Array.from({length:10},(_,i)=>({n:i+1,status:i===0?"Ocupado":"Livre",profile:"Intensivo",rn:i===0?newName:"",episodeId:i===0?episodeId:undefined})),dietMaps:[{date,status:"emitido",rows,author:"Equipe teste",checked:true,issuedAt:"2027-01-01T12:00:00Z",issuedBy:"synthetic"}],dietMapHistory:[],daily,movements:[],bedMoves:[]};
   window.SESSION={authenticated:true,user:"synthetic",role:"operational"};
   window.cloudStatesEqual=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
   window.syntheticWrites=0;
   window.save=()=>{window.syntheticWrites++};
   return {date,episodeId,oldName,newName};
  });
  await page.evaluate(()=>{initDietMap();renderDietMap()});
  assert.equal(await page.locator("#diet-0-rn").inputValue(),seeded.newName);
  assert.equal(await page.locator(".diet-rn-name").first().textContent(),seeded.newName);
  assert.equal(await page.locator("#diet-0-milk1").inputValue(),"LHP");
  assert.equal(await page.locator("#diet-0-vol1").inputValue(),"20");
  assert.equal(await page.locator("#diet-status").innerText(),"Rascunho não emitido");
  await page.locator("#diet-save").click();
  const result=await page.evaluate(()=>({
   current:S.dietMaps.find(m=>m.date===document.querySelector("#diet-date").value),
   history:S.dietMapHistory,
   daily:S.daily,
   movements:S.movements,
   bedMoves:S.bedMoves,
   writes:syntheticWrites
  }));
  assert.equal(result.current.rows[0].rn,seeded.newName);
  assert.equal(result.current.rows[0].episodeId,seeded.episodeId);
  assert.equal(result.current.rows[0].milk1,"LHP");
  assert.equal(result.current.rows[0].vol1,"20");
  assert.equal(result.history.length,1);
  assert.equal(result.history[0].rows[0].rn,seeded.oldName);
  assert.equal(result.history[0].rows[0].episodeId,seeded.episodeId);
  assert.deepEqual(result.daily,[{date:seeded.date,internados:1,admissoes:1,altas:0,transferencias:0,obitos:0}]);
  assert.deepEqual(result.movements,[]);
  assert.deepEqual(result.bedMoves,[]);
  assert.equal(result.writes,1);
 }finally{await browser.close()}
});


test("Diet map print waits for the standalone document to finish rendering before invoking print",()=>{
 const source=readFileSync(resolve(__dirname,"..","diet-map.js"),"utf8");
 const start=source.indexOf("async function printMap()");
 const end=source.indexOf("\nwindow.renderDietMap",start);
 assert.ok(start>=0&&end>start,"printMap implementation must exist");
 const printSource=source.slice(start,end);
 assert.match(printSource,/<html lang="pt-BR"><head>/,"print output must be a complete HTML document");
 assert.match(printSource,/w\.document\.open\(\);w\.document\.write\(printHtml\);w\.document\.close\(\)/,"print document must be explicitly opened, written and closed");
 assert.match(printSource,/await w\.document\.fonts\.ready/,"wait for document fonts before printing");
 assert.match(printSource,/requestAnimationFrame\(\(\)=>w\.requestAnimationFrame\(resolve\)\)/,"wait for layout and paint before printing");
 assert.ok(printSource.indexOf("w.print()")>printSource.indexOf("requestAnimationFrame"),"print must happen only after the render barrier");
});
