'use strict';
const $=id=>document.getElementById(id),show=(id,yes=true)=>$(id).hidden=!yes;
const state={token:'',operator:'',trip:null,port:'',snapshot:null,view:'scan',busy:false,camera:null,cameraOn:false,scanHold:false,undo:null,closeId:'',refreshing:false,revision:0,lastCode:'',lastAt:0,uncertain:new Set()};
const labels={SCALO_SALTATO:'SCALO SALTATO',CORSA_ANNULLATA:'BIGLIETTO NON VALIDO – CORSA ANNULLATA',CONFLITTO:'DATI MODIFICATI · VERIFICA CON IL BANCO',VALIDO:'IMBARCO REGISTRATO',GIA_USATO:'GIÀ IMBARCATO IN QUESTO PORTO',ANNULLATO:'BIGLIETTO ANNULLATO',ALTRA_DATA:'BIGLIETTO DI ALTRA DATA',ALTRA_CORSA:'BIGLIETTO NON TROVATO',NON_TROVATO:'BIGLIETTO NON TROVATO',PORTO_NON_PREVISTO:'PORTO NON PREVISTO O AMBIGUO',DUPLICATO_ARCHIVIO:'CODICE DUPLICATO IN ARCHIVIO',DATI_NON_VALIDI:'DATI BIGLIETTO DA VERIFICARE',NON_IMBARCATO:'CHECK-IN NON PRESENTE',CHECKIN_ANNULLATO:'CHECK-IN ANNULLATO'};
let noticeTimer,audio,boardingResumeAt=0;
function notify(message){$('notice').textContent=message;show('notice');clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>show('notice',false),7000);}
function dateLabel(v){return /^\d{4}-\d{2}-\d{2}$/.test(v)?v.split('-').reverse().join('/'):v;}
function context(){return {date:state.trip?.date,corsa:state.trip?.corsa,port:state.port,...(state.round>1?{round:state.round}:{})};}
// Server status uses actual API responses; no additional requests or write retries.
let serverSequence=0,serverLastReply=0,serverMode='unknown';
function serverStatus(mode,message){
  serverMode=mode;const badge=$('environment');if(!badge)return;
  badge.hidden=false;badge.dataset.status=mode;badge.textContent='● '+message;
  badge.title=serverLastReply?'Ultima risposta: '+new Date(serverLastReply).toLocaleTimeString('it-IT'):'Nessuna risposta ricevuta in questa sessione';
}
function serverFreshness(){
  if(navigator.onLine===false){serverStatus('offline','Connessione assente');return;}
  if(serverMode==='online'&&Date.now()-serverLastReply>45000)serverStatus('unknown','Server: da verificare');
}
async function api(action,params={},background=false){
  const url=window.JBM_CONFIG?.apiUrl||'';
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(url))throw Error('Backend non configurato. Inserire in config.js l’URL /exec del progetto Apps Script del cliente.');
  const issuedToken=state.token,request=++serverSequence;let replied=false;
  if(!serverLastReply)serverStatus('pending','Server: connessione…');
  const slow=setTimeout(()=>{if(request===serverSequence)serverStatus('pending','Server: risposta lenta');},8000);
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
  try{
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action,token:state.token,...context(),...params}),redirect:'follow',signal:controller.signal,credentials:'omit'});
    if(!response.ok)throw Error('Risposta HTTP '+response.status);
    const d=await response.json();
    if(!d||typeof d.esito!=='string')throw Error('Risposta del server non valida.');
    replied=true;
    if(request===serverSequence){serverLastReply=Date.now();serverStatus(d.esito==='ERRORE'?'error':d.esito==='OCCUPATO'||d.esito==='ATTENDI'?'pending':'online',d.esito==='ERRORE'?'Server: errore':d.esito==='OCCUPATO'||d.esito==='ATTENDI'?'Server: occupato':'Server: online');}
    if(d.esito==='SESSIONE_SCADUTA'){if(issuedToken!==state.token)throw Error('Sessione cambiata.');if(background){offline.auth=true;queueStatus();throw Error('Rinnova l’accesso per inviare i dati.');}await reset();throw Error('Sessione scaduta. Accedi nuovamente.');}
    if(['ERRORE','OCCUPATO','ATTENDI','ACCESSO_NEGATO'].includes(d.esito))throw Error(d.message||d.esito);
    return d;
  }catch(e){if(!replied&&request===serverSequence)serverStatus('offline',navigator.onLine===false?'Connessione assente':'Server: non raggiungibile');if(e.name==='AbortError'||e instanceof TypeError)throw Error('Risposta non ricevuta. L’operazione potrebbe essere stata registrata: aggiorna i dati prima di riprovare.');throw e;}
  finally{clearTimeout(timeout);clearTimeout(slow);}
}
async function guarded(fn){if(state.busy){notify('Attendi il completamento dell’operazione in corso.');return;}state.busy=true;try{await fn();}catch(e){notify(e?.message||String(e));}finally{state.busy=false;}}
function sound(kind){try{if($('soundEnabled').checked){audio=audio||new(window.AudioContext||window.webkitAudioContext)();audio.resume();const o=audio.createOscillator(),g=audio.createGain();o.connect(g);g.connect(audio.destination);const now=audio.currentTime;g.gain.setValueAtTime(0,now);g.gain.linearRampToValueAtTime(.25,now+.015);g.gain.setValueAtTime(.25,now+.22);g.gain.linearRampToValueAtTime(0,now+.30);o.frequency.value=kind==='VALIDO'?1100:kind==='GIA_USATO'?650:250;o.start(now);o.stop(now+.31);}if($('vibrationEnabled').checked&&navigator.vibrate)navigator.vibrate(kind==='VALIDO'?60:[80,60,80]);}catch(e){}}
// Short acquisition beep, distinct from the later server outcome signal.
function readSound(){
 if(!$('soundEnabled').checked)return;
 try{
  audio=audio||new(window.AudioContext||window.webkitAudioContext)();
  audio.resume();
  const o=audio.createOscillator(),g=audio.createGain(),now=audio.currentTime;
  o.connect(g);g.connect(audio.destination);o.frequency.value=1600;
  g.gain.setValueAtTime(0,now);g.gain.linearRampToValueAtTime(.20,now+.005);
  g.gain.exponentialRampToValueAtTime(.001,now+.075);
  o.onended=()=>{o.disconnect();g.disconnect();};o.start(now);o.stop(now+.08);
 }catch(e){}
}
function dismiss(){for(const id of ['menuDialog','panelDialog'])if($(id).open)$(id).close();state.view='scan';$('menuButton').setAttribute('aria-expanded','false');}
function result(kind,title,details=''){show('result');$('result').className=kind;$('result').replaceChildren(el('strong',title),el('span',details));}
function el(tag,text,className){const e=document.createElement(tag);if(text!=null)e.textContent=text;if(className)e.className=className;return e;}
async function reset(){if(typeof resetJourney==='function')resetJourney();clearManifest();state.scannedExit=null;state.uncertain.clear();dismiss();state.revision++;await stopCamera();show('menuButton',false);Object.assign(state,{token:'',operator:'',trip:null,port:'',snapshot:null,undo:null,closeId:''});show('workspace',false);show('login');show('operation',false);show('setup');show('history',false);$('password').value='';$('passengers').replaceChildren();$('historyContent').replaceChildren();show('result',false);}
$('loginForm').onsubmit=e=>{e.preventDefault();guarded(async()=>{const d=await api('login',{operator:$('operator').value.trim(),password:$('password').value});state.token=d.token;state.operator=d.operator;state.readonly=!!d.readonly;offline.auth=false;offline.error='';queueStatus();if(!state.readonly)sendPending();$('password').value='';$('welcome').textContent=state.operator;show('login',false);show('workspace');show('menuButton');show('setup',false);show('situationPanel',false);show('moduleHome');show('goGate',!state.readonly);if(typeof afterJourneyLogin==='function')afterJourneyLogin();});};
let availableTrips=[];
function showDayTrips(){
  state.round=1;state.rounds={};show('roundField',false);$('start').disabled=false;
  const day=$('tripDay').value;
  state.revision++;
  state.trip=null;
  state.port='';
  $('port').replaceChildren(new Option('Seleziona prima la corsa',''));
  $('trip').replaceChildren(new Option(day?'Seleziona corsa':'Seleziona prima la data',''));
  const hour=trip=>trip.corsa.split(' + ')[0].match(/-(\d{4})$/)?.[1]||'9999';
  const trips=availableTrips.filter(t=>t.date===day)
    .sort((a,b)=>hour(a).localeCompare(hour(b))||a.corsa.localeCompare(b.corsa,'it'));
  for(const trip of trips){
    let label=trip.label||trip.corsa;
    if(trip.label && trips.some(other=>other!==trip && other.label===trip.label)){
      label += ' · '+[trip.time,trip.nave].filter(Boolean).join(' · ');
    }
    if(trip.cancelled)label+=' · Annullata';
    $('trip').add(new Option(label,JSON.stringify(trip)));
  }
}
async function loadTrips(){
  const select=$('tripDay'), previous=select.value;
  availableTrips=[];
  select.replaceChildren(new Option('Caricamento date…',''));
  showDayTrips();
  const data=await api('corse');
  availableTrips=data.corse;
  const dates=[...new Set(availableTrips.map(t=>t.date))].sort();
  select.replaceChildren(new Option(dates.length?'Seleziona data':'Nessuna corsa disponibile',''));
  for(const day of dates)select.add(new Option(dateLabel(day),day));
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date());
  select.value=dates.includes(previous)?previous:(dates.find(d=>d>=today)||dates.at(-1)||'');
  showDayTrips();
}
$('tripDay').onchange=showDayTrips;
$('trip').onchange=async()=>{
  const revision=++state.revision;
  state.round=1;state.rounds={};show('roundField',false);$('start').disabled=false;
  state.trip=$('trip').value?JSON.parse($('trip').value):null;
  state.port='';
  $('port').replaceChildren(new Option('Seleziona porto',''));
  if(!state.trip)return;
  try{
    const d=await api('porti');
    if(revision!==state.revision)return;
    state.rounds=d.rounds||{};
    if(d.cancelled){
      state.trip.cancelled=true;
      $('trip').selectedOptions[0].value=JSON.stringify(state.trip);
    }
    const select=$('port'), grouped=new Set();
    for(const group of d.portGroups||[]){
      const section=document.createElement('optgroup');
      section.label=group.name;
      for(const port of group.ports){
        grouped.add(port);
        section.append(new Option(port,port));
      }
      select.add(section);
    }
    for(const port of d.porti)if(!grouped.has(port))select.add(new Option(port,port));
    for(const port of d.skippedPorts||[]){
      const option=new Option(port+' · Scalo saltato',port);
      option.disabled=true;select.add(option);
    }
  }catch(e){if(revision===state.revision)notify(e.message);}
};
$('start').onclick=()=>guarded(async()=>{if(!$('trip').value||!$('port').value)throw Error('Seleziona corsa e porto.');$('setup').inert=true;try{state.revision++;state.trip=JSON.parse($('trip').value);state.port=$('port').value;clearManifest();const openingEpoch=offline.epoch;const opened=await api('openBoarding',{manifest:true});if(opened.esito==='SCALO_SALTATO'){await $('trip').onchange();throw Error(opened.message);}if(opened.offlineProtocol!==1||!Array.isArray(opened.snapshot?.lista)||typeof opened.snapshot.departureCancelled!=='boolean'||!opened.snapshot.occupancy||!Array.isArray(opened.snapshot.physicalPassengers))throw Error('Aggiorna il deployment JBM Imbarco prima di aprire la postazione.');if(!offline.ready)throw Error(offline.error||'Memoria locale non disponibile.');state.closeId=crypto.randomUUID();result('','PRONTO ALLA LETTURA','Inquadra un biglietto.');$('tripDate').textContent=dateLabel(state.trip.date)+' · '+state.trip.nave;$('tripTitle').textContent=state.trip.label||state.trip.corsa;$('portTitle').textContent='Porto di imbarco: '+state.port+(state.rounds?.[state.port]?' · Controllo '+(state.round||1)+' di '+state.rounds[state.port].length:'');if(opened.snapshot)applySnapshot(opened.snapshot,opened.revision,openingEpoch===offline.epoch);else await refresh(true);show('setup',false);show('operation');if(typeof warmJourney==='function')warmJourney(state.trip);await view('scan');}finally{$('setup').inert=false;}});
$('logout').onclick=()=>guarded(async()=>{try{await api('logout');}finally{await reset();}});
async function changeContext(onlyPort=false){clearManifest();state.scannedExit=null;dismiss();state.revision++;await stopCamera();state.snapshot=null;show('operation',false);show('setup');if(onlyPort){state.port='';$('port').focus();}else{state.trip=null;state.port='';await loadTrips();}}
async function view(name){
  dismiss();state.view=name;if(name==='scan')return;
  const titles={manual:'Inserimento manuale',list:'Passeggeri',report:'Riepilogo e statistiche',history:'Storico ultime 50 corse',undo:'Sbarco',lookup:'Ricerca biglietto',settings:'Impostazioni'};
  document.querySelectorAll('.view').forEach(e=>e.hidden=e.id!==name);$('panelTitle').textContent=titles[name]||name;$('panelDialog').showModal();
  if(name==='history')await history();
  if(name==='list'){renderList();refresh().catch(()=>{});}
  if(name==='report'){renderReport();refresh().catch(()=>{});}
  if(name==='manual')$('code').focus();
  if(name==='settings')$('operatorInfo').textContent='Operatore: '+state.operator;
  if(name==='undo'){
    state.undo=null;$('movementType').value='exit';$('undoCode').value='';
    show('undoConfirm',false);show('exitQuantities',false);$('undoDetails').replaceChildren();
    renderExitOptions();
    if(state.scannedExit?.context===JSON.stringify(context())&&exitPassenger(state.scannedExit.code)?.aboardPax){
      $('exitTicket').value=state.scannedExit.code;selectExit(state.scannedExit.code);
    }
  }
}
$('menuButton').onclick=()=>{$('menuDialog').showModal();$('menuButton').setAttribute('aria-expanded','true');};
document.querySelectorAll('[data-dismiss]').forEach(b=>b.onclick=dismiss);
for(const id of ['menuDialog','panelDialog'])$(id).addEventListener('close',()=>{if(!$('menuDialog').open&&!$('panelDialog').open)state.view='scan';});
document.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>guarded(async()=>{
 const a=b.dataset.action;
 if(a==='situation'||a==='returns')return openJourney(a==='returns');
 if(state.readonly && a!=='operator')throw Error('Accesso di sola consultazione.');
 if(!state.port && a==='trip'){show('moduleHome',false);show('situationPanel',false);}
 if(['operator','cameraSettings','sound'].includes(a))return view('settings');
 if(a==='history')return view('history');
 if(a==='trip'){show('moduleHome',false);return changeContext();}
 if(!state.port)throw Error('Apri prima una corsa e seleziona il porto.');
 if(a==='port'){await changeContext(true);if($('trip').onchange)await $('trip').onchange();return;}
 if(['imbarcati','mancanti','details'].includes(a)){$('listState').value=a==='details'?'all':a;return view('list');}
 await view(a);
}));
$('manualButton').onclick=()=>guarded(()=>view('manual'));
$('sbarcoButton').onclick=()=>guarded(()=>view('undo'));
$('operatorChange').onclick=()=>{if(confirm('Terminare la sessione per cambiare operatore?'))$('logout').click();};
$('resumeCamera').onclick=()=>guarded(async()=>{if(!state.port)throw Error('Apri prima una corsa.');dismiss();if(!state.cameraOn)await startCamera();});
let refreshTask=null,lastPollAt=Date.now();
const manifest={context:'',version:'',codes:new Map(),cancelled:new Set()};
function clearManifest(){
  manifest.context='';manifest.version='';manifest.codes.clear();manifest.cancelled.clear();$('boardingDetail').open=false;
}
function ticketCode(value){const text=String(value||'').trim();
  if(/^tkt-[a-z]+-\d{6,}$/i.test(text))return text.toUpperCase();
  return text.replace(/^tkt\s*([0-9]{6})$/i,'TKT$1');}
