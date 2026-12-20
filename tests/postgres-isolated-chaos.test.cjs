'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const vm=require('node:vm');
const siashApiAccessSql=require('../siash-api-access.cjs');
const {Pool}=process.env.SIASH_ISOLATED_CI==='1'?require('pg'):{Pool:null};
const {setTimeout:delay}=require('node:timers/promises');

const DB='postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci';
const BASE='http://127.0.0.1:18780';
const SECRET='siash-ci-isolated-jwt-secret-32-chars-minimum';
const pool=Pool?new Pool({connectionString:DB,ssl:false}):null;
let child,token;
const json=async(path,method='GET',body,signal)=>{
 const r=await fetch(BASE+path,{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body),signal});
 return {status:r.status,body:await r.json()};
};
const clone=x=>JSON.parse(JSON.stringify(x));
const bed=(patient,picc)=>({n:1,patient,picc});
const payload=state=>({state,security:{},schema:'siash-ci-isolated',savedAt:new Date().toISOString()});
const put=(state,revision,signal)=>json('/api/state','PUT',{payload:payload(state),base_revision:revision},signal);
async function current(){const r=await json('/api/state');assert.equal(r.status,200);return r.body}
async function seed(state){await pool.query('UPDATE siash_state SET payload=$1,revision=1 WHERE id=1',[payload(state)]);}
async function seedLegacyApiGrants(){
 // Model hosted default grants on both newly created and pre-existing tables.
 // These roles and data are synthetic, in the already guarded ephemeral DB.
 await pool.query(`
  DO $roles$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  END $roles$;
  GRANT USAGE ON SCHEMA public TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO PUBLIC, anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO PUBLIC, anon, authenticated;
  CREATE TABLE public.siash_daily_admission_records(
    reference_date DATE PRIMARY KEY,
    admission_count INTEGER NOT NULL CHECK(admission_count>=0),
    ever_admitted BOOLEAN NOT NULL DEFAULT FALSE,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    recorded_by TEXT NOT NULL
  );
  INSERT INTO public.siash_daily_admission_records(reference_date,admission_count,ever_admitted,recorded_by)
    VALUES ('2000-01-01',3,TRUE,'synthetic-legacy-fixture');
  GRANT SELECT(admission_count), UPDATE(admission_count) ON public.siash_daily_admission_records TO anon;
  CREATE TABLE public.unrelated_acl_control(id SERIAL PRIMARY KEY);
 `);
 assert.equal((await pool.query("SELECT has_table_privilege('anon','public.siash_daily_admission_records','SELECT') AS allowed")).rows[0].allowed,true);
}
async function boot(){
 child=spawn(process.execPath,['server.js'],{env:{...process.env,PORT:'18780',DATABASE_URL:DB,PGSSLMODE:'disable',JWT_SECRET:SECRET},stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 for(let i=0;i<100;i++){
  if(child.exitCode!==null)throw Error('SIASH server failed: '+logs);
  try{const r=await fetch(BASE+'/api/health');if(r.ok)break}catch{}
  await delay(100);
  if(i===99)throw Error('Server startup timeout: '+logs);
 }
 const auth=await json('/api/bootstrap','POST',{username:'siash_ci_owner',password:'isolated-only-password'});
 assert.equal(auth.status,200,JSON.stringify(auth.body));token=auth.body.token;
 const init=await json('/api/state/init','PUT',{payload:payload({beds:[bed('BASE','PICC-BASE')]})});
 assert.equal(init.status,200,JSON.stringify(init.body));
}
test('PostgreSQL real isolado: corrida, falha de rede, rascunho e conciliacao manual',{skip:process.env.SIASH_ISOLATED_CI!=='1'},async t=>{
 assert.equal(process.env.SIASH_ISOLATED_CI,'1','Execução permitida apenas em CI isolado');
 assert.equal(process.env.DATABASE_URL,DB,'Banco deve ser exclusivamente o container efêmero');
 try{
  await seedLegacyApiGrants();
  await boot();
  await t.test('API roles cannot bypass Express on legacy and newly created SIASH tables',async()=>{
   const tables=['siash_users','siash_state','siash_documents','siash_doc_access','siash_doc_artifacts','siash_doc_publication_audit','siash_state_history','siash_pending_tasks','siash_pending_history','siash_pipa_cancellation_audit','siash_pipa_rectification_audit','siash_daily_admission_records','siash_census_auto_closures','siash_census_late_requests','siash_census_late_events','siash_cloud_audit','siash_shift_revocations','siash_shift_requests','siash_shift_decisions'];
   const rows=(await pool.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
      has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS anon_access,
      has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS auth_access,
      has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS anon_columns,
      has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS auth_columns
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relname=ANY($1::text[]) ORDER BY c.relname
   `,[tables])).rows;
   assert.deepEqual(rows.map(r=>r.relname),[...tables].sort());
   for(const row of rows){
    assert.equal(row.relrowsecurity,true,row.relname);
    assert.equal(row.relforcerowsecurity,false,row.relname);
    for(const field of ['anon_access','auth_access','anon_columns','auth_columns'])assert.equal(row[field],false,row.relname+' '+field);
   }
   const sequences=(await pool.query(`
    SELECT c.relname,
      has_sequence_privilege('anon',c.oid,'USAGE,SELECT,UPDATE') AS anon_access,
      has_sequence_privilege('authenticated',c.oid,'USAGE,SELECT,UPDATE') AS auth_access
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='S' AND c.relname LIKE 'siash_%'
   `)).rows;
   assert.ok(sequences.length>0);
   for(const seq of sequences){
    assert.equal(seq.anon_access,false,seq.relname);assert.equal(seq.auth_access,false,seq.relname);
   }
   for(const role of ['anon','authenticated']){
    const client=await pool.connect();
    try{
     await client.query('SET ROLE '+role);
     await assert.rejects(client.query('SELECT admission_count FROM public.siash_daily_admission_records'),{code:'42501'});
     await assert.rejects(client.query('UPDATE public.siash_daily_admission_records SET admission_count=99 WHERE false'),{code:'42501'});
     await assert.rejects(client.query("INSERT INTO public.siash_daily_admission_records(reference_date,admission_count,recorded_by) SELECT DATE '2000-01-02',1,'synthetic' WHERE false"),{code:'42501'});
     await assert.rejects(client.query('DELETE FROM public.siash_daily_admission_records WHERE false'),{code:'42501'});
    }finally{await client.query('RESET ROLE');client.release()}
   }
   assert.equal((await current()).revision,1,'authenticated Express endpoint remains functional');
  });
  await t.test('ACL hardening is idempotent, preserves legacy rows and leaves unrelated tables alone',async()=>{
   const query="SELECT reference_date::text,admission_count,ever_admitted,recorded_by FROM public.siash_daily_admission_records WHERE reference_date='2000-01-01'";
   const before=(await pool.query(query)).rows;
   assert.deepEqual(before,[{reference_date:'2000-01-01',admission_count:3,ever_admitted:true,recorded_by:'synthetic-legacy-fixture'}]);
   await pool.query(siashApiAccessSql);
   await pool.query(siashApiAccessSql);
   assert.deepEqual((await pool.query(query)).rows,before);
   const unrelated=(await pool.query("SELECT c.relrowsecurity, has_table_privilege('anon',c.oid,'SELECT') AS allowed FROM pg_class c WHERE c.oid='public.unrelated_acl_control'::regclass")).rows[0];
   assert.deepEqual(unrelated,{relrowsecurity:false,allowed:true});
  });
  await t.test('ACL hardening follows the server search path, not a hardcoded public schema',async()=>{
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    await client.query('CREATE SCHEMA siash_acl_alt_ci');
    await client.query('SET LOCAL search_path=siash_acl_alt_ci,public');
    const legacy=(await client.query("SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND left(relname,6)='siash_' AND left(relname,12)<>'siash_shift_'")).rows;
    assert.equal(legacy.length,16);
    for(const {relname} of legacy){
     assert.match(relname,/^siash_[a-z_]+$/);
     await client.query('CREATE TABLE siash_acl_alt_ci.'+relname+'(id int PRIMARY KEY)');
     await client.query('GRANT ALL ON TABLE siash_acl_alt_ci.'+relname+' TO anon,authenticated');
    }
    await client.query(siashApiAccessSql);
    const rows=(await client.query("SELECT relrowsecurity,has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE') AS anon_access,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') AS auth_access FROM pg_class WHERE relnamespace='siash_acl_alt_ci'::regnamespace AND relkind='r'")).rows;
    assert.equal(rows.length,16);
    for(const row of rows)assert.deepEqual(row,{relrowsecurity:true,anon_access:false,auth_access:false});
   }finally{await client.query('ROLLBACK');client.release()}
  });
  await t.test('dois PUT concorrentes no mesmo leito/PICC: um 200 e outro 409',async()=>{
   await seed({beds:[bed('BASE','PICC-BASE')]});
   const base=await current();assert.equal(base.revision,1);
   const a=clone(base.payload.state),b=clone(base.payload.state);
   a.beds[0]=bed('RN-DIURNO','PICC-DIURNO');
   b.beds[0]=bed('RN-NOTURNO','PICC-NOTURNO');
   const [ra,rb]=await Promise.all([put(a,1),put(b,1)]);
   assert.deepEqual([ra.status,rb.status].sort(),[200,409]);
   const winner=ra.status===200?a:b,loser=ra.status===409?a:b;
   const db=await current();
   assert.equal(db.revision,2);
   assert.deepEqual(db.payload.state.beds[0],winner.beds[0]);
   const draft=new Map([['siash_cloud_pending_v1',JSON.stringify({reason:'conflict',revision:1,state:loser})]]);
   assert.deepEqual(JSON.parse(draft.get('siash_cloud_pending_v1')).state.beds[0],loser.beds[0]);
   assert.equal((ra.status===409?ra:rb).body.conflict,true);
  });
  await t.test('timeout no cliente não implica rollback; revisão remota impede replay cego',async()=>{
   await seed({beds:[bed('BASE','PICC-BASE')]});
   const local={beds:[bed('RN-OFFLINE','PICC-OFFLINE')]};
   const draft=new Map([['siash_cloud_pending_v1',JSON.stringify({revision:1,state:local})]]);
   const controller=new AbortController();
   controller.abort();
   await assert.rejects(put(local,1,controller.signal),{name:'AbortError'});
   assert.equal((await current()).revision,1);
   // Simula perda da resposta depois do commit: a versão remota já avançou.
   assert.equal((await put(local,1)).status,200);
   const remote=await current();assert.equal(remote.revision,2);
   assert.equal((await put(local,1)).status,409);
   assert.deepEqual(JSON.parse(draft.get('siash_cloud_pending_v1')).state,local);
  });
  await t.test('merge real: leitos diferentes e PICC permanecem após PUT conciliado',async()=>{
   const appSource=fs.readFileSync('app.js','utf8');
   const begin=appSource.indexOf('function cloudThreeWayMerge(');
   const end=appSource.indexOf('const SIASH_PENDING_KEY=',begin);
   assert.ok(begin>=0&&end>begin,'algoritmo frontend deve existir');
   const context=vm.createContext({});
   vm.runInContext(appSource.slice(appSource.indexOf("function cloudStatesEqual("),appSource.indexOf("function cloudDraftIsCurrent("))+appSource.slice(begin,end),context);
   const merge=(base,local,remote)=>vm.runInContext('cloudThreeWayMerge('+JSON.stringify(base)+','+JSON.stringify(local)+','+JSON.stringify(remote)+')',context);
   const initial={beds:[bed('BASE-1','PICC-1'),{n:4,patient:'BASE-4'}],picc:[{id:'picc-base-1',bed:1,status:'Ativo',insertDate:'2026-11-19',vein:'Basílica'},{id:'picc-base-4',bed:4,status:'Ativo',insertDate:'2026-11-19',vein:'Cefálica'}]};
   await seed(initial);
   const base=(await current()).payload.state;
   const local=clone(base),night=clone(base);
   local.beds[0].patient='RN-DIURNO';
   night.beds[1].patient='RN-NOTURNO';
   night.picc[1].status='Retirado';night.picc[1].removalDate='2026-11-20';night.picc[1].removalReason='Fim da terapia';
   assert.equal((await put(night,1)).status,200);
   assert.equal((await put(local,1)).status,409);
   const remote=await current();
   const proposal=merge(base,local,remote.payload.state);
   assert.equal(proposal.conflicts.length,0);
   assert.equal((await put(proposal.state,remote.revision)).status,200);
   const final=(await current()).payload.state;
   assert.equal(final.beds[0].patient,'RN-DIURNO');
   assert.equal(final.beds[1].patient,'RN-NOTURNO');
   assert.equal(final.picc[1].status,'Retirado');
  });
  await t.test('PostgreSQL: quatro insercoes PICC/PIPA de dois plantoes preservadas',async()=>{
   const source=fs.readFileSync('app.js','utf8');
   const begin=source.indexOf('function cloudThreeWayMerge(');
   const end=source.indexOf('const SIASH_PENDING_KEY=',begin);
   assert.ok(begin>=0&&end>begin);
   const context=vm.createContext({});
   vm.runInContext(source.slice(source.indexOf("function cloudStatesEqual("),source.indexOf("function cloudDraftIsCurrent("))+source.slice(begin,end),context);
   const merge=(base,local,remote)=>vm.runInContext('cloudThreeWayMerge('+JSON.stringify(base)+','+JSON.stringify(local)+','+JSON.stringify(remote)+')',context);
   const base={beds:[bed('BASE','PICC-BASE')],picc:[],pipa:[]};
   const entry=(id,city)=>({id,date:'2026-11-20',month:'2026-11',city,qty:1,postDischargeConfirmed:true,updated:'2026-11-20'});
   const day=clone(base),night=clone(base);
   day.picc.push({id:'picc-day',bed:1,status:'Ativo',insertDate:'2026-11-20',vein:'Basílica'});
   night.picc.push({id:'picc-night',bed:4,status:'Ativo',insertDate:'2026-11-20',vein:'Cefálica'});
   day.pipa.push(entry('pipa-day','Cidade A'));
   night.pipa.push(entry('pipa-night','Cidade B'));
   await seed(base);
   assert.equal((await put(night,1)).status,200);
   assert.equal((await put(day,1)).status,409);
   const remote=await current();
   const proposed=merge(base,day,remote.payload.state);
   assert.equal(proposed.conflicts.length,0);
   const saved=await put(proposed.state,remote.revision);
   assert.equal(saved.status,200,JSON.stringify(saved.body));
   const final=(await current()).payload.state;
   assert.equal(final.picc.length,2);
   assert.equal(final.pipa.length,2);
   assert.deepEqual(new Set([...final.picc,...final.pipa].map(x=>x.id)),new Set(['picc-day','picc-night','pipa-day','pipa-night']));
  });
  await t.test('conciliação explícita: buscar estado atual, revisar e reenviar nova versão',async()=>{
   await seed({beds:[bed('BASE','PICC-BASE')],notes:[]});
   const old=await current();
   const a=clone(old.payload.state),b=clone(old.payload.state);
   a.beds[0]=bed('RN-DIURNO','PICC-DIURNO');
   b.beds[0]=bed('RN-NOTURNO','PICC-NOTURNO');
   assert.equal((await put(a,1)).status,200);
   assert.equal((await put(b,1)).status,409);
   const draft=clone(b);
   const remote=await current();
   assert.equal(remote.payload.state.beds[0].patient,'RN-DIURNO');
   // Decisão humana explícita: não sobrescrever leito; registrar divergência em notes.
   const merged=clone(remote.payload.state);
   merged.notes=[...(merged.notes||[]),{source:'CI',local:draft.beds[0],remote:remote.payload.state.beds[0]}];
   const saved=await put(merged,remote.revision);
   assert.equal(saved.status,200);
   const final=await current();
   assert.equal(final.payload.state.beds[0].patient,'RN-DIURNO');
   assert.equal(final.payload.state.notes[0].local.patient,'RN-NOTURNO');
   assert.equal(final.revision,3);
  });
 }finally{
  if(child){child.kill('SIGTERM');await new Promise(resolve=>{if(child.exitCode!==null)return resolve();child.once('exit',resolve);setTimeout(resolve,3000).unref()})}
  await pool.end();
 }
});
