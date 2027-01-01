const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('server.js','utf8');
const start=source.indexOf('app.get("/api/health"');
const end=source.indexOf('app.post("/api/bootstrap"',start);
assert.ok(start>=0&&end>start,'health route missing');
const route=source.slice(start,end);
test('health publico nao consulta metadados do estado nem divulga usuario',async()=>{
 let handler;
 const app={get:(path,fn)=>{assert.equal(path,'/api/health');handler=fn;},post:()=>{}};
 const pool={query:async ({text,query_timeout})=>{assert.match(text,/EXISTS/);assert.match(text,/siash_users/);assert.equal(query_timeout,3000);return {rows:[{configured:true}]};}};
 vm.runInNewContext(route,{app,pool});
 let output;await handler({}, {json:value=>{output=value;}});
 assert.equal(output.ok,true);
 assert.equal(output.configured,true);
 assert.deepEqual(Object.keys(output).sort(),['configured','ok']);
});


test("health responde 503 sem divulgar detalhes da falha PostgreSQL",async()=>{
 let handler;
 const app={get:(_path,fn)=>{handler=fn;},post:()=>{}};
 const pool={query:async()=>{throw Error("detalhes internos");}};
 vm.runInNewContext(route,{app,pool});
 let status,output;
 await handler({}, {status(code){status=code;return this;},json(value){output=value;}});
 assert.equal(status,503);
 assert.equal(JSON.stringify(output),'{"ok":false}');
});

test("health preserva estado não configurado sem divulgar contagem",async()=>{
 let handler;
 const app={get:(_path,fn)=>{handler=fn;},post:()=>{}};
 const pool={query:async()=>({rows:[{configured:false}]})};
 vm.runInNewContext(route,{app,pool});
 let output;await handler({}, {json:value=>{output=value;}});
 assert.equal(JSON.stringify(output),'{"ok":true,"configured":false}');
});
