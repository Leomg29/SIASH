"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {postgresConfig}=require("../postgres-config.cjs");
const {Client}=require("pg");

const DATABASE_URL="postgres://synthetic.invalid:5432/siash";

test("PostgreSQL uses verified TLS and preserves supported URI options",()=>{
 const result=postgresConfig({DATABASE_URL:DATABASE_URL+"?sslmode=verify-full&application_name=siash"});
 assert.equal(result.ssl.rejectUnauthorized,true);
 assert.equal(typeof result.ssl.checkServerIdentity,"function");
 assert.equal(new URL(result.connectionString).searchParams.get("sslmode"),null);
 assert.equal(new URL(result.connectionString).searchParams.get("application_name"),"siash");
 const client=new Client(result);
 assert.equal(client.connectionParameters.ssl.rejectUnauthorized,true);
 assert.equal(typeof client.connectionParameters.ssl.checkServerIdentity,"function");
 assert.equal(client.connectionParameters.host,"synthetic.invalid");
 assert.equal(client.connectionParameters.database,"siash");
});

test("PostgreSQL rejects URI options that can replace TLS, destination or pool configuration",()=>{
 for(const options of ["sslmode=disable","sslmode=require","sslmode=no-verify","ssl=true","sslrootcert=ca","sslmode=verify-full&sslmode=disable","uselibpqcompat=true","host=127.0.0.1","port=5433","database=other","connectionString=other","SSLmode=verify-full","connectionTimeoutMillis=0","options=-csearch_path%3Dother","application_name=a&application_name=b"]){
  assert.throws(()=>postgresConfig({DATABASE_URL:DATABASE_URL+"?"+options}),/incompatíveis/);
 }
 assert.throws(()=>postgresConfig({DATABASE_URL,NODE_TLS_REJECT_UNAUTHORIZED:"0"}),/certificados/);
 assert.throws(()=>postgresConfig({DATABASE_URL,PGSSLMODE:"require"}),/verify-full/);
});

test("plaintext requires a loopback disposable database and is forbidden in production",()=>{
 const fixture={DATABASE_URL:"postgres://127.0.0.1/siash_ci?options=-csearch_path%3Dfixture",SIASH_ISOLATED_CI:"1",PGSSLMODE:"disable"};
 assert.equal(postgresConfig(fixture).ssl,false);
 for(const change of [{NODE_ENV:"production"},{RENDER:"true"},{SIASH_ISOLATED_CI:"0"},{DATABASE_URL},{DATABASE_URL:"postgres://127.0.0.1/other"}]){
  assert.throws(()=>postgresConfig({...fixture,...change}),/descartável/);
 }
 assert.throws(()=>postgresConfig({...fixture,DATABASE_URL:fixture.DATABASE_URL+"&sslmode=verify-full"}),/conflitantes/);
});

test("certificate identity is bound to the configured endpoint, not an alternate driver hostname",()=>{
 const ssl=postgresConfig({DATABASE_URL}).ssl;
 assert.equal(ssl.checkServerIdentity("other.invalid",{subjectaltname:"DNS:synthetic.invalid"}),undefined);
 assert.equal(ssl.checkServerIdentity("other.invalid",{subjectaltname:"DNS:other.invalid"}).code,"ERR_TLS_CERT_ALTNAME_INVALID");
});

test("malformed endpoint and private CA failures do not reveal connection strings",()=>{
 for(const u of ["not a URL","https://synthetic.invalid/db","postgres://%2Ftmp/db","postgres://synthetic.invalid","postgres://synthetic.invalid/db#fragment"]){
  assert.throws(()=>postgresConfig({DATABASE_URL:u}),/DATABASE_URL/);
 }
 assert.throws(()=>postgresConfig({DATABASE_URL,SIASH_POSTGRES_CA_FILE:"/nonexistent/siash-synthetic-ca.pem"}),/CA PostgreSQL/);
});

test("real TLS handshake uses trusted CA and rejects wrong hostname and unknown CA", {timeout:20000},async()=>{
 const {mkdtempSync,readFileSync,rmSync}=require("node:fs");
 const {tmpdir}=require("node:os");
 const {join}=require("node:path");
 const {execFileSync}=require("node:child_process");
 const tls=require("node:tls");
 const dir=mkdtempSync(join(tmpdir(),"siash-tls-fixture-"));
 let server;
 try{
  const cert=join(dir,"test.crt"),key=join(dir,"test.key");
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=synthetic.invalid","-addext","subjectAltName=DNS:synthetic.invalid","-keyout",key,"-out",cert],{stdio:"ignore"});
  server=tls.createServer({key:readFileSync(key),cert:readFileSync(cert)},socket=>socket.end());
  server.on("tlsClientError",()=>{});
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const handshake=cfg=>new Promise((resolve,reject)=>{
   const socket=tls.connect({host:"127.0.0.1",port:server.address().port,servername:"synthetic.invalid",...cfg.ssl});
   socket.once("error",reject);
   socket.once("secureConnect",()=>{const authorized=socket.authorized;socket.end();resolve(authorized);});
  });
  assert.equal(await handshake(postgresConfig({DATABASE_URL,SIASH_POSTGRES_CA_FILE:cert})),true);
  await assert.rejects(handshake(postgresConfig({DATABASE_URL:"postgres://wrong.invalid/siash",SIASH_POSTGRES_CA_FILE:cert})),{code:"ERR_TLS_CERT_ALTNAME_INVALID"});
  await assert.rejects(handshake(postgresConfig({DATABASE_URL})),{code:"DEPTH_ZERO_SELF_SIGNED_CERT"});
 }finally{
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  rmSync(dir,{recursive:true,force:true});
 }
});
