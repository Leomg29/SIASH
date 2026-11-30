"use strict";

const {readFileSync}=require("node:fs");
const {checkServerIdentity}=require("node:tls");

function postgresConfig(env=process.env){
 const connection=env.DATABASE_URL;
 let url;
 try{url=new URL(connection);}catch{throw new Error("DATABASE_URL ausente ou inválida.");}
 if(!["postgres:","postgresql:"].includes(url.protocol)||!url.hostname){
  throw new Error("DATABASE_URL deve identificar um servidor PostgreSQL.");
 }

 // node-postgres can replace the whole ssl object with parameters from the URI.
 for(const key of url.searchParams.keys()){
  if(key==="sslmode"&&url.searchParams.getAll(key).length===1&&url.searchParams.get(key)==="verify-full")continue;
  if(/^(ssl|uselibpqcompat|host$|hostaddr$|port$|dbname$|connectionstring$)/i.test(key)){
   throw new Error("DATABASE_URL contém opções incompatíveis com a política PostgreSQL do SIASH.");
  }
 }
 const isolated=env.SIASH_ISOLATED_CI==="1"&&env.NODE_ENV!=="production"&&!env.RENDER&&
  url.hostname==="127.0.0.1"&&url.pathname==="/siash_ci";
 const unencrypted=env.PGSSLMODE==="disable";
 if(unencrypted&&!isolated)throw new Error("PostgreSQL sem TLS é permitido apenas no banco descartável de testes.");
 if(!unencrypted&&env.PGSSLMODE&&env.PGSSLMODE!=="verify-full")throw new Error("Use PGSSLMODE=verify-full ou deixe a variável vazia.");
 if(!unencrypted&&env.NODE_TLS_REJECT_UNAUTHORIZED==="0")throw new Error("A validação de certificados deve permanecer habilitada.");
 if(unencrypted&&url.searchParams.has("sslmode"))throw new Error("Modos TLS conflitantes no teste isolado.");
 url.searchParams.delete("sslmode");
 const host=url.hostname.replace(/^\[|\]$/g,"");
 const ssl=unencrypted?false:{rejectUnauthorized:true,checkServerIdentity:(_hostname,certificate)=>checkServerIdentity(host,certificate)};
 if(ssl&&env.SIASH_POSTGRES_CA_FILE){
  try{ssl.ca=readFileSync(env.SIASH_POSTGRES_CA_FILE,"utf8");}
  catch{throw new Error("Não foi possível ler a CA PostgreSQL configurada.");}
 }
 return {connectionString:url.toString(),ssl,connectionTimeoutMillis:1500};
}

module.exports={postgresConfig};
