/* SIASH Mapa de Dietas — rascunho clínico; não prescreve nem altera volumes automaticamente. */
(function(){
const $d=id=>document.getElementById(id);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const dateNow=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const emptyRow=(n,rn="",episodeId=null)=>({bed:n,rn,episodeId,mode:"unica",milk1:"",vol1:"",milk2:"",vol2:"",interval:"",note:""});
const MILK_OPTIONS=["Neocate","Pregomin","Aptamil Pré","Aptamil 1","LHP"];
const milkSelect=(i,k,value)=>{
 const current=String(value||"").trim();
 const options=current&&!MILK_OPTIONS.includes(current)?[current,...MILK_OPTIONS]:MILK_OPTIONS;
 return '<select id="diet-'+i+'-'+k+'" aria-label="Leito '+(i+1)+' · Fórmula '+(k==='milk1'?'1':'2')+'"><option value="">Selecione a fórmula</option>'+options.map(v=>'<option value="'+esc(v)+'" '+(current===v?'selected':'')+'>'+esc(v)+(v===current&&!MILK_OPTIONS.includes(v)?' (registro anterior)':'')+'</option>').join("")+"</select>";
};
const occupied=b=>b&&b.status==="Ocupado"&&String(b.rn||"").trim();
const currentBed=n=>S.beds.find(b=>Number(b.n)===n);
const currentRows=()=>Array.from({length:10},(_,i)=>{
 const bed=currentBed(i+1);
 return occupied(bed)?emptyRow(i+1,bed.rn.trim(),bed.episodeId??null):emptyRow(i+1);
});
const mapList=()=>Array.isArray(S.dietMaps)?S.dietMaps:[];
let draft=null,loadedUser=null,loadedMap=null;
const selected=()=>($d("diet-date")?.value||dateNow());
function load(){
 const date=selected(),saved=mapList().find(m=>m.date===date);
 loadedUser=SESSION.user;loadedMap=JSON.stringify(saved||null);
 if(saved){draft=JSON.parse(JSON.stringify(saved));reconcileBeds();}
 else {
  const prior=mapList().filter(m=>m.date<date&&m.status==="emitido").sort((a,b)=>b.date.localeCompare(a.date))[0];
  const rows=prior?JSON.parse(JSON.stringify(prior.rows)):currentRows();
  draft={date,status:"rascunho",source:prior?.date||null,rows,author:"",checked:false};
 }
 reconcileBeds();
 render();
}
// A continuidade depende da identidade oficial da internação.
function reconcileBeds(){
 if(!draft)return false;
 const original=draft.rows||[];
 const current=currentRows();
 const byEpisode=new Map();
 for(const row of original){
  const id=row.episodeId;
  if(id)byEpisode.set(id,byEpisode.has(id)?null:row);
 }
 const next=current.map(row=>{
  const source=row.episodeId&&byEpisode.get(row.episodeId);
  return source?{...source,rn:row.rn,bed:row.bed}:row;
 });
 const changed=next.some((row,i)=>{
  const old=original[i];
  return !old||!cloudStatesEqual({...old,episodeId:old.episodeId??null},row);
 });
 if(changed){
  draft.rows=next;
  if(draft.status==="emitido"){
   // A emissão anterior permanece no histórico; alterações assistenciais exigem nova conferência.
   draft.status="rascunho";draft.issuedAt=null;draft.checked=false;
   draft.source=draft.date;
  }else draft.checked=false;
 }
 return changed;
}
function read(){
 if(!draft)return;
 draft.rows.forEach((r,i)=>{
  const prefix="diet-"+i+"-";
  for(const k of ["rn","mode","milk1","vol1","milk2","vol2","interval","note"]){const e=$d(prefix+k);if(e)r[k]=e.value;}
 });
 for(const row of draft.rows){
  if(row.mode==="unica")row.milk2="";
  if(row.mode!=="transicao")row.vol2="";
 }
 draft.author=$d("diet-author").value.trim();
 draft.checked=$d("diet-check").checked;
}
function validate(){
 if(draft.rows.some(row=>row.rn&&!row.episodeId))return "Há leito ocupado sem internação confirmada no servidor. Confira com a equipe autorizada antes de emitir.";
 if(S.beds.filter(occupied).some(b=>!draft.rows.some(row=>row.bed===Number(b.n)&&row.rn===String(b.rn).trim())))return "Há identificação indisponível ou ambígua na ocupação. Confira os leitos.";
 if(!draft.author)return "Informe o responsável pela elaboração.";
 if(!draft.checked)return "Confirme a conferência com a prescrição vigente.";
 for(const r of draft.rows){
  if(!r.rn){
   if([r.milk1,r.vol1,r.milk2,r.vol2].some(value=>String(value||"").trim()))return "Leito "+r.bed+": não informe fórmula ou volume sem identificação de RN.";
   continue;
  }
  if(!r.milk1&&!r.vol1&&!r.milk2&&!r.vol2)continue; // RN sem dieta registrada
  const a=Number(r.vol1),b=Number(r.vol2);
  if(!r.milk1||!r.vol1||!Number.isFinite(a)||a<=0)return "Leito "+r.bed+": informe primeira fórmula e volume válido.";
  if(!r.interval.trim())return "Leito "+r.bed+": informe o intervalo conforme a prescrição vigente.";
  if(r.mode!=="unica"&&(!r.milk2||r.milk1.trim().toLowerCase()===r.milk2.trim().toLowerCase()))return "Leito "+r.bed+": informe duas fórmulas distintas.";
  if(r.mode==="transicao"&&(!r.vol2||!Number.isFinite(b)||b<=0))return "Leito "+r.bed+": informe o volume da segunda fórmula.";
 }
 return "";
}
function hasDiet(r){return !!(String(r.milk1||"").trim()&&Number(r.vol1)>0);}
function renderHistory(){
 const saved=mapList().find(map=>map.date===draft.date&&map.status==="emitido");
 const history=(Array.isArray(S.dietMapHistory)?S.dietMapHistory:[]).filter(map=>map?.date===draft.date);
 if(saved&&draft.status!=="emitido")history.push(saved);
 $d("diet-history").innerHTML=history.map(map=>{
  const rows=(Array.isArray(map.rows)?map.rows:[]).filter(row=>row?.rn).map(row=>
   "<li>Leito "+esc(row.bed)+" · "+esc(row.rn)+" · "+esc(row.mode)+" · "+
   esc(row.milk1)+" "+esc(row.vol1)+" · "+esc(row.milk2)+" "+esc(row.vol2)+" · "+esc(row.interval)+"</li>"
  ).join("");
  return "<p>"+esc(map.issuedAt)+" · "+esc(map.author)+"</p><ul>"+rows+"</ul>";
 }).join("")||"<p>Sem emissões arquivadas para esta data.</p>";
}
function bedPresentation(r){
 const bed=currentBed(r.bed);
 const isOccupied=bed?.status==="Ocupado";
 const isFree=bed?.status==="Livre";
 return {
  rowClass:isOccupied?"diet-row-occupied":isFree?"diet-row-free":"diet-row-unavailable",
  status:isOccupied?(r.rn?(r.episodeId?"Ocupado":"Ocupado · identidade pendente"):"Ocupado · identificação indisponível"):isFree?"Livre":bed?.status||"Situação indisponível"
 };
}
function refreshBedPresentation(){
 // Livre/bloqueado podem mudar sem alterar a linha clínica; não recrie campos em edição.
 const rows=$d("diet-rows")?.rows;
 if(!rows)return;
 draft.rows.forEach((r,i)=>{
  const row=rows[i];if(!row)return;
  const {rowClass,status}=bedPresentation(r);
  row.className=rowClass;
  const label=row.querySelector(".diet-bed-status");
  if(label&&label.textContent!==status)label.textContent=status;
 });
}
function renderDietIdentityRename(){
 const select=$d("diet-identity-bed"),current=$d("diet-identity-current"),button=$d("diet-identity-rename"),status=$d("diet-identity-status");
 if(!select||!current||!button)return;
 const eligible=(S.beds||[]).filter(b=>b?.status==="Ocupado"&&b.episodeId&&String(b.rn||"").trim());
 const prior=select.value;
 select.innerHTML='<option value="">Selecione</option>'+eligible.map(b=>'<option value="'+Number(b.n)+'">Leito '+String(b.n).padStart(2,"0")+' · '+esc(b.rn.trim())+'</option>').join("");
 if(eligible.some(b=>String(b.n)===prior))select.value=prior;
 const chosen=eligible.find(b=>String(b.n)===select.value);
 current.value=chosen?String(chosen.rn).trim():"";
 const allowed=["operational","clinical_supervisor"].includes(SESSION.role);
 const synchronized=!!(SIASH_CLOUD.enabled&&SIASH_CLOUD.token&&!SIASH_CLOUD.syncing&&!SIASH_CLOUD.conflict&&!cloudPending()&&Number.isSafeInteger(SIASH_CLOUD.revision)&&cloudBaseUser===SESSION.user&&cloudStatesEqual(S,cloudBaseSnapshot));
 button.disabled=!allowed||!chosen||!synchronized;
 if(status&&!allowed)status.textContent="Ação disponível para usuários operacionais e supervisores clínicos.";
 else if(status&&!synchronized)status.textContent="Atualização bloqueada: confirme a sincronização com o servidor.";
 else if(status&&!eligible.length)status.textContent="Não há internação confirmada elegível para atualização de nome.";
 else if(status)status.textContent="A atualização preservará o identificador técnico do mesmo episódio.";
}
async function renameDietEpisodeIdentity(){
 const select=$d("diet-identity-bed"),current=$d("diet-identity-current"),next=$d("diet-identity-new"),reason=$d("diet-identity-reason"),status=$d("diet-identity-status"),button=$d("diet-identity-rename");
 const bedNumber=Number(select?.value),bed=(S.beds||[]).find(b=>Number(b.n)===bedNumber);
 const oldName=String(bed?.rn||"").trim(),newName=String(next?.value||"").trim(),justification=String(reason?.value||"").trim();
 if(!bed||bed.status!=="Ocupado"||!bed.episodeId||!oldName||oldName!==String(current?.value||"").trim())return alert("A ocupação mudou ou a internação ainda não tem identidade técnica confirmada. Atualize e confira o leito.");
 if(newName.length<2||newName.length>120||newName===oldName)return alert("Informe o nome definitivo, diferente da identificação atual, com até 120 caracteres.");
 if(justification.length<10||justification.length>1000)return alert("Informe justificativa entre 10 e 1000 caracteres.");
 if(!["operational","clinical_supervisor"].includes(SESSION.role))return alert("Perfil sem autorização para atualizar a identificação.");
 if(!SIASH_CLOUD.token||SIASH_CLOUD.syncing||SIASH_CLOUD.conflict||cloudPending()||cloudBaseUser!==SESSION.user||!Number.isSafeInteger(SIASH_CLOUD.revision)||!cloudStatesEqual(S,cloudBaseSnapshot))return alert("Sincronização pendente ou revisão não confirmada. Preserve os dados e atualize a sessão.");
 if(!confirm("Confirma que o registro civil foi apresentado e conferido pela equipe? O nome será atualizado no mesmo episódio, sem alta ou nova admissão."))return;
 button.disabled=true;if(status)status.textContent="Registrando atualização auditada no servidor…";
 const sessionUser=SESSION.user,base=SIASH_CLOUD.revision,episodeId=bed.episodeId;
 try{
  const result=await cloudJson("/api/diet/episodes/identity",{method:"POST",body:JSON.stringify({bed_number:bedNumber,episode_id:episodeId,previous_identifier:oldName,new_identifier:newName,reason:justification,base_revision:base})});
  if(!result.ok||result.bed_number!==bedNumber||result.episode_id!==episodeId||result.previous_identifier!==oldName||result.new_identifier!==newName||result.changed_by!==sessionUser||!Number.isSafeInteger(result.revision)||result.revision!==base+1)throw Error("Resposta da atualização não pôde ser validada.");
  const live=(S.beds||[]).find(b=>Number(b.n)===bedNumber);
  if(SESSION.user!==sessionUser||!live||live.status!=="Ocupado"||live.episodeId!==episodeId||String(live.rn||"").trim()!==oldName){
   SIASH_CLOUD.conflict=true;updateCloudBadge("CONFLITO · alteração registrada; consulte o servidor",true);
   throw Error("A atualização foi registrada, mas o estado local mudou durante a operação. Consulte o servidor antes de continuar.");
  }
  live.rn=newName;SIASH_CLOUD.revision=result.revision;cloudSetBase(S);
  localStorage.setItem(STORE,JSON.stringify(S));SIASH_CLOUD.lastSync=result.updated_at||result.changed_at;SIASH_CLOUD.conflict=false;
  next.value="";reason.value="";load();if(typeof renderBeds==="function")renderBeds();
  if(status)status.textContent="Identificação atualizada no mesmo episódio por "+result.changed_by+"; revisão "+result.revision+".";
  if(typeof updateCloudBadge==="function")updateCloudBadge("Sincronizado");
  dietIdentityAuditUser=null;loadDietIdentityHistory();
 }catch(error){
  if(status)status.textContent=error.message||"Falha na atualização. Consulte o estado central antes de repetir.";
  if(error.status===409||error.status===503){SIASH_CLOUD.conflict=true;updateCloudBadge("CONFLITO · consulte o servidor antes de repetir",true);}
 }finally{button.disabled=false;renderDietIdentityRename();}
}
let dietIdentityAuditUser=null,dietIdentityAuditLoading=false;
async function loadDietIdentityHistory(){
 const target=$d("diet-identity-history");
 if(!target||!SESSION.authenticated||!["operational","clinical_supervisor"].includes(SESSION.role))return;
 if(dietIdentityAuditUser===SESSION.user||dietIdentityAuditLoading)return;
 dietIdentityAuditLoading=true;dietIdentityAuditUser=SESSION.user;target.textContent="Consultando histórico de alterações…";
 try{
  const result=await cloudJson("/api/diet/episodes/identity-history");
  if(!Array.isArray(result.events))throw Error("Histórico inválido.");
  target.innerHTML=result.events.length?'<strong>Alterações registradas (mais recentes primeiro)</strong><ul>'+result.events.map(event=>{
   const date=event.changed_at?new Date(event.changed_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"Horário indisponível";
   return "<li>"+esc(date)+" · Leito "+esc(event.bed_number)+" · "+esc(event.previous_identifier)+" → "+esc(event.new_identifier)+" · "+esc(event.username)+" · "+esc(event.reason)+"</li>";
  }).join("")+"</ul>":"Nenhuma alteração de identificação registrada.";
 }catch(error){dietIdentityAuditUser=null;target.textContent="Não foi possível consultar o histórico de alterações. "+(error.message||"");}
 finally{dietIdentityAuditLoading=false;}
}
function renderDietIdentityRename(){
 const select=$d("diet-identity-bed"),current=$d("diet-identity-current"),button=$d("diet-identity-rename"),status=$d("diet-identity-status");
 if(!select||!current||!button)return;
 const eligible=(S.beds||[]).filter(b=>b?.status==="Ocupado"&&b.episodeId&&String(b.rn||"").trim());
 const prior=select.value;
 select.innerHTML='<option value="">Selecione</option>'+eligible.map(b=>'<option value="'+Number(b.n)+'">Leito '+String(b.n).padStart(2,"0")+' · '+esc(b.rn.trim())+'</option>').join("");
 if(eligible.some(b=>String(b.n)===prior))select.value=prior;
 const chosen=eligible.find(b=>String(b.n)===select.value);
 current.value=chosen?String(chosen.rn).trim():"";
 const allowed=["operational","clinical_supervisor"].includes(SESSION.role);
 const synchronized=!!(SIASH_CLOUD.enabled&&SIASH_CLOUD.token&&!SIASH_CLOUD.syncing&&!SIASH_CLOUD.conflict&&!cloudPending()&&Number.isSafeInteger(SIASH_CLOUD.revision)&&cloudBaseUser===SESSION.user&&cloudStatesEqual(S,cloudBaseSnapshot));
 button.disabled=!allowed||!chosen||!synchronized;
 if(status&&!allowed)status.textContent="Ação disponível para usuários operacionais e supervisores clínicos.";
 else if(status&&!synchronized)status.textContent="Atualização bloqueada: confirme a sincronização com o servidor.";
 else if(status&&!eligible.length)status.textContent="Não há internação confirmada elegível para atualização de nome.";
 else if(status)status.textContent="A atualização preservará o identificador técnico do mesmo episódio.";
}
async function renameDietEpisodeIdentity(){
 const select=$d("diet-identity-bed"),current=$d("diet-identity-current"),next=$d("diet-identity-new"),reason=$d("diet-identity-reason"),status=$d("diet-identity-status"),button=$d("diet-identity-rename");
 const bedNumber=Number(select?.value),bed=(S.beds||[]).find(b=>Number(b.n)===bedNumber);
 const oldName=String(bed?.rn||"").trim(),newName=String(next?.value||"").trim(),justification=String(reason?.value||"").trim();
 if(!bed||bed.status!=="Ocupado"||!bed.episodeId||!oldName||oldName!==String(current?.value||"").trim())return alert("A ocupação mudou ou a internação ainda não tem identidade técnica confirmada. Atualize e confira o leito.");
 if(newName.length<2||newName.length>120||newName===oldName)return alert("Informe o nome definitivo, diferente da identificação atual, com até 120 caracteres.");
 if(justification.length<10||justification.length>1000)return alert("Informe justificativa entre 10 e 1000 caracteres.");
 if(!["operational","clinical_supervisor"].includes(SESSION.role))return alert("Perfil sem autorização para atualizar a identificação.");
 if(!SIASH_CLOUD.token||SIASH_CLOUD.syncing||SIASH_CLOUD.conflict||cloudPending()||cloudBaseUser!==SESSION.user||!Number.isSafeInteger(SIASH_CLOUD.revision)||!cloudStatesEqual(S,cloudBaseSnapshot))return alert("Sincronização pendente ou revisão não confirmada. Preserve os dados e atualize a sessão.");
 if(!confirm("Confirma que o registro civil foi apresentado e conferido pela equipe? O nome será atualizado no mesmo episódio, sem alta ou nova admissão."))return;
 button.disabled=true;if(status)status.textContent="Registrando atualização auditada no servidor…";
 const sessionUser=SESSION.user,base=SIASH_CLOUD.revision,episodeId=bed.episodeId;
 try{
  const result=await cloudJson("/api/diet/episodes/identity",{method:"POST",body:JSON.stringify({bed_number:bedNumber,episode_id:episodeId,previous_identifier:oldName,new_identifier:newName,reason:justification,base_revision:base})});
  if(!result.ok||result.bed_number!==bedNumber||result.episode_id!==episodeId||result.previous_identifier!==oldName||result.new_identifier!==newName||result.changed_by!==sessionUser||!Number.isSafeInteger(result.revision)||result.revision!==base+1)throw Error("Resposta da atualização não pôde ser validada.");
  const live=(S.beds||[]).find(b=>Number(b.n)===bedNumber);
  if(SESSION.user!==sessionUser||!live||live.status!=="Ocupado"||live.episodeId!==episodeId||String(live.rn||"").trim()!==oldName){
   SIASH_CLOUD.conflict=true;updateCloudBadge("CONFLITO · alteração registrada; consulte o servidor",true);
   throw Error("A atualização foi registrada, mas o estado local mudou durante a operação. Consulte o servidor antes de continuar.");
  }
  live.rn=newName;SIASH_CLOUD.revision=result.revision;cloudSetBase(S);
  localStorage.setItem(STORE,JSON.stringify(S));SIASH_CLOUD.lastSync=result.updated_at||result.changed_at;SIASH_CLOUD.conflict=false;
  next.value="";reason.value="";load();if(typeof renderBeds==="function")renderBeds();
  if(status)status.textContent="Identificação atualizada no mesmo episódio por "+result.changed_by+"; revisão "+result.revision+".";
  if(typeof updateCloudBadge==="function")updateCloudBadge("Sincronizado");
  loadDietIdentityHistory();
 }catch(error){
  if(status)status.textContent=error.message||"Falha na atualização. Consulte o estado central antes de repetir.";
  if(error.status===409||error.status===503){SIASH_CLOUD.conflict=true;updateCloudBadge("CONFLITO · consulte o servidor antes de repetir",true);}
 }finally{button.disabled=false;renderDietIdentityRename();}
}
let dietIdentityAuditUser=null,dietIdentityAuditLoading=false;
async function loadDietIdentityHistory(){
 const target=$d("diet-identity-history");
 if(!target||!SESSION.authenticated||!["operational","clinical_supervisor"].includes(SESSION.role))return;
 if(dietIdentityAuditUser===SESSION.user||dietIdentityAuditLoading)return;
 dietIdentityAuditLoading=true;dietIdentityAuditUser=SESSION.user;target.textContent="Consultando histórico de alterações…";
 try{
  const result=await cloudJson("/api/diet/episodes/identity-history");
  if(!Array.isArray(result.events))throw Error("Histórico inválido.");
  target.innerHTML=result.events.length?'<strong>Alterações registradas (mais recentes primeiro)</strong><ul>'+result.events.map(event=>{
   const date=event.changed_at?new Date(event.changed_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"Horário indisponível";
   return "<li>"+esc(date)+" · Leito "+esc(event.bed_number)+" · "+esc(event.previous_identifier)+" → "+esc(event.new_identifier)+" · "+esc(event.username)+" · "+esc(event.reason)+"</li>";
  }).join("")+"</ul>":"Nenhuma alteração de identificação registrada.";
 }catch(error){dietIdentityAuditUser=null;target.textContent="Não foi possível consultar o histórico de alterações. "+(error.message||"");}
 finally{dietIdentityAuditLoading=false;}
}
function renderLegacyConfirmation(){
 const select=$d("diet-legacy-bed"),rn=$d("diet-legacy-rn"),status=$d("diet-legacy-status"),button=$d("diet-legacy-confirm");
 if(!select||!rn||!button)return;
 const eligible=(S.beds||[]).filter(b=>b?.status==="Ocupado"&&String(b.rn||"").trim()&&!b.episodeId);
 const current=select.value;
 select.innerHTML='<option value="">Selecione</option>'+eligible.map(b=>'<option value="'+Number(b.n)+'">Leito '+String(b.n).padStart(2,"0")+' · '+esc(b.rn.trim())+'</option>').join("");
 if(eligible.some(b=>String(b.n)===current))select.value=current;
 const chosen=eligible.find(b=>String(b.n)===select.value);
 rn.value=chosen?String(chosen.rn).trim():"";
 const roleAllowed=["operational","clinical_supervisor"].includes(SESSION.role);
 const synchronized=typeof SIASH_CLOUD!=="undefined"&&SIASH_CLOUD.enabled&&SIASH_CLOUD.token&&!SIASH_CLOUD.syncing&&!SIASH_CLOUD.conflict&&!cloudPending()&&
  Number.isSafeInteger(SIASH_CLOUD.revision)&&cloudBaseUser===SESSION.user&&cloudStatesEqual(S,cloudBaseSnapshot);
 button.disabled=!roleAllowed||!chosen||!synchronized;
 if(status&&!roleAllowed)status.textContent="Ação disponível apenas para usuários com perfil operacional e supervisores clínicos.";
 else if(status&&!synchronized)status.textContent="Confirmação bloqueada: sincronize e confira a revisão do servidor antes de continuar.";
 else if(status&&eligible.length===0)status.textContent="Não há leitos ocupados sem identidade de internação pendente.";
 else if(status)status.textContent="Conferência manual necessária. A ação não altera prescrição ou datas clínicas.";
}
async function confirmLegacyEpisode(){
 const select=$d("diet-legacy-bed"),reason=$d("diet-legacy-reason"),status=$d("diet-legacy-status"),button=$d("diet-legacy-confirm");
 const bedNumber=Number(select?.value),bed=(S.beds||[]).find(b=>Number(b.n)===bedNumber);
 const justification=String(reason?.value||"").trim();
 if(!bed||bed.status!=="Ocupado"||bed.episodeId||!String(bed.rn||"").trim())return alert("Ocupação mudou. Atualize o estado e confira o leito.");
 if(justification.length<10||justification.length>1000)return alert("Informe justificativa entre 10 e 1000 caracteres.");
 if(!["operational","clinical_supervisor"].includes(SESSION.role))return alert("Perfil sem autorização para confirmar internação legada.");
 if(!SIASH_CLOUD.token||SIASH_CLOUD.syncing||SIASH_CLOUD.conflict||cloudPending()||cloudBaseUser!==SESSION.user||
  !Number.isSafeInteger(SIASH_CLOUD.revision)||!cloudStatesEqual(S,cloudBaseSnapshot))return alert("Sincronização pendente ou revisão não confirmada. Preserve os dados e atualize a sessão.");
 if(!confirm("Confirma que conferiu o censo, o leito e a internação ativa? A ação criará apenas a identidade técnica e um registro de auditoria imutável."))return;
 button.disabled=true;if(status)status.textContent="Registrando confirmação auditada no servidor…";
 const sessionUser=SESSION.user,base=SIASH_CLOUD.revision;
 try{
  const result=await cloudJson("/api/diet/episodes/confirm",{method:"POST",body:JSON.stringify({
   bed_number:bedNumber,rn_identifier:String(bed.rn).trim(),reason:justification,base_revision:base
  })});
  if(!result.ok||result.bed_number!==bedNumber||!result.episode_id||result.confirmed_by!==sessionUser||
   !Number.isSafeInteger(result.revision)||result.revision!==base+1)throw Error("Resposta de confirmação não pôde ser validada.");
  const live=(S.beds||[]).find(b=>Number(b.n)===bedNumber);
  if(SESSION.user!==sessionUser||!live||live.status!=="Ocupado"||String(live.rn||"").trim()!==String(bed.rn).trim()||live.episodeId){
   SIASH_CLOUD.conflict=true;updateCloudBadge("CONFLITO · confirmação registrada; consulte o servidor",true);
   throw Error("A confirmação foi registrada, mas o estado local mudou durante a operação. Consulte o servidor antes de continuar.");
  }
  live.episodeId=result.episode_id;SIASH_CLOUD.revision=result.revision;
  cloudSetBase(S);localStorage.setItem(STORE,JSON.stringify(S));
  SIASH_CLOUD.lastSync=result.updated_at||result.confirmed_at;SIASH_CLOUD.conflict=false;
  if(reason)reason.value="";
  load();
  if(typeof renderBeds==="function")renderBeds();
  if(status)status.textContent="Internação confirmada e auditada por "+result.confirmed_by+"; revisão "+result.revision+".";
  if(typeof updateCloudBadge==="function")updateCloudBadge("Sincronizado");
 }catch(error){
  if(status)status.textContent=error.message||"Falha na confirmação. Não repita antes de consultar o estado central.";
  if(error.status===409||error.status===503){SIASH_CLOUD.conflict=true;updateCloudBadge("CONFLITO · consulte o servidor antes de repetir",true);}
  renderLegacyConfirmation();
 }finally{button.disabled=false;renderLegacyConfirmation();}
}
let legacyAuditUser=null,legacyAuditLoading=false;
async function loadLegacyConfirmationHistory(){
 const target=$d("diet-legacy-history");
 if(!target||!SESSION.authenticated||!["operational","clinical_supervisor"].includes(SESSION.role))return;
 if(legacyAuditUser===SESSION.user||legacyAuditLoading)return;
 legacyAuditLoading=true;legacyAuditUser=SESSION.user;target.textContent="Consultando histórico auditado…";
 try{
  const result=await cloudJson("/api/diet/episodes/confirmations");
  if(!Array.isArray(result.events))throw Error("Histórico inválido.");
  target.innerHTML=result.events.length?'<strong>Confirmações registradas (mais recentes primeiro)</strong><ul>'+result.events.map(event=>{
   const date=event.confirmed_at?new Date(event.confirmed_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"Horário indisponível";
   return "<li>"+esc(date)+" · Leito "+esc(event.bed_number)+" · "+esc(event.rn_identifier)+" · "+esc(event.username)+" · "+esc(event.reason)+"</li>";
  }).join("")+"</ul>":"Nenhuma confirmação auditada registrada.";
 }catch(error){legacyAuditUser=null;target.textContent="Não foi possível consultar o histórico de confirmações. "+(error.message||"");}
 finally{legacyAuditLoading=false;}
}
function render(){
 if(!$d("diet-rows")||!draft)return;
 renderLegacyConfirmation();
 renderDietIdentityRename();
 loadLegacyConfirmationHistory();
 loadDietIdentityHistory();
 renderHistory();
 $d("diet-source").textContent=draft.source?"Rascunho baseado no mapa emitido de "+draft.source+"; confira todas as prescrições.":"Mapa novo; confira todas as prescrições.";
 $d("diet-author").value=draft.author||"";
 $d("diet-check").checked=!!draft.checked;
 const identityBlocked=draft.rows.some(row=>row.rn&&!row.episodeId);
 $d("diet-status").textContent=identityBlocked
  ?"Emissão bloqueada: internação sem identidade confirmada no servidor."
  :draft.status==="emitido"?"Mapa emitido — alterações exigem nova emissão":"Rascunho não emitido";
 $d("diet-status").classList.toggle("diet-status-blocked",identityBlocked);
 // Espelha uma condição já existente de validate(); persist() mantém toda a validação original.
 $d("diet-issue").disabled=identityBlocked;
 $d("diet-rows").innerHTML=draft.rows.map((r,i)=>{
 const fieldLabels={vol1:"Volume 1 (mL)",vol2:"Volume 2 (mL)",interval:"Intervalo",note:"Observação"};
 const field=(k,type="text",attrs="")=>'<input id="diet-'+i+'-'+k+'" type="'+type+'" aria-label="Leito '+r.bed+' · '+fieldLabels[k]+'" value="'+esc(r[k])+'" '+attrs+'>';
 const sel='<select id="diet-'+i+'-mode" aria-label="Leito '+r.bed+' · Modalidade">'+[["unica","Dieta única"],["transicao","Transição (preparos separados)"],["alternativa","Alternativas (uma ou outra)"]].map(([v,t])=>'<option value="'+v+'" '+(r.mode===v?"selected":"")+'>'+t+'</option>').join("")+'</select>';
 const {rowClass,status}=bedPresentation(r);
 const identity='<input id="diet-'+i+'-rn" type="hidden" value="'+esc(r.rn)+'"><span class="diet-rn-name">'+esc(r.rn||"")+'</span><span class="diet-bed-status">'+esc(status)+'</span>';
 return '<tr class="'+rowClass+'"><th scope="row">'+String(r.bed).padStart(2,"0")+'</th><td>'+identity+'</td><td>'+sel+'</td><td>'+milkSelect(i,"milk1",r.milk1)+'</td><td>'+field("vol1","number",'min="0" step="0.1"')+'</td><td>'+milkSelect(i,"milk2",r.milk2)+'</td><td>'+field("vol2","number",'min="0" step="0.1" '+(r.mode!=="transicao"?"disabled":""))+'</td><td>'+field("interval","text",hasDiet(r)?"":'placeholder="Sem dieta" disabled')+'</td><td>'+field("note")+'</td></tr>';
 }).join("");
 draft.rows.forEach((r,i)=>{const prefix="diet-"+i+"-";$d(prefix+"mode").addEventListener("change",()=>{read();render()});for(const key of ["milk1","vol1"]){$d(prefix+key).addEventListener("change",()=>{read();if(!hasDiet(draft.rows[i]))draft.rows[i].interval="";render()})}});
}
function persist(emit=false){
 if(!SESSION.authenticated||!draft)return;
 if(S.shiftClosed)return alert("Inicie o plantão autorizado antes de alterar o mapa.");
 read();
 if(reconcileBeds()){render();alert("A ocupação mudou. Confira o mapa antes de continuar.");return;}
 if(emit){
  if(!SIASH_CLOUD.enabled||!SIASH_CLOUD.token||SIASH_CLOUD.syncing||SIASH_CLOUD.conflict||cloudPending()||cloudBaseUser!==SESSION.user||!cloudStatesEqual(S.beds,cloudBaseSnapshot?.beds))return alert("Confirme a ocupação e a sincronização com o servidor antes de emitir.");
  const err=validate();if(err){alert(err);return;}
  if(!confirm("Conferiu todas as dietas com a prescrição vigente? Emitir mapa de 24 horas?"))return;
  draft.status="emitido";draft.issuedAt=new Date().toISOString();draft.issuedBy=SESSION.user||draft.author;
 }else {draft.status="rascunho";draft.issuedAt=null;draft.checked=false;delete draft.issuedBy;}
 S.dietMaps=S.dietMaps||[];
 const ix=S.dietMaps.findIndex(m=>m.date===draft.date);
 if(ix>=0){
  const old=S.dietMaps[ix];
  if(old.status==="emitido"&&!cloudStatesEqual(old,draft)){S.dietMapHistory=S.dietMapHistory||[];S.dietMapHistory.push(JSON.parse(JSON.stringify(old)));}
  S.dietMaps[ix]=JSON.parse(JSON.stringify(draft));
 }else S.dietMaps.push(JSON.parse(JSON.stringify(draft)));
 loadedMap=JSON.stringify(draft);
 save();
 render();
 alert(emit?"Emissão registrada localmente. Aguarde a confirmação do servidor antes de imprimir.":"Rascunho registrado localmente. Confira a sincronização Cloud.");
}
async function printMap(){
 read();
 if(reconcileBeds()){render();alert("A internação mudou. Confira e emita um novo mapa.");return;}
 if(draft.status!=="emitido"){alert("Emita o mapa antes de imprimir.");return;}
 const user=SESSION.user;
 const current=mapList().find(m=>m.date===draft.date);
 if(!current||current.status!=="emitido"){alert("Mapa ainda não salvo.");return;}
 if(!cloudStatesEqual(draft,current)){alert("Há alterações não emitidas. Confira e emita o mapa atualizado antes de imprimir.");return;}
 if(SIASH_CLOUD.enabled&&(SIASH_CLOUD.conflict||SIASH_CLOUD.syncing||cloudPending()||cloudBaseUser!==SESSION.user||!cloudStatesEqual(current,cloudBaseSnapshot?.dietMaps?.find(m=>m.date===current.date)))){alert("A sincronização Cloud está pendente. Confirme a sincronização antes de imprimir.");return;}
 try{
  const remote=await cloudJson("/api/state");
  const remoteState=remote.payload?.state;
  const official=remoteState?.dietMaps?.find(map=>map.date===current.date);
  if(SESSION.user!==user||!SESSION.authenticated||draft.date!==current.date||
     SIASH_CLOUD.syncing||SIASH_CLOUD.conflict||cloudPending()||
     remote.revision!==SIASH_CLOUD.revision||!cloudStatesEqual(official,current)||
     !cloudStatesEqual(draft,current)||current.rows.some(row=>{
      const bed=remoteState?.beds?.find(item=>item.n===row.bed);
      return occupied(bed)?!row.episodeId||row.episodeId!==bed.episodeId:!!row.rn;
     })){
   alert("O estado central mudou. Atualize e confira a internação antes de imprimir.");return;
  }
 }catch{alert("Não foi possível verificar a internação no servidor.");return;}
 const lines=current.rows.map(r=>{
 const f1=r.milk1?esc(r.milk1)+" — "+esc(r.vol1)+" mL":"";
 const f2=r.mode==="transicao"&&r.milk2?esc(r.milk2)+" — "+esc(r.vol2)+" mL":"";
 const isAlternative=r.mode==="alternativa"&&r.milk1&&r.milk2;
 const dietText=isAlternative
  ?esc(r.milk1)+" / "+esc(r.milk2)+" — "+esc(r.vol1)+" mL"
  :f1+(f2?"<br>"+f2:"");
 const mode=r.mode==="transicao"?"TRANSIÇÃO: preparar separadamente":r.mode==="alternativa"?"ALTERNATIVAS: preparar somente uma":"";
 return '<tr><td>'+String(r.bed).padStart(2,"0")+'</td><td>'+esc(r.rn)+'</td><td>'+dietText+(mode?"<br><strong>"+mode+"</strong>":"")+'</td><td>'+((r.rn&&r.milk1&&r.vol1)?esc(r.interval):'')+'</td><td>'+esc(r.note)+'</td></tr>';
 }).join("");
 const w=window.open("","_blank");
 if(!w){alert("Permita a janela de impressão neste navegador.");return;}
 w.document.write('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Mapa de Dietas '+esc(current.date)+'</title><style>body{font:12px Arial;margin:18mm;color:#222}h2,h3{text-align:center;margin:5px}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{border:1px solid #555;padding:7px;vertical-align:top}th{background:#9b6038;color:white}p{margin:12px 0}@page{size:A4 portrait;margin:12mm}</style><h3>FUNDAÇÃO HOSPITALAR DR. MOISÉS MAGALHÃES FREIRE</h3><h2>UTI NEONATAL | REQUISIÇÃO DE DIETAS</h2><p>Data: '+esc(current.date)+' &nbsp; Validade: 24 horas</p><p>Conferir as informações com a prescrição vigente antes do preparo e da administração.</p><table><thead><tr><th>LEITO</th><th>IDENTIFICAÇÃO DO RN</th><th>DIETA / VOLUME POR TIPO</th><th>INTERVALO</th><th>OBSERVAÇÃO</th></tr></thead><tbody>'+lines+'</tbody></table><p style="margin-top:36px">Responsável pela elaboração: '+esc(current.author)+'</p></html>');
 w.document.close();w.focus();w.print();
}
window.renderDietMap=function(){
 if(!$d("diet-date")||!SESSION.authenticated)return;
 const saved=mapList().find(m=>m.date===selected());
 if(!draft||loadedUser!==SESSION.user||selected()!==draft.date||loadedMap!==JSON.stringify(saved||null)){load();return;}
 read();if(reconcileBeds())render();else refreshBedPresentation();
};
window.initDietMap=function(){
 if(!$d("diet-date"))return;
 $d("diet-date").value=dateNow();
 $d("diet-date").addEventListener("change",load);
 $d("diet-load")?.addEventListener("click",load);
 const invalidate=()=>{if(draft){draft.checked=false;$d("diet-check").checked=false;}};
 $d("diet-rows").addEventListener("input",invalidate);
 $d("diet-rows").addEventListener("change",invalidate);
 $d("diet-author").addEventListener("input",invalidate);
 $d("diet-save").addEventListener("click",()=>persist(false));
 $d("diet-issue").addEventListener("click",()=>persist(true));
 $d("diet-print").addEventListener("click",printMap);
 $d("diet-legacy-bed")?.addEventListener("change",renderLegacyConfirmation);
 $d("diet-legacy-confirm")?.addEventListener("click",confirmLegacyEpisode);
 $d("diet-identity-bed")?.addEventListener("change",renderDietIdentityRename);
 $d("diet-identity-rename")?.addEventListener("click",renameDietEpisodeIdentity);
 $d("diet-identity-bed")?.addEventListener("change",renderDietIdentityRename);
 $d("diet-identity-rename")?.addEventListener("click",renameDietEpisodeIdentity);
};
})();