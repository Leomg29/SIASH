"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {validateDietIdentityRename}=require("../diet-identity.cjs");

test("provisional newborn name changes without creating a new admission episode",()=>{
 const beds=Array.from({length:10},(_,i)=>({n:i+1,status:"Livre",rn:""}));
 const episodeId="a1234567-b123-4123-8123-123456789abc";
 Object.assign(beds[2],{status:"Ocupado",rn:"RN DE MARIA APARECIDA",episodeId});
 const input={beds,bedNumber:3,episodeId,previousIdentifier:"RN DE MARIA APARECIDA",newIdentifier:"ANA BEATRIZ DA SILVA",reason:"Registro civil apresentado e conferido pela equipe."};
 assert.equal(validateDietIdentityRename(input).ok,true);
 const renamed=structuredClone(beds);renamed[2].rn=input.newIdentifier;
 assert.equal(renamed[2].episodeId,episodeId);
 assert.equal(validateDietIdentityRename({...input,beds:renamed}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
 assert.equal(validateDietIdentityRename({...input,newIdentifier:"RN DE MARIA APARECIDA"}).code,"DIET_IDENTITY_CHANGE_INVALID");
 const duplicate=structuredClone(beds);duplicate[3]={n:4,status:"Ocupado",rn:"Ana Beatriz da Silva",episodeId:"b1234567-b123-4123-8123-123456789abc"};
 assert.equal(validateDietIdentityRename({...input,beds:duplicate}).code,"DIET_IDENTITY_DUPLICATE_OCCUPANT");
 const legacy=structuredClone(beds);delete legacy[2].episodeId;
 assert.equal(validateDietIdentityRename({...input,beds:legacy}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
});

test("identity rename rejects a changed bed, old label, or episode token",()=>{
 const beds=Array.from({length:10},(_,i)=>({n:i+1,status:"Livre",rn:""}));
 const episodeId="c1234567-b123-4123-8123-123456789abc";
 beds[4]={n:5,status:"Ocupado",rn:"RN DE JULIANA",episodeId};
 const base={beds,bedNumber:5,episodeId,previousIdentifier:"RN DE JULIANA",newIdentifier:"MIGUEL HENRIQUE",reason:"Certidão apresentada e conferida pela equipe."};
 assert.equal(validateDietIdentityRename(base).ok,true);
 assert.equal(validateDietIdentityRename({...base,bedNumber:6}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
 assert.equal(validateDietIdentityRename({...base,previousIdentifier:"RN DE OUTRA MÃE"}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
 assert.equal(validateDietIdentityRename({...base,episodeId:"d1234567-b123-4123-8123-123456789abc"}).code,"DIET_IDENTITY_OCCUPANCY_CHANGED");
});