function applySnapshot(snapshot,version='',fresh=false){
  if(Array.isArray(snapshot.lista)){
    const showHistory=manifest.context===JSON.stringify(context())&&$('boardingDetail').open;
    clearManifest();$('boardingDetail').open=showHistory;manifest.context=JSON.stringify(context());manifest.version=version;
    for(const code of snapshot.cancelledCodes||[])manifest.cancelled.add(ticketCode(code));
    for(const entry of [...snapshot.lista,...(snapshot.alternatives||[])]){
      for(const value of new Set([entry.id,entry.qr].filter(Boolean).map(ticketCode))){
        // Ambiguous aliases always go through the authoritative lookup without a hint.
        manifest.codes.set(value,manifest.codes.has(value)?null:entry);
      }
    }
    for(const alias of snapshot.ambiguous||[])manifest.codes.set(ticketCode(alias),null);
  }else{
    manifest.version='';
    if(manifest.context===JSON.stringify(context()) && state.snapshot?.lista)
      snapshot.lista=state.snapshot.lista;
  }
  const justCancelled=snapshot.departureCancelled&&!state.snapshot?.departureCancelled;
  state.snapshot=snapshot;
  if(snapshot.portSkipped)result('warn','SCALO SALTATO','Seleziona un altro porto della corsa.');
  else if(justCancelled)result('warn','CORSA ANNULLATA','Nuovi imbarchi bloccati. Gli sbarchi sono disponibili.');
  mergeOffline(fresh);
  renderStats();
  if(state.view==='undo')renderExitOptions();
  if(state.view==='list')renderList();
  if(state.view==='report')renderReport();
  $('freshness').textContent='Aggiornato '+new Date().toLocaleTimeString('it-IT')+(snapshot.invalidi?' · '+snapshot.invalidi+' dati da verificare':'');
}
function applyBoardingReceipt(d,code,render=true){
  const stats=state.snapshot, entry=manifest.codes.get(ticketCode(code));
  if(!['VALIDO','GIA_USATO'].includes(d.esito) || !stats?.counts || manifest.context!==JSON.stringify(context()) ||
      !entry || entry.pax!==d.pax || entry.id!==d.ticket || entry.port!==d.port ||
      JSON.stringify(entry.counts)!==JSON.stringify(d.counts) || entry.state==='annullati')return false;
  if(entry.state==='imbarcati' && entry.operator===d.operator)return true;
  if(entry.state!=='mancanti')return false;
  stats.imbarcati+=d.pax;stats.mancanti-=d.pax;
  d.counts.forEach((v,i)=>{stats.counts.imbarcati[i]+=v;stats.counts.mancanti[i]-=v;});
  stats.operatori[d.operator]=(stats.operatori[d.operator]||0)+d.pax;
  Object.assign(entry,{state:'imbarcati',operator:d.operator,time:d.time});
  manifest.version='';
  if(render)renderStats();
  return true;
}
async function refresh(){
  if(!state.trip||!state.port||!state.token)return;
  const selected=JSON.stringify(context()), revision=state.revision;
  if(refreshTask && refreshTask.selected===selected && refreshTask.revision===revision)return refreshTask.promise;
  const entry={selected,revision};
  refreshTask=entry;lastPollAt=Date.now();
  try{
    entry.promise=(async()=>{
      const epoch=offline.epoch;
      const confirmed=[...offline.events.values()].some(e=>(physicalMovement(e)?sameVoyage(e):sameGate(e))&&e.phase==='ack');
      const since=selected===manifest.context&&!confirmed?manifest.version:'';
      const d=await api('snapshot',{manifest:true,since},true);
      if(epoch!==offline.epoch||selected!==JSON.stringify(context())||revision!==state.revision||!state.token||refreshTask!==entry)return;
      if(d.unchanged && since && d.revision===since){
        $('freshness').textContent='Verificato '+new Date().toLocaleTimeString('it-IT');
      }else if(d.snapshot){
        if(state.snapshot?.occupancy && (typeof d.snapshot.departureCancelled!=='boolean'||!d.snapshot.occupancy||!Array.isArray(d.snapshot.physicalPassengers)))
          throw Error('Versione del servizio imbarco incompatibile.');
        applySnapshot(d.snapshot,d.revision,true);
      }
      else throw Error('Lista incompleta.');
      return true;
    })();
    return await entry.promise;
  }catch(e){if(revision===state.revision)$('freshness').textContent='Dati non aggiornati · '+e.message;throw e;}
  finally{if(refreshTask===entry)refreshTask=null;}
}
function pollOffline(){if(document.hidden||navigator.onLine===false||offline.auth)return;sendPending();if(state.token&&state.port&&manifest.context)refresh().catch(()=>{});}
setInterval(pollOffline,15000);
function renderStats(){
 const closed=state.snapshot?.departureCancelled===true;
 const skipped=state.snapshot?.portSkipped===true;
 const skippedPorts=state.snapshot?.skippedPorts||[];
 $('skippedStops').textContent=skippedPorts.length?'Scali saltati · '+skippedPorts.join(', '):'';
 show('skippedStops',skippedPorts.length>0);
 show('closedSailing',closed);show('stats',!closed&&!skipped);$('listState').disabled=closed;
 $('close').textContent=closed?'CHIUDI POSTAZIONE':'TERMINA IMBARCO';
 $('sbarcoButton').disabled=skipped;
 $('manualButton').disabled=closed||skipped;
 $('manualButton').textContent=closed?'Imbarco bloccato':'Inserimento manuale';
 const submit=$('scanForm').querySelector('button');if(submit)submit.disabled=closed||skipped;
 for(const button of document.querySelectorAll('[data-action="manual"]'))button.disabled=closed||skipped;
 if(closed){
   const counts=state.snapshot.occupancy,estimate=exitEstimate();
   $('portTitle').textContent='Scalo · '+state.port;
   $('aboardNow').textContent=estimate?.aboard??'—';
   $('affectedPax').textContent=counts?(' · '+counts.affected+' interessati'):'';
   $('boardingHistory').textContent=counts?('Già imbarcati '+counts.ever+' · Mai imbarcati '+counts.never):'Dato non disponibile';
   $('occupancyPending').textContent=estimate?.provisional?'Con sbarchi locali in attesa di aggiornamento.':'';
 }
 $('stats').replaceChildren();
 if(closed||skipped)return;
for(const [k,label] of Object.entries({totale:'Prenotati',imbarcati:'Imbarcati',mancanti:'Mancanti'})){const b=el('button',null,'stat');b.append(el('strong',state.snapshot[k]),el('span',label));b.onclick=()=>guarded(async()=>{$('listState').value=k==='totale'?'all':k;await view(k==='totale'?'report':'list');});$('stats').append(b);}}
// The reservation and boarding state are shared by every passenger on the ticket.
function passengerDetails(ticket,holder){
 const counts=ticket.counts;
 if(!Array.isArray(counts)||counts.length!==3||!counts.every(n=>Number.isSafeInteger(n)&&n>=0)||ticket.pax<=1)return null;
 const details=el('details',null,'passenger-names');
 const summary=el('summary','Mostra nomi');
 details.append(summary);
 details.ontoggle=()=>{
   summary.textContent=details.open?'Nascondi nomi':'Mostra nomi';
   if(!details.open||details.childElementCount>1)return;
   const bySlot=new Map((ticket.passenger_names||[]).map(r=>[r.category+'|'+r.index,[r.first_name,r.last_name].filter(Boolean).join(' ')]));
   const list=el('ul'),types=[['adults','Adulto'],['children','Bambino'],['infants','Infant']];
   const holderKind=(ticket.passenger_names||[]).find(p=>p.holder===true)?.category || types[counts.findIndex(n=>n>0)]?.[0];
   types.forEach(([key,caption],group)=>{
     for(let i=0;i<counts[group];i++){
       const owner=key===holderKind&&i===0;
       const name=owner?holder:bySlot.get(key+'|'+i);
       list.append(el('li',(name||'Nome non inserito')+' · '+caption+(owner?' · Intestatario':'')));
     }
   });
   details.append(list);
 };
 return details;
}
function renderList(){
 if(!state.snapshot)return;
 const q=$('search').value.trim().toLowerCase(),filter=$('listState').value;
 if(state.snapshot.departureCancelled){
   const list=$('passengers');list.replaceChildren();
   const people=(state.snapshot.physicalPassengers||[]).filter(r=>r.aboardPax>0&&[r.id,r.nome,r.cognome].join(' ').toLowerCase().includes(q));
   for(const r of people){
     const card=el('div',null,'passenger');
     card.append(el('strong',[r.nome,r.cognome].filter(Boolean).join(' ')),el('p',r.id+' · '+r.aboardPax+' a bordo'));
     list.append(card);
   }
   if(!people.length)list.append(el('p','Nessuna persona a bordo per questa ricerca.'));
   return;
 }
 const rows=(state.snapshot.lista||[]).filter(r=>r.state!=='annullati'&&(filter==='all'||r.state===filter)&&[r.id,r.nome,r.cognome].join(' ').toLowerCase().includes(q));
 const list=$('passengers');
 const opened=new Set([...list.querySelectorAll('details[open]')].map(e=>e.closest('[data-ticket]').dataset.ticket));
 list.replaceChildren();
 for(const r of rows){
   const card=el('div',null,'passenger'),left=el('div');
   const holder=[r.nome,r.cognome].filter(Boolean).join(' ');
   card.dataset.ticket=r.id;
   left.append(el('strong',holder),el('p','Ticket '+r.id+' · '+r.pax+' pax'));
   left.append(el('p','Adulti '+r.counts[0]+' · Bambini '+r.counts[1]+' · Infant '+r.counts[2]),
               el('p',(r.port||state.port)+(r.time?' · '+new Date(r.time).toLocaleString('it-IT'):'')+(r.operator?' · '+r.operator:'')));
   if(r.telefono){const phone=el('a',r.telefono);phone.href='tel:'+r.telefono.replace(/[^+0-9]/g,'');left.append(phone);}
   const names=passengerDetails(r,holder);
   if(names){left.append(names);names.open=opened.has(r.id);}
   card.append(left,el('span',r.state,'state'));list.append(card);
 }
 if(!rows.length)list.append(el('p','Nessun passeggero trovato.'));
}
$('search').oninput=renderList;$('listState').onchange=renderList;
function reportTable(stats){const table=el('table'),head=el('tr');['Stato','Adulti','Bambini','Infant','Totale'].forEach(s=>head.append(el('th',s)));table.append(head);for(const k of ['totale','imbarcati','mancanti']){const tr=el('tr');[{totale:'Prenotati',imbarcati:'Imbarcati',mancanti:'Mancanti'}[k],...stats.counts[k],stats[k]].forEach(s=>tr.append(el('td',s)));table.append(tr);}return table;}
function reportMetrics(stats){
 const grid=el('div',null,'report-metrics');
 for(const [key,label] of Object.entries({totale:'Prenotati',imbarcati:'Imbarcati',mancanti:'Mancanti'})){
  const card=el('div',null,'report-metric metric-'+key);
  card.append(el('span',label),el('strong',stats[key]??0));grid.append(card);
 }
 return grid;
}
function reportHeading(date,corsa,port){
 const head=el('div',null,'report-heading');
 head.append(el('span',dateLabel(date),'report-date'),el('h3',availableTrips.find(t=>t.date===date && t.corsa===corsa)?.label||corsa),el('p','Porto · '+port));return head;
}
function renderReport(){
 if(!state.snapshot)return;
 const root=$('reportContent');
 if(state.snapshot.departureCancelled){
   const counts=state.snapshot.occupancy;
   root.replaceChildren(reportHeading(state.trip.date,state.trip.label||state.trip.corsa,state.port),
     el('h3','Corsa annullata'),el('p',counts.affected+' passeggeri interessati · '+exitEstimate().aboard+' ancora a bordo.'));
   const detail=el('details',null,'history-detail');
   detail.append(el('summary','Dettaglio imbarchi'),el('p','Già imbarcati '+counts.ever+' · Mai imbarcati '+counts.never));
   root.append(detail);return;
 }
 root.replaceChildren(reportHeading(state.trip.date,state.trip.label||state.trip.corsa,state.port+(state.rounds?.[state.port]?' · Controllo '+(state.round||1):'')),reportMetrics(state.snapshot));
 const breakdown=el('section',null,'report-section');breakdown.append(el('h3','Composizione passeggeri'),reportTable(state.snapshot));root.append(breakdown);
 const operators=el('section',null,'report-section');operators.append(el('h3','Imbarcati per operatore'));
 const entries=Object.entries(state.snapshot.operatori||{});
 for(const [op,pax] of entries){const row=el('div',null,'operator-row');row.append(el('span',op),el('strong',pax+' pax'));operators.append(row);}
 if(!entries.length)operators.append(el('p','Nessun imbarco registrato.','report-muted'));
 root.append(operators,el('p','Riepilogo del porto selezionato · '+$('freshness').textContent,'report-muted'));
}
$('print').onclick=()=>window.print();
// Camera patch 1.1: visible container before construction and serialized lifecycle.
let cameraQueue=Promise.resolve(),cameraGeneration=0,torch=false;
const cameraStatus=$('cameraStatus');
function cameraTask(task){const next=cameraQueue.then(task);cameraQueue=next.catch(()=>{});return next;}
// A mobile browser can report an active stream after the preview has stopped delivering frames.
async function recoverForceCamera(){
 if(document.hidden||!state.port||!state.token)return;
 await resumeAfterSbarco(true);
 const generation=cameraGeneration, video=$('reader').querySelector('video');
 if(!video||typeof video.currentTime!=='number')return;
 const initialTime=video.currentTime;
 setTimeout(async()=>{
   if(cameraGeneration!==generation||document.hidden||!state.cameraOn||!state.port||state.view!=='scan')return;
   if(video.currentTime>initialTime&&!video.paused)return;
   try{await stopCamera();if(!document.hidden&&state.port)await startCamera();}
   catch(e){notify(cameraMessage(e));}
 },900);
}
function cameraMessage(e){
  const text=String(e?.message||e||'Errore fotocamera');
  if(/NotAllowed|PermissionDenied|permission denied/i.test(text))return 'Accesso alla fotocamera negato. Consenti la fotocamera nelle impostazioni del sito.';
  if(/NotFound|DevicesNotFound/i.test(text))return 'Nessuna fotocamera disponibile su questo dispositivo.';
  if(/NotReadable|TrackStart|Could not start/i.test(text))return 'Fotocamera occupata. Chiudi le altre app o schede che la utilizzano e riprova.';
  return 'Fotocamera: '+text;
}
async function releaseCamera(){
  const camera=state.camera;
  if(camera){
    if(state.cameraOn||camera.isScanning)await camera.stop();
    camera.clear();
  }
  state.camera=null;state.cameraOn=false;torch=false;
  $('reader').replaceChildren();$('reader').style.display='none';
  show('camera');show('cameraStop',false);show('torch',false);
}
function stopCamera(){
  cameraGeneration++;
  return cameraTask(async()=>{await releaseCamera();cameraStatus.textContent='Fotocamera ferma';});
}
function startCamera(){
  if(state.cameraOn)return Promise.resolve();
  const generation=++cameraGeneration;
  return cameraTask(async()=>{
    if(document.hidden||generation!==cameraGeneration)return;
    if(!window.Html5Qrcode)throw Error('Libreria scanner non disponibile. Ricarica la pagina e riprova.');
    await releaseCamera();
    const reader=$('reader');
    // Override the old #reader:empty rule before the scanner measures its width.
    reader.style.display='block';reader.style.width=Math.min(reader.parentElement.clientWidth,reader.parentElement.clientHeight*4/3)+'px';reader.style.minHeight='0';reader.style.background='#092d3c';
    $('code').blur();
    cameraStatus.textContent='Avvio fotocamera…';
    const camera=new Html5Qrcode('reader');state.camera=camera;
    try{
      // No fixed crop: scan the complete video, including small/rotated viewports.
      await camera.start({facingMode:'environment'},{fps:12,aspectRatio:4/3},code=>{
        if(generation===cameraGeneration&&state.cameraOn&&!state.busy&&!state.scanHold&&state.view==='scan'&&!$('menuDialog').open&&!$('panelDialog').open&&!document.hidden)scan(code);
      },()=>{});
      state.cameraOn=true;
      if(generation!==cameraGeneration||document.hidden){await releaseCamera();return;}
      const video=reader.querySelector('video');
      if(video){video.setAttribute('playsinline','');video.setAttribute('webkit-playsinline','');video.muted=true;video.style.display='block';video.style.width='100%';video.style.height='auto';}
      show('camera',false);show('cameraStop');
      // Optional capability detection must never interrupt a working video stream.
      try{const caps=camera.getRunningTrackCapabilities();show('torch',Boolean(caps?.torch));}catch(e){show('torch',false);}
      cameraStatus.textContent='Fotocamera attiva · inquadra il QR';
    }catch(e){
      try{await releaseCamera();}catch(cleanupError){show('cameraStop');}
      cameraStatus.textContent=cameraMessage(e);
      throw Error(cameraMessage(e));
    }
  });
}
$('camera').onclick=()=>{unlockAudio();guarded(startCamera);};
$('cameraStop').onclick=()=>guarded(stopCamera);
$('torch').onclick=()=>guarded(()=>cameraTask(async()=>{if(!state.cameraOn)return;const next=!torch;await state.camera.applyVideoConstraints({advanced:[{torch:next}]});torch=next;}));
$('settingsTorch').onclick=()=>$('torch').click();
function unlockAudio(){try{audio=audio||new(window.AudioContext||window.webkitAudioContext)();audio.resume();}catch(e){}}
async function scan(code,manual=false){
 code=String(code||'').trim();
 if(!code||state.busy||state.scanHold||Date.now()<boardingResumeAt)return;
 const key=JSON.stringify(context())+'|'+code;
 if(!manual&&state.lastCode===key&&Date.now()-state.lastAt<2500)return;
 state.scanHold=true;
 try{
   unlockAudio();dismiss();state.scannedExit=null;
   let accepted=acceptLocal(code);
   if(accepted.confirmation){
     const wasOn=state.cameraOn, signature=accepted.confirmation, gate=JSON.stringify(context()), session=state.token;
     const dialog=$('forceDialog');
     $('forceDetails').textContent='Ticket '+accepted.r.id+' · Porto sul biglietto: '+accepted.r.port+' · Imbarco attuale: '+state.port;
     dialog.returnValue='cancel';
     const confirmed=await new Promise(resolve=>{
       dialog.onclose=()=>{dialog.onclose=null;resolve(dialog.returnValue==='force');};
       dialog.showModal();
     });
     try{
       if(!confirmed){notify('Imbarco forzato annullato.');return;}
       if(session!==state.token||gate!==JSON.stringify(context()))throw Error('Postazione cambiata. Scansiona di nuovo.');
       accepted=acceptLocal(code,signature);
       if(accepted.confirmation)throw Error('I dati del biglietto sono cambiati. Scansiona di nuovo.');
     }finally{
       if(wasOn)recoverForceCamera().catch(e=>notify(cameraMessage(e)));
     }
   }
   if(!accepted)return;
   if(accepted.esito && labels[accepted.esito]){
     const time=new Date().toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
     const person=accepted.esito==='CORSA_ANNULLATA'?exitPassenger(code):null;
     const detail=person?[person.nome,person.cognome].filter(Boolean).join(' ')+' · '+person.id+' · '+person.aboardPax+' a bordo':'Check-in non registrato · '+time;
     result('error',labels[accepted.esito],detail);
     if(person?.aboardPax)state.scannedExit={context:JSON.stringify(context()),code:person.id};
     sound('ERRORE');
     return;
   }
   const {r,duplicate}=accepted;
   result(duplicate?'warn':'success',state.round>1?(duplicate?'GIÀ CONTROLLATO':'CONTROLLO '+state.round+' CONFERMATO'):(duplicate?'GIÀ IMBARCATO':'IMBARCO CONFERMATO'),
     r.pax+' pax · Adulti '+r.counts[0]+' / Bambini '+r.counts[1]+' / Infant '+r.counts[2]+' · '+(r.port||state.port)+' · Ticket '+r.id);
   const name=el('div',[r.nome,r.cognome].filter(Boolean).join(' '),'result-name');
   $('result').insertBefore(name,$('result').lastChild);
   sound(duplicate?'GIA_USATO':'VALIDO');
 }catch(e){result('error','CHECK-IN NON REGISTRATO',e.name==='QuotaExceededError'?'Memoria locale piena.':e.message);sound('ERRORE');}
 finally{state.lastCode=key;state.lastAt=Date.now();state.scanHold=false;$('code').value='';}
}
$('scanForm').onsubmit=e=>{e.preventDefault();scan($('code').value,true);};
$('lookupForm').onsubmit=e=>{
 e.preventDefault();guarded(async()=>{
   const d=await api('lookup',{code:ticketCode($('lookupCode').value)});
   const holder=[d.nome,d.cognome].filter(Boolean).join(' '),node=$('lookupDetails');
   node.textContent=(d.esito==='TROVATO'?'GIÀ IMBARCATO':labels[d.esito]||d.esito)+(d.ticket?' · '+holder+' · '+d.pax+' pax · '+d.port:'');
   if(d.ticket){
     const names=passengerDetails(d,holder);
     if(names)node.append(names);
   }
 });
};
const exitInputs=['exitAdults','exitChildren','exitInfants'];
function renderExitOptions(){
 const select=$('exitTicket'),selected=select.value||'';
 const closed=state.snapshot?.departureCancelled===true;
 if(closed)$('movementType').value='exit';
 show('movementField',!closed);
 const reboard=$('movementType').value==='reboard';
 $('exitPort').textContent='Scalo · '+state.port;
 $('exitLegend').textContent=reboard?'Persone che tornano a bordo':'Persone che scendono';
 $('undoConfirm').textContent=reboard?'Registra rientro a bordo':'Registra sbarco';
 select.replaceChildren(new Option('Seleziona un biglietto',''));
 for(const person of state.snapshot?.physicalPassengers||[]){
   const number=reboard?person.pax-person.aboardPax:person.aboardPax;
   if(number<1)continue;
   select.add(new Option([person.nome,person.cognome].filter(Boolean).join(' ')+' · '+person.id+' · '+number+(reboard?' sbarcati':' a bordo'),person.id));
 }
 select.value=selected;
 if(state.undo){
   const current=exitPassenger(state.undo.code);
   if(!current||current.physicalRevision!==state.undo.physicalRevision||(closed&&state.undo.kind==='reboard')){
     state.undo=null;show('undoConfirm',false);show('exitQuantities',false);
     $('undoDetails').textContent='Presenza aggiornata. Seleziona di nuovo il biglietto.';
   }
 }
}
function selectExit(code){
 state.undo=null;show('undoConfirm',false);show('exitQuantities',false);
 const r=exitPassenger(code);
 const kind=$('movementType').value==='reboard'?'reboard':'exit';
 if(kind==='reboard'&&state.snapshot?.departureCancelled){$('undoDetails').textContent=labels.CORSA_ANNULLATA;return;}
 if(!r||(kind==='exit'?r.aboardPax:r.pax-r.aboardPax)<1){$('undoDetails').textContent=kind==='exit'?'Nessuna presenza a bordo per questo biglietto.':'Nessuno sbarco da cui rientrare.';return;}
 if(ticketHasUnsettledMovement(r.id)){$('undoDetails').textContent='Attendi la sincronizzazione o verifica il movimento precedente.';return;}
 const max=availableMovementCounts(r,kind);
 if(typeof r.physicalRevision!=='string'||!r.physicalRevision||!max){
   $('undoDetails').textContent='Composizione a bordo da verificare con il responsabile.';return;
 }
 state.undo={...context(),kind,code:r.id,physicalRevision:r.physicalRevision};
 $('undoDetails').textContent=[r.nome,r.cognome].filter(Boolean).join(' ')+' · '+r.id+' · '+r.aboardPax+' a bordo.';
 exitInputs.forEach((id,i)=>{$(id).max=max[i];$(id).value=max[i];});
 show('exitQuantities');show('undoConfirm');validateExitInput();
}
function readExitCounts(){
 return exitInputs.map(id=>{const value=String($(id).value).trim();return /^\d+$/.test(value)?Number(value):NaN;});
}
function validateExitInput(){
 const counts=readExitCounts();
 $('undoConfirm').disabled=!state.undo||!counts.every((n,i)=>Number.isSafeInteger(n)&&n>=0&&n<=Number($(exitInputs[i]).max))||
   !counts.some(n=>n>0);
}
exitInputs.forEach(id=>$(id).oninput=validateExitInput);
$('movementType').onchange=()=>{
 state.undo=null;$('undoCode').value='';$('undoDetails').replaceChildren();$('exitTicket').value='';
 show('undoConfirm',false);show('exitQuantities',false);renderExitOptions();
};
$('exitTicket').onchange=()=>{$('undoCode').value='';selectExit($('exitTicket').value);};
$('undoForm').onsubmit=e=>{e.preventDefault();selectExit($('undoCode').value.trim()||$('exitTicket').value);};
// Keep the healthy camera stream alive while leaving the sbarco panel.
async function resumeAfterSbarco(wasOn){
 if(!wasOn||document.hidden||!state.token||!state.port)return;
 const video=$('reader').querySelector('video');
 const tracks=video?.srcObject?.getVideoTracks?.();
 if(state.cameraOn&&tracks?.some(t=>t.readyState==='ended'))await stopCamera();
 if(!state.cameraOn)await startCamera();
 else if(video?.paused){
   try{await video.play();}catch(e){await stopCamera();await startCamera();}
 }
}
$('undoConfirm').onclick=()=>guarded(async()=>{
 if(!state.undo)return;
 const counts=readExitCounts();
 const qty=counts.reduce((sum,n)=>sum+n,0);
 if(!Number.isSafeInteger(qty)||qty<1)throw Error('Indica quante persone scendono.');
 const target=state.undo,action=target.kind==='reboard'?'RIENTRO':'SBARCO';
 if(!confirm('Registrare '+(action==='RIENTRO'?'il rientro':'lo sbarco')+' di '+qty+' persone a '+state.port+' per '+target.code+'?'))return;
 const event=queueExit(target,counts),wasOn=state.cameraOn;
 state.undo=null;state.scannedExit=null;show('undoConfirm',false);show('exitQuantities',false);
 boardingResumeAt=Date.now()+3000;
 state.lastCode=JSON.stringify(context())+'|'+target.code;state.lastAt=boardingResumeAt;
 $('undoCode').value='';$('undoDetails').replaceChildren();dismiss();
 const detail=qty+' persone · '+event.port+' · '+event.code;
 result('warn',action+' SALVATO SUL TELEFONO',detail+' · Da sincronizzare.');
 sound('VALIDO');
 // The ID and passenger breakdown are durable before the operator can scan again.
 // A timeout retries the identical ID from the outbox, including after a reload.
 sendPending().then(()=>{
   if(!sameGate(event)||state.lastCode!==JSON.stringify(context())+'|'+target.code||!state.token)return;
   if(offline.events.get(event.id)?.phase==='review')result('error',action+' DA VERIFICARE',detail+' · Consulta la coda.');
   if(offline.events.get(event.id)?.phase==='ack')result('success',action+' CONFERMATO',detail);
   if(navigator.onLine!==false)refresh().catch(()=>{});
 }).catch(e=>notify(e.message));
 try{await resumeAfterSbarco(wasOn);}catch(e){notify('Sbarco salvato. '+cameraMessage(e));}
});
$('close').onclick=()=>guarded(async()=>{if(!state.port)throw Error('Nessun imbarco aperto.');if(unsettledGate())throw Error('Prima della chiusura attendi gli invii e verifica gli esiti di questo porto.');const cancelled=state.snapshot?.departureCancelled;
 if(!confirm(cancelled?'Chiudere la postazione per questa corsa annullata?':'Salvare il riepilogo di '+state.port+' e terminare questa postazione?'))return;
 if(!cancelled){const d=await api('close',{requestId:state.closeId});if(d.esito!=='OK')throw Error(d.esito);}
 clearManifest();dismiss();state.revision++;await stopCamera();state.trip=null;state.port='';state.snapshot=null;show('operation',false);show('setup');notify(cancelled?'Postazione chiusa.':'Riepilogo salvato nello storico.');await loadTrips();});
