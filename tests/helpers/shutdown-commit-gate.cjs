"use strict";

// Loaded by the isolated test subprocess only. Pause the state write at a
// deterministic commit boundary without adding a hook to production code.
const {Client}=require("pg");
const {existsSync}=require("node:fs");
const {setTimeout:delay}=require("node:timers/promises");

if(process.env.SIASH_ISOLATED_CI!=="1"||
   process.env.DATABASE_URL!=="postgres://siash_ci:siash_ci@127.0.0.1:5432/siash_ci"){
 throw new Error("Isolated PostgreSQL required");
}

const query=Client.prototype.query;
const stateWriters=new WeakSet();
async function gate(){
 console.log("SIASH_TEST_COMMIT_GATE");
 while(!existsSync(process.env.SIASH_TEST_GATE_FILE))await delay(20);
}
Client.prototype.query=function(statement,...args){
 const sql=typeof statement==="string"?statement:statement?.text;
 if(sql?.startsWith("INSERT INTO siash_state_history"))stateWriters.add(this);
 if(sql?.toUpperCase()!=="COMMIT"||!stateWriters.delete(this))return query.call(this,statement,...args);
 return (async()=>{
  if(process.env.SIASH_TEST_GATE_AT==="before")await gate();
  const result=await query.call(this,statement,...args);
  if(process.env.SIASH_TEST_GATE_AT==="after")await gate();
  return result;
 })();
};
