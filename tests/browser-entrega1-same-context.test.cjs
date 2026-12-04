const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const key='siash_cloud_pending_v1';
const state={daily:[],docs:[],beds:[]};
const draft={user:'synthetic-A',revision:1,baseRevision:1,baseState:state,state:{...state,daily:[{date:'2020-01-01',internados:2}]}};
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};
test('Entrega 1: real Chromium, shared origin and BrowserContext', {timeout:90000}, async t=>{
 let browser,context,server,origin;
 const unexpected=[];
 try {
  server=http.createServer(async(req,res)=>{
   try {
    const p=new URL(req.url,'http://localhost').pathname;
    if(p.startsWith('/api/')){
     let data;
     if(p==='/api/login'&&req.method==='POST'){
      let body='';for await(const chunk of req)body+=chunk;
      const {username}=JSON.parse(body);assert.ok(['synthetic-A','synthetic-B'].includes(username));
      data={user:username,role:'operational',token:'synthetic-session-marker'};
     }else if(req.method!=='GET'){unexpected.push(req.method+' '+p);res.writeHead(405).end();return;}
     else if(p==='/api/health')data={ok:true,configured:true};
     else if(p==='/api/state')data={exists:true,revision:2,payload:{state}};
     else if(p==='/api/census/window-status')data={referenceDate:'2020-01-01',attention:'closed',phase:'closed'};
     else data={items:[]};
     res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));return;
    }
    const file=path.resolve(root,'.'+(p==='/'?'/index.html':decodeURIComponent(p)));
    if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
    res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'}).end(await fs.readFile(file));
   }catch(e){if(!res.headersSent)res.writeHead(404);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch();context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await context.addInitScript(()=>{
   window.__automaticModal=false;
   new MutationObserver(records=>{for(const r of records){if(r.target.id==='cloud-conflict-panel'&&!r.target.hidden)window.__automaticModal=true;}}).observe(document,{subtree:true,attributes:true,attributeFilter:['hidden']});
  });
  const a=await context.newPage(),b=await context.newPage();
  for(const page of [a,b]){page.setDefaultTimeout(10000);page.on('dialog',async d=>{unexpected.push('dialog: '+d.type());await d.dismiss();});}
  async function login(page,user){await page.locator('#login-user').fill(user);await page.locator('#login-pass').fill('synthetic-input');await page.locator('#login-btn').click();await page.locator('#app-view').waitFor({state:'visible'});}
  async function noModal(page){assert.equal(await page.locator('#cloud-conflict-panel').isVisible(),false);assert.equal(await page.evaluate(()=>window.__automaticModal),false);}
  async function preserved(page){assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key),draft);}
  await t.test('I01 initialization without automatic modal',async()=>{await a.goto(origin);await login(a,'synthetic-A');await noModal(a);await b.goto(origin);await login(b,'synthetic-B');await noModal(b);});
  await t.test('I28 real storage event in second tab without reload',async()=>{
   await b.evaluate(k=>{window.__draftEvents=0;addEventListener('storage',e=>{if(e.key===k)window.__draftEvents++});},key);
   await a.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,draft]);
   await b.waitForFunction(()=>window.__draftEvents===1);
   await b.locator('#cloud-review-message').waitFor({state:'visible'});assert.match(await b.locator('#cloud-review-message').innerText(),/outro usuário/);
   assert.equal(await b.locator('#cloud-review').isVisible(),false);await noModal(b);await preserved(b);
  });
  await t.test('I02 author login preserves pending draft',async()=>{await a.reload();await login(a,'synthetic-A');await noModal(a);await preserved(a);await a.locator('#cloud-review').waitFor({state:'visible'});});
  await t.test('I03 reload without automatic modal',async()=>{await a.reload();await login(a,'synthetic-A');await noModal(a);await preserved(a);});
  await t.test('I27 manual review only for author',async()=>{
   await b.locator('#cloud-review').evaluate(el=>el.click());await noModal(b);
   await a.locator('#cloud-review').click();await a.locator('#cloud-conflict-panel').waitFor({state:'visible'});
   await a.waitForFunction(()=>document.getElementById('cloud-conflict-local').textContent.includes('2020-01-01'));
   await preserved(a);await a.locator('#cloud-conflict-close').click();await a.locator('#cloud-conflict-panel').waitFor({state:'hidden'});
  });
  assert.deepEqual(unexpected,[]);
 }finally{try{await context?.close();}finally{try{await browser?.close();}finally{if(server)await new Promise(resolve=>server.close(resolve));}}}
});