let historyRows=[];
function renderHistory(){
 const query=$('historySearch').value.trim().toLocaleLowerCase('it-IT');
 const rows=historyRows.filter(r=>[dateLabel(r.date),r.corsa,r.port,r.operator].join(' ').toLocaleLowerCase('it-IT').includes(query));
 $('historyCount').textContent=rows.length+' riepiloghi'+(query?' trovati':' salvati');
 const root=$('historyContent');root.replaceChildren();
 for(const r of rows){
  const card=el('article',null,'history-card');card.append(reportHeading(r.date,r.corsa,r.port+(r.controls>1?' · Controllo '+r.round:'')));
  const total=el('div',null,'history-total');total.append(el('span','Imbarcati'),el('strong',(r.stats.imbarcati??0)+' pax'));card.append(total);
  card.append(el('p','Operatore · '+r.operator+' · Chiusura '+new Date(r.closedAt).toLocaleString('it-IT'),'report-muted'));
  const detail=el('details',null,'history-detail');detail.append(el('summary','Dettagli e statistiche'),reportMetrics(r.stats),reportTable(r.stats));
  const b=el('button','Elimina riepilogo','history-delete');b.type='button';
  b.onclick=()=>guarded(async()=>{
   if(!confirm('Eliminare questo riepilogo? I check-in non saranno cancellati.'))return;
   const res=await api('deleteHistory',{id:r.id});if(res.esito!=='OK')throw Error(res.esito);await history();
  });detail.append(b);card.append(detail);root.append(card);
 }
 if(!rows.length)root.append(el('p',query?'Nessun riepilogo corrisponde alla ricerca.':'Nessun imbarco salvato nello storico.','report-empty'));
}
async function history(){
 $('historyCount').textContent='Caricamento storico…';
 try{const d=await api('history');historyRows=d.history;renderHistory();}
 catch(e){$('historyCount').textContent='Storico non aggiornato';throw e;}
}
$('historySearch').oninput=renderHistory;
$('historySetup').onclick=()=>guarded(()=>view('history'));
let resumeVisible=false;
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){
   resumeVisible=state.cameraOn && Boolean(state.port);
   if($('forceDialog').open)$('forceDialog').close('cancel');
   stopCamera().catch(e=>notify(cameraMessage(e)));
 }else if(state.token&&state.port){
   if(resumeVisible){resumeVisible=false;cameraQueue.then(()=>resumeAfterSbarco(true)).catch(e=>notify(cameraMessage(e)));}
   refresh().catch(e=>notify(e.message));
 }
});
window.addEventListener('offline',()=>notify('Connessione assente. La scansione usa la lista locale.'));

