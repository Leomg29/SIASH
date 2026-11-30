"use strict";
const TZ="America/Sao_Paulo";
const NOTE="Fechamento do censo exclusivamente mediante conferência manual";
const parts=(date)=>Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).formatToParts(date).filter(x=>x.type!=="literal").map(x=>[x.type,x.value]));
function dateInBrazil(now){const p=parts(now);return p.year+"-"+p.month+"-"+p.day}
function previousDate(today){const d=new Date(today+"T12:00:00Z");d.setUTCDate(d.getUTCDate()-1);return d.toISOString().slice(0,10)}
function midnightBrazilUtc(today){
 // Find the exact UTC instant for local midnight without assuming a fixed UTC offset.
 const target=today+" 00";
 const rough=Date.parse(today+"T03:00:00Z");
 for(let delta=-12*60;delta<=12*60;delta++){
  const time=rough+delta*60000,p=parts(new Date(time));
  if(p.year+"-"+p.month+"-"+p.day+" "+p.hour===target){
   // The first minute of the local midnight hour.
   return new Date(time);
  }
 }
 throw new Error("Não foi possível resolver meia-noite em America/Sao_Paulo");
}
const validCount=value=> (typeof value==="number"||typeof value==="string"&&/^(0|[1-9]|10)$/.test(value))&&Number.isSafeInteger(Number(value))&&Number(value)>=0&&Number(value)<=10;
function decideMidnightClosure({daily,referenceDate,admissionRecord,now=new Date()}){
 const today=dateInBrazil(now);
 if(referenceDate!==previousDate(today))return {status:"skip",reason:"Somente o último dia encerrado é elegível."};
 if(!daily)return {status:"pending",reason:"Lançamento diário ausente: conferência manual necessária."};
 const conference=daily.censusConference;
 if(conference&&conference.referenceDate===referenceDate&&validCount(conference.count)&&validCount(daily.internados)&&Number(conference.count)===Number(daily.internados)&&
    typeof conference.responsible==="string"&&conference.responsible.trim()&&
    typeof conference.registeredAt==="string"&&conference.registeredAt.trim()!==""&&Number.isFinite(Date.parse(conference.registeredAt)))
  return {status:"manual",referenceDate,registeredAt:conference.registeredAt,responsible:conference.responsible,reason:"Conferência manual válida registrada para a data de referência."};
 if(conference)return {status:"pending",reason:"Conferência anterior não corresponde à data ou à contagem atual; revisar manualmente."};
 return {status:"pending",reason:"Fechamento exclusivamente manual: registre a conferência do censo com responsável e contagem válida."};
}
// Share only in-flight reads. Each later request can observe a new manual conference.
function createMidnightReconciliation(loadDaily){
 let active;
 return async function reconcile(now=new Date()){
  const referenceDate=previousDate(dateInBrazil(now));
  while(active){
   if(active.referenceDate===referenceDate)return active.result;
   // At the civil-day boundary, finish the previous reference before starting another.
   await active.result.catch(()=>{});
  }
  const result=Promise.resolve().then(()=>loadDaily(referenceDate))
   .then(daily=>({...decideMidnightClosure({daily,referenceDate,now}),referenceDate}))
   .finally(()=>{active=undefined;});
  active={referenceDate,result};
  return result;
 };
}
module.exports={TZ,NOTE,dateInBrazil,previousDate,midnightBrazilUtc,decideMidnightClosure,createMidnightReconciliation};
