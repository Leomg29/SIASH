"use strict";
globalThis.lateShiftUI=(()=>{
 const root="/api/shift-recoveries",panel=document.getElementById("late-panel");
 const list=document.getElementById("late-list"),box=document.getElementById("late-author");
 const status={pending:"Pendente de análise",approved:"Aprovada e efetivada",rejected:"Rejeitada"};
 const local=t=>new Date(t).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"});
 const eq=cloudStatesEqual;
 let view=0,review=0;
 function add(parent,tag,text){
  const node=document.createElement(tag);
  node.textContent=text;node.style.overflowWrap="anywhere";
  if(tag==="article")node.style.cssText="padding:1em 0;border-bottom:1px solid #bbb;overflow-wrap:anywhere";
  if(tag==="pre")node.style.whiteSpace="pre-wrap";
  if(tag==="button")node.type="button";
  parent.append(node);return node;
 }
 function input(parent,label){
  const area=add(add(parent,"label",label),"textarea","");
  area.required=true;area.minLength=10;area.maxLength=1500;area.style.width="100%";return area;
 }
 function action(parent,title,current,fn,area){
  const button=add(parent,"button",title),msg=add(parent,"span","");
  button.onclick=async()=>{
   if(!current())return;
   if(area&&area.value.trim().length<10){msg.textContent=" Informe uma justificativa com pelo menos 10 caracteres.";area.focus();return}
   if(!confirm(title+"? O plantão encerrado permanecerá intacto."))return;
   button.disabled=true;
   try{await fn(area?.value.trim())}
   catch(e){if(current()){msg.textContent=" Sem confirmação. Atualize antes de tentar novamente. "+e.message;button.disabled=false}}
  };
 }
 const send=(path,data)=>cloudJson(root+path,{method:"POST",body:JSON.stringify(data)});
 async function digest(record){
  const sorted=JSON.stringify(record,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(sorted));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
 }
 function describe(parent,row){
  add(parent,"h4",status[row.status]+" · "+row.protocol);
  add(parent,"p","Solicitante autenticado: "+row.requester+" · Autoria offline declarada: "+row.original.author);
  add(parent,"p","Plantão "+row.shift_id+" · Ocorrência informada "+local(row.occurred_at)+" · Recebimento oficial "+local(row.received_at)+" (Brasília)");
  add(parent,"p","Justificativa: "+row.justification);
  add(parent,"p","SHA-256 · "+row.digest+" · Revisão de origem "+row.evidence.originRevision);
  if(row.reviewer)add(parent,"p","Decisão de "+row.reviewer+" em "+local(row.decided_at)+" · "+row.reason+(row.supplement_id?" · Complemento "+row.supplement_id:""));
 }
 async function refresh(){
  const id=++review,session=SESSION,token=SIASH_CLOUD.token;
  const current=()=>panel.open&&review===id&&SESSION===session&&token===SIASH_CLOUD.token;
  list.replaceChildren();
  try{
   const data=await cloudJson(root);
   if(!current())return;
   for(const key of Object.keys(status)){
    const rows=data.items.filter(r=>r.status===key);
    add(list,"h3",status[key]+" ("+rows.length+")");
    for(const row of rows){
     const item=add(list,"article","");describe(item,row);
     add(item,"pre",JSON.stringify(row.original,null,2));
     if(key!=="pending"||!data.canReview||row.requester===session.user)continue;
     const area=input(item,"Justificativa da decisão");
     for(const [choice,label] of [["approved","Aprovar e efetivar"],["rejected","Rejeitar"]])
      action(item,label,current,async reason=>{
       await send("/"+row.protocol+"/decision",{status:choice,reason,digest:row.digest});
       if(current())await refresh();
      },area);
    }
   }
  }catch(e){if(current())add(list,"p","Consulta indisponível. Entre novamente ou atualize.")}
 }
 // Reverse only the exact audit deltas. Any unexplained edit keeps the whole draft.
 function covered(d,records){
  const copy=structuredClone(d.state);
  for(const {key,record:r} of [...records].reverse()){
   if(!eq(copy[key].pop(),r))return false;
   if(r.kind==="event"){
    const {kind,author,shiftId,recordId,occurredAt,episodeId,...event}=r;
    const i=copy.events.findIndex(x=>eq(x,event));if(i<0)return false;
    copy.events.splice(i,1);
   }else if(r.kind==="checklist"){
    const c=copy.checklist[r.index];
    if(!c||c.text!==r.text||c.status!==r.newStatus)return false;
    c.status=r.previousStatus;
   }else if(r.kind==="care"){
    if(!eq(copy.care[r.bed],r.next))return false;
    if(r.previous===null)delete copy.care[r.bed];else copy.care[r.bed]=r.previous;
   }else return false;
  }
  for(const key of ["shiftEvents","checklistHistory","careHistory","shiftHistory"])
   if(d.baseState[key]===undefined&&copy[key]?.length===0)delete copy[key];
  return eq(copy,d.baseState);
 }
 function protectedExport(d,current){
  document.getElementById("cloud-conflict-export").hidden=true;
  const details=add(box,"details","");
  add(details,"summary","Exportar cópia criptografada do rascunho");
  add(details,"p","Guarde a senha separadamente. Sem ela a cópia não poderá ser lida. O arquivo inclui toda a versão local.");
  function password(text){
   const input=add(add(details,"label",text),"input","");
   input.type="password";input.autocomplete="new-password";input.minLength=12;return input;
  }
  const first=password("Senha de pelo menos 12 caracteres"),second=password("Repita a senha");
  action(details,"Salvar cópia criptografada",current,async()=>{
   if(first.value.length<12||first.value!==second.value)throw Error("Verifique as senhas.");
   const bytes=new TextEncoder();
   const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
   const material=await crypto.subtle.importKey("raw",bytes.encode(first.value),"PBKDF2",false,["deriveKey"]);
   first.value=second.value="";
   const kdf={name:"PBKDF2",hash:"SHA-256",iterations:600000,salt};
   const key=await crypto.subtle.deriveKey(kdf,material,{name:"AES-GCM",length:256},false,["encrypt"]);
   const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,bytes.encode(JSON.stringify(d)));
   if(!current())return;
   const envelope=JSON.stringify({version:1,kdf:{...kdf,salt:[...salt]},cipher:"AES-256-GCM",iv:[...iv],ciphertext:[...new Uint8Array(encrypted)]});
   const link=document.createElement("a");link.download="siash-recuperacao.json";
   link.href=URL.createObjectURL(new Blob([envelope],{type:"application/json"}));
   link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
   details.open=false;
  });
 }
 async function author(d,remote,valid){
  const id=++view,current=()=>id===view&&valid();
  box.replaceChildren();
  protectedExport(d,current);
  add(box,"h3","Plantão de origem · "+d.state.shiftId);
  const proof=d.shiftProof,base=d.baseState;
  const records=[];
  for(const key of ["shiftEvents","checklistHistory","careHistory"])
   for(const record of (d.state[key]||[]).slice(base?.[key]?.length||0))records.push({key,record});
  if(!records.length||!proof||proof.origin.user!==SESSION.user||proof.origin.shiftId!==d.state.shiftId||
   base?.shiftId!==d.state.shiftId||!remote.shiftHistory?.some(h=>h?.shiftId===d.state.shiftId&&h.id)){
   add(box,"p","Origem não comprovada. Preserve a cópia e solicite conferência à supervisão.");return;
  }
  try{
   const {items}=await cloudJson(root);
   if(!current())return;
   let complete=true;
   for(const {record:r} of records){
    const item=add(box,"article","");
    add(item,"pre",JSON.stringify(r,null,2));
    if(!r?.recordId||r.author!==d.user||r.shiftId!==base.shiftId||r.bed&&!r.episodeId){
     add(item,"p","Identidade ou episódio não comprovado. Registro preservado para análise.");complete=false;continue;
    }
    const hash=await digest(r);
    if(!current())return;
    const row=items.find(x=>x.record_id===r.recordId&&x.requester===d.user);
    if(row){
     describe(item,row);
     if(row.digest!==hash||!eq(row.original,r)||row.shift_id!==base.shiftId||row.status!=="approved"||!row.supplement_id)complete=false;
     continue;
    }
    complete=false;
    const area=input(item,"Justificativa da recuperação");
    action(item,"Solicitar recuperação tardia",current,async justification=>{
     await send("",{original:r,digest:hash,proof,justification});
     if(current())await author(d,remote,valid);
    },area);
   }
   if(complete&&covered(d,records)){
    action(box,"Confirmar recuperação e arquivar rascunho",current,async()=>{
     if(!navigator.locks?.request)throw Error("Web Locks indisponível. Rascunho mantido.");
     const session=SESSION,generation=SIASH_CLOUD.editGeneration;
     const latest=await cloudJson(root);
     if(!current())return;
     for(const {record:r} of records){
      const receipt=items.find(x=>x.record_id===r.recordId&&x.requester===d.user);
      if(!receipt||!latest.items.some(x=>eq(x,receipt)))throw Error("Confirmação divergente.");
     }
     const central=await cloudConflictRead();
     if(!current()||!central?.payload?.state||!Number.isSafeInteger(central.revision))return;
     const ok=await cloudPendingLocked(()=>{
      if(!current()||session!==SESSION||!eq(d,cloudPending({strict:true})))return false;
      const key=cloudDraftKey(d),entry=readCloudDraft(key);
      if(!entry||!eq(entry.draft,d))return false;
      const archive=SIASH_PENDING_KEY+":retained:"+cloudDraftHash(d.user)+":"+cloudDraftHash(entry.raw);
      if(localStorage.getItem(archive)===null)localStorage.setItem(archive,entry.raw);
      if(localStorage.getItem(archive)!==entry.raw||localStorage.getItem(key)!==entry.raw)return false;
      localStorage.removeItem(key);
      return localStorage.getItem(key)===null;
     });
     if(!ok)throw Error("Confira as versões locais.");
     if(session===SESSION&&generation===SIASH_CLOUD.editGeneration){
      const remaining=cloudPending({strict:true});
      if(remaining?.user===SESSION.user){
       S=structuredClone(remaining.state);cloudRestoreDraftBase(remaining);SIASH_CLOUD.conflict=true;
      }else if(!remaining){
       S=structuredClone(central.payload.state);SIASH_CLOUD.revision=central.revision;
       cloudSetBase(S);SIASH_CLOUD.conflict=false;cloudConfirmationRequired=false;
      }
      normalize();localStorage.setItem(STORE,JSON.stringify(S));renderAll();
      box.replaceChildren();document.getElementById("cloud-conflict-panel").hidden=true;
      updateCloudReview();cloudContextNotice("Complemento confirmado. Cópia original arquivada.");
     }
    });
   }else add(box,"p","Rascunho integral preservado. Use Consultar versão atual do servidor para acompanhar a decisão.");
  }catch(e){if(current())add(box,"p","Conferência indisponível. Rascunho preservado.")}
 }
 document.getElementById("late-open").onclick=()=>{panel.showModal();void refresh()};
 document.getElementById("late-refresh").onclick=refresh;
 panel.onclose=()=>{review++;list.replaceChildren()};
 function reset(){view++;box.replaceChildren();document.getElementById("cloud-conflict-export").hidden=false}
 return {author,reset,logout(){
  if(SIASH_CLOUD.token)void cloudJson(root+"/logout",{method:"POST",keepalive:true}).catch(()=>cloudContextNotice("Saída local. Revogação remota não confirmada."));
  reset();review++;panel.close();list.replaceChildren();document.getElementById("cloud-conflict-panel").hidden=true;
 }};
})();