function viewport(){document.documentElement.style.setProperty('--app-height',Math.round(window.visualViewport?.height||innerHeight)+'px');}
window.visualViewport?.addEventListener('resize',viewport);window.addEventListener('resize',viewport);viewport();
serverStatus('unknown','Server: da verificare');serverFreshness();
setInterval(serverFreshness,10000);
window.addEventListener('offline',()=>{serverSequence++;serverStatus('offline','Connessione assente');});
window.addEventListener('online',()=>{serverStatus('unknown','Server: da verificare');pollOffline();});
document.addEventListener('visibilitychange',serverFreshness);

// Zebra/DataWedge keyboard output: suffix Enter, outside editable controls.
let wedge='',wedgeAt=0;
document.addEventListener('keydown',e=>{
 if($('operation').hidden||!state.port||state.view!=='scan'||$('menuDialog').open||$('panelDialog').open||/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))return;
 if(e.ctrlKey||e.metaKey||e.altKey)return;
 if(Date.now()-wedgeAt>150)wedge='';wedgeAt=Date.now();
 if(e.key==='Enter'){if(wedge){e.preventDefault();scan(wedge,true);wedge='';}return;}
 if(e.key.length===1)wedge=(wedge+e.key).slice(-2048);
});

$('renewLogin').onclick=()=>guarded(reset);
initialiseOffline();
