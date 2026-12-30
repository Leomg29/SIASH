"use strict";
const normalize=value=>String(value||"").trim();
function validateDietIdentityRename({beds,bedNumber,episodeId,previousIdentifier,newIdentifier,reason}){
 const bed=Array.isArray(beds)?beds.find(item=>Number(item?.n)===Number(bedNumber)):null;
 const oldName=normalize(previousIdentifier),nextName=normalize(newIdentifier),why=normalize(reason);
 if(!Number.isInteger(Number(bedNumber))||Number(bedNumber)<1||Number(bedNumber)>10||typeof episodeId!=="string"||!/^[0-9a-f-]{36}$/i.test(episodeId)||oldName.length<1||oldName.length>120||nextName.length<2||nextName.length>120||oldName===nextName||why.length<10||why.length>1000)return {ok:false,code:"DIET_IDENTITY_CHANGE_INVALID",status:422};
 if(!bed||bed.status!=="Ocupado"||bed.episodeId!==episodeId||normalize(bed.rn)!==oldName)return {ok:false,code:"DIET_IDENTITY_OCCUPANCY_CHANGED",status:409};
 const normalized=nextName.toLocaleLowerCase("pt-BR");
 if(beds.some(item=>item!==bed&&item?.status==="Ocupado"&&normalize(item.rn).toLocaleLowerCase("pt-BR")===normalized))return {ok:false,code:"DIET_IDENTITY_DUPLICATE_OCCUPANT",status:422};
 return {ok:true,bed};
}
module.exports={validateDietIdentityRename};