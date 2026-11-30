"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {postgresConfig}=require("../postgres-config.cjs");

const DATABASE_URL="postgres://synthetic.invalid:5432/siash";

test("PostgreSQL uses a verified TLS connection and preserves unrelated URI options",()=>{
 const result=postgresConfig({DATABASE_URL:DATABASE_URL+"?sslmode=verify-full&application_name=siash"});
 assert.equal(result.ssl.rejectUnauthorized,true);
 assert.equal(typeof result.ssl.checkServerIdentity,"function");
 assert.equal(new URL(result.connectionString).searchParams.get("sslmode"),null);
 assert.equal(new URL(result.connectionString).searchParams.get("application_name"),"siash");
});

test("PostgreSQL rejects URI options that can replace the TLS or destination configuration",()=>{
 for(const options of ["sslmode=disable","sslmode=require","sslmode=no-verify","ssl=true","sslrootcert=ca","sslmode=verify-full&sslmode=disable","uselibpqcompat=true","host=127.0.0.1"]){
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
});
