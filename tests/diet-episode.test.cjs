"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {validateDietMutation} = require("../diet-map-integrity.cjs");

test("a previous admission's diet cannot be issued for a reused RN identifier", () => {
 const beds = [{n:1,status:"Ocupado",rn:"RN-SINTETICO",episodeId:"current"}];
 const rows = Array.from({length:10},(_,i)=>({
  bed:i+1,rn:i?"":"RN-SINTETICO",episodeId:i?null:"previous",
  mode:"unica",milk1:i?"":"LHP",vol1:i?"":"20",milk2:"",vol2:"",interval:"",note:""
 }));
 const map = {date:"2026-11-30",status:"emitido",rows,author:"Fixture",checked:true,
  issuedBy:"fixture",issuedAt:"2026-11-30T12:00:00Z"};
 assert.equal(validateDietMutation({beds},{beds,dietMaps:[map]},"fixture"),"DIET_EPISODE_CHANGED");
 const legacyBeds=beds.map(({episodeId,...bed})=>bed);
 assert.equal(validateDietMutation({beds:legacyBeds},{beds:legacyBeds,dietMaps:[map]},"fixture"),"DIET_EPISODE_UNCONFIRMED");
});

test("the server establishes episodes on committed admissions and ignores browser claims", () => {
 const {stampDietEpisodes} = require("../diet-episode.cjs");
 const free={n:1,status:"Livre",rn:""};
 const occupied={...free,status:"Ocupado",rn:"RN-SINTETICO"};
 const newAdmission={beds:[{...occupied,episodeId:"untrusted"}]};
 stampDietEpisodes({beds:[free]},newAdmission);
 const first=newAdmission.beds[0].episodeId;
 assert.match(first,/^[0-9a-f-]{36}$/);
 const retained={beds:[{...occupied,episodeId:"changed-in-browser"}]};
 stampDietEpisodes(newAdmission,retained);
 assert.equal(retained.beds[0].episodeId,first);
 const discharge={beds:[{...free,episodeId:first}]};
 stampDietEpisodes(retained,discharge);
 assert.equal(discharge.beds[0].episodeId,undefined);
 const readmission={beds:[{...occupied,episodeId:first}]};
 stampDietEpisodes(discharge,readmission);
 assert.notEqual(readmission.beds[0].episodeId,first);
 const legacy={beds:[{...occupied,episodeId:first}]};
 stampDietEpisodes({beds:[occupied]},legacy);
 assert.equal(legacy.beds[0].episodeId,undefined);
});
