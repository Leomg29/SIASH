"use strict";

const {readFileSync}=require("node:fs");
const {checkServerIdentity}=require("node:tls");
const {isIP}=require("node:net");

function postgresConfig(env=process.env){
 const connection=env.DATABASE_URL;
 let url;
 try{url=new URL(connection);}catch{throw new Error("DATABASE_URL ausente ou inválida.");}
 const host=url.hostname.replace(/^\[|\]$/g,"");
 if(!["postgres:","postgresql:"].includes(url.protocol)||
    (!isIP(host)&&!/^([a-z0-9-]+\.)*[a-z0-9-]+$/i.test(host))||!url.pathname.slice(1)||url.hash){
  throw new Error("DATABASE_URL deve identificar um servidor PostgreSQL.");
 }
 const isolated=env.SIASH_ISOLATED_CI==="1"&&env.NODE_ENV!=="production"&&!env.RENDER&&
  host==="127.0.0.1"&&url.pathname==="/siash_ci";
 const unencrypted=env.PGSSLMODE==="disable";
 if(unencrypted&&!isolated)throw new Error("PostgreSQL sem TLS é permitido apenas no banco descartável de testes.");
 // node-postgres merges URI options after the explicit config. Permit only the
 // options we actually support, not arbitrary SSL, destination or pool overrides.
 for(const key of url.searchParams.keys()){
  if(url.searchParams.getAll(key).length===1&&
     ((key==="sslmode"&&url.searchParams.get(key)==="verify-full")||
      key==="application_name"||(isolated&&key==="options")))continue;
  throw new Error("DATABASE_URL contém opções incompatíveis com a política PostgreSQL do SIASH.");
 }
 if(!unencrypted&&env.PGSSLMODE&&env.PGSSLMODE!=="verify-full")throw new Error("Use PGSSLMODE=verify-full ou deixe a variável vazia.");
 if(!unencrypted&&env.NODE_TLS_REJECT_UNAUTHORIZED==="0")throw new Error("A validação de certificados deve permanecer habilitada.");
 if(unencrypted&&url.searchParams.has("sslmode"))throw new Error("Modos TLS conflitantes no teste isolado.");
 url.searchParams.delete("sslmode");
 const ssl=unencrypted?false:{rejectUnauthorized:true,checkServerIdentity:(_hostname,certificate)=>checkServerIdentity(host,certificate)};
 if(ssl&&env.SIASH_POSTGRES_CA_FILE){
  try{
   ssl.ca=readFileSync(env.SIASH_POSTGRES_CA_FILE,"utf8");
   if(!ssl.ca.includes("-----BEGIN CERTIFICATE-----"))throw new Error("Invalid CA");
  }catch{throw new Error("Não foi possível ler a CA PostgreSQL configurada.");}
 }
 return {connectionString:url.toString(),ssl,sslnegotiation:"postgres",connectionTimeoutMillis:5000};
}

module.exports={postgresConfig};
