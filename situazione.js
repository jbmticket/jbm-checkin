'use strict';
$('goGate').onclick=()=>guarded(async()=>{show('moduleHome',false);show('setup');await loadTrips();});
$('backGate').onclick=()=>{show('setup',false);show('moduleHome');};
$('port').onchange=()=>{
  const rounds=state.trip?.cancelled?[]:(state.rounds?.[$('port').value]||[]), select=$('gateRound');
  select.replaceChildren();
  show('roundField',rounds.length>1);
  state.round=1;$('start').disabled=false;
  if(rounds.length<2)return;
  const next=rounds.findIndex(value=>value!=='Chiuso');
  rounds.forEach((value,i)=>{
    const label=value==='Chiuso'?'chiuso':value==='Aperto'?'in corso':i===next?'disponibile':'da aprire';
    const opt=new Option('Controllo '+(i+1)+' di '+rounds.length+' · '+label,String(i+1));
    opt.disabled=i!==next;select.add(opt);
  });
  select.selectedIndex=next<0?rounds.length-1:next;state.round=next+1;
  $('start').disabled=next<0;
};
$('gateRound').onchange=()=>{state.round=Number($('gateRound').value)||1;};

// Each return edit belongs to one installation, operator, dated trip and ticket.
// Only queued instructions are durable. Passenger names stay in session memory.
const journey={cache:new Map(),trips:[],selected:null,editing:false,from:'moduleHome',
  serial:0,loading:false,sending:false,query:'',filter:'all',backCamera:false};
const returnPrefix='jbm:return:1:'+offline.prefix+'|';
function returnEdits(){
  return Object.keys(localStorage).filter(k=>k.startsWith(returnPrefix))
    .map(k=>JSON.parse(localStorage.getItem(k))).filter(e=>e.operator===state.operator)
    .sort((a,b)=>a.at-b.at||a.version-b.version);
}
function showReturnQueue(){
  if(!state.token||state.readonly){show('returnQueue',false);return;}
  const rows=returnEdits(),review=rows.filter(e=>e.error);
  show('returnQueue',rows.length>0);
  const container=$('returnQueue');
  container.textContent='Rientri da inviare: '+(rows.length-review.length)+' · Da verificare: '+review.length;
  for(const entry of review){
    const row=el('div'),button=el('button','Verificato');
    row.append(el('span',dateLabel(entry.date)+' · '+entry.ticket+' · '+entry.error+' '),button);
    button.onclick=()=>guarded(async()=>{
      if(!confirm('Archiviare la modifica locale a '+entry.ticket+' dopo la verifica?'))return;
      localStorage.removeItem(returnPrefix+entry.event);showReturnQueue();if(journey.selected)await updateJourney();
    });container.append(row);
  }
}
const tripKey=t=>JSON.stringify([t.date,t.corsa]);
function afterJourneyLogin(){
  showReturnQueue();if(!state.readonly)sendReturns();
  document.querySelectorAll('#menuDialog details').forEach(section=>{
    section.hidden=state.readonly&&!section.contains($('logout'));
  });
  document.querySelectorAll('#menuDialog [data-action]').forEach(button=>button.hidden=state.readonly);
  show('close',!state.readonly);
}
function resetJourney(){
  availableTrips=[];
  journey.cache.clear();journey.trips=[];journey.selected=null;journey.serial++;journey.editing=false;
  $('situationBody').replaceChildren();show('returnQueue',false);show('situationPanel',false);
}
async function fetchJourney(t){
  const token=state.token, reply=await api('situation',{date:t.date,corsa:t.corsa,port:'',round:1},true);
  if(token!==state.token)return;
  if(!Array.isArray(reply.tickets)||!Array.isArray(reply.ports))throw Error('Aggiorna il servizio Imbarco con il Code.gs del pacchetto in uso.');
  const key=tripKey(t),prior=journey.cache.get(key);
  if(!prior||prior.updated<=reply.updated){
    const previous=new Map((prior?.tickets||[]).map(r=>[r.id,r]));
    for(const r of reply.tickets){
      const old=previous.get(r.id);
      if(!r.oneWayDestination&&old&&old.version>r.version)Object.assign(r,{version:old.version,returnPort:old.returnPort});
    }
    journey.cache.set(key,reply);
  }
}
function warmJourney(t){fetchJourney(t).catch(()=>{});}
async function openJourney(edit){
  if(edit&&state.readonly)throw Error('Accesso di sola consultazione.');
  journey.from=!$('operation').hidden?'operation':!$('setup').hidden?'setup':'moduleHome';
  journey.backCamera=state.cameraOn;
  dismiss();
  if(journey.backCamera)await stopCamera();
  journey.editing=edit;journey.query='';journey.serial++;
  for(const id of ['moduleHome','setup','operation'])show(id,false);
  show('situationPanel');show('menuButton',false);
  $('situationTitle').textContent=edit?'Scali di rientro':'Situazione corse';
  $('situationBody').replaceChildren();$('situationStatus').textContent='Caricamento corse…';
  let trips=availableTrips.length?availableTrips:journey.trips;
  $('situationDay').replaceChildren();$('situationTrip').replaceChildren();
  try{if(navigator.onLine===false)throw Error('Offline · Elenco corse non disponibile.');const d=await api('corse',{port:'',round:1},true);trips=d.corse;}catch(err){if(!trips.length){$('situationStatus').textContent=err.message;return;}}
  journey.trips=trips;
  const day=$('situationDay'),dates=[...new Set(trips.map(t=>t.date))].sort();
  day.replaceChildren(new Option('Seleziona data',''));
  dates.forEach(d=>day.add(new Option(dateLabel(d),d)));
  day.value=state.trip?.date||($('tripDay').value)||dates.find(d=>d>=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date()))||dates.at(-1)||'';
  journeyDays();
  if(state.trip){
    $('situationTrip').value=state.trip.corsa;
    await selectJourney();
  }
}
function journeyDays(){
  journey.serial++;journey.selected=null;
  const select=$('situationTrip'), trips=journey.trips.filter(t=>t.date===$('situationDay').value);
  select.replaceChildren(new Option('Seleziona corsa',''));
  for(const t of trips){
    let label=t.label||t.corsa;
    if(trips.some(other=>other!==t&&(other.label||other.corsa)===label))label+=' · '+[t.time,t.nave,t.corsa].filter(Boolean).join(' · ');
    select.add(new Option(label,t.corsa));
  }
  $('situationBody').replaceChildren();$('situationStatus').textContent=trips.length?'':'Nessuna corsa per la data scelta.';
}
async function selectJourney(){
  const trip=journey.trips.find(t=>t.date===$('situationDay').value&&t.corsa===$('situationTrip').value);
  journey.selected=trip;journey.query='';journey.filter='all';journey.serial++;$('situationBody').replaceChildren();
  if(trip)await updateJourney();
}
async function updateJourney(){
  const t=journey.selected,serial=journey.serial;
  if(!t)return;
  const cached=journey.cache.get(tripKey(t));if(cached)drawJourney();
  if(navigator.onLine===false){$('situationStatus').textContent=cached?'Offline · Dati del '+new Date(cached.updated).toLocaleString('it-IT'):'Lista non ancora scaricata. Collegati per caricarla.';return;}
  else $('situationStatus').textContent='Caricamento passeggeri…';
  try{await fetchJourney(t);if(serial===journey.serial)drawJourney();}
  catch(err){if(serial===journey.serial)$('situationStatus').textContent=(cached?'Ultimi dati '+new Date(cached.updated).toLocaleTimeString('it-IT')+' · ':'')+err.message;}
}
function drawJourney(){
  const t=journey.selected;if(!t)return;
  const data=journey.cache.get(tripKey(t));if(!data)return;
  const root=$('situationBody'),pending=returnEdits().filter(e=>e.date===t.date&&e.corsa===t.corsa);
  const opened=new Set([...root.querySelectorAll('[data-ticket] details[open]')].map(e=>e.closest('[data-ticket]').dataset.ticket));
  root.replaceChildren();
  $('situationStatus').textContent='Tutti i banchi · Aggiornato '+new Date(data.updated).toLocaleString('it-IT')+(pending.length?' · Modifiche locali: '+pending.length:'');
  if(t.cancelled || data.departureCancelled){
    root.append(el('h2','Corsa annullata'));
    if(data.occupancy){
      const o=data.occupancy,summary=el('div',null,'journey-total');
      summary.append(el('span','Persone a bordo'),el('strong',o.aboard));
      const history=el('details',null,'history-detail');
      history.append(el('summary','Dettaglio imbarchi'),el('p','Già imbarcati '+o.ever+' · Mai imbarcati '+o.never));
      root.append(summary,el('p',o.affected+' passeggeri interessati'),history);
    }
    if(Array.isArray(data.physicalPassengers)){
      root.append(el('h2','Persone da sbarcare'));
      for(const row of data.physicalPassengers.filter(r=>r.aboardPax>0))
        root.append(el('p',[row.nome,row.cognome].filter(Boolean).join(' ')+' · '+row.id+' · '+row.aboardPax+' a bordo'));
    }
    return;
  }
  if(data.skippedPorts?.length)root.append(el('p','Scali saltati · '+data.skippedPorts.join(', '),'report-muted'));
  const localBoardings=new Map([...offline.events.values()].filter(e=>e.origin&&(e.round||1)===1&&e.phase!=='review'&&e.date===t.date&&e.corsa===t.corsa).map(e=>[e.code,e.port]));
  const tickets=data.tickets.map(original=>{
    const r={...original,boarded:original.boarded||localBoardings.get(original.id)||''};
    const edit=pending.filter(e=>e.ticket===r.id&&!e.error).at(-1);
    return edit&&!r.oneWayDestination?{...r,returnPort:edit.returnPort,pending:true}:r;
  });
  const allPax=tickets.reduce((n,r)=>n+r.pax,0),ends=new Map();
  let oneWayPax=0;
  for(const ticket of tickets){
    const end=ticket.oneWayDestination;
    if(end){oneWayPax+=ticket.pax;ends.set(end,(ends.get(end)||0)+ticket.pax);}
  }
  if(oneWayPax){
    const filters=el('div',null,'journey-filters');
    for(const [key,label,count] of [['all','Prenotati',allPax],['full','Completo',allPax-oneWayPax],['oneway','Solo andata',oneWayPax]]){
      const button=el('button',null,'ghost');
      button.append(el('span',label),el('strong',count));
      button.setAttribute('aria-pressed',String(journey.filter===key));
      button.onclick=()=>{journey.filter=key;drawJourney();$('situationPeople').scrollIntoView({block:'start'});};
      filters.append(button);
    }
    root.append(filters,el('p','Sola andata per destinazione · '+[...ends].map(([end,n])=>end+' '+n).join(' · '),'report-muted'));
  }else{
    journey.filter='all';
    const total=el('div',null,'journey-total');total.append(el('span','Passeggeri previsti'),el('strong',allPax));root.append(total);
  }
  function table(title,heads,columns){
    root.append(el('h2',title));
    const grid=el('table',null,'port-summary'),head=el('tr');
    heads.forEach(h=>head.append(el('th',h)));grid.append(head);
    const ports=new Map(data.ports.map(port=>[port,[0,0]]));
    for(const r of tickets)columns.forEach((portFor,i)=>{
      const port=portFor(r);if(!port)return;
      if(!ports.has(port))ports.set(port,[0,0]);
      ports.get(port)[i]+=r.pax;
    });
    for(const [port,counts] of ports){
      const tr=el('tr');[port,...counts].forEach(v=>tr.append(el('td',v)));grid.append(tr);
    }
    root.append(grid);
  }
  table('Imbarco per scalo',['Scalo','Prenotati','Saliti'],[r=>r.booked,r=>r.boarded]);
  table('Ritorno per scalo',['Scalo','Previsti','Già imbarcati'],[r=>r.returnPort,r=>r.boarded?r.returnPort:'']);
  const listTitle=el('h2',{all:'Lista passeggeri',full:'Lista passeggeri · Completo',oneway:'Lista passeggeri · Solo andata'}[journey.filter]);
  listTitle.id='situationPeople';root.append(listTitle);
  const search=el('input');search.type='search';search.placeholder='Cerca intestatario o biglietto';search.setAttribute('aria-label',search.placeholder);
  search.value=journey.query;const list=el('div');root.append(search,list);
  function renderPeople(){
    list.replaceChildren();const q=journey.query.toLocaleLowerCase('it-IT');
    for(const r of tickets.filter(r=>(r.name+' '+r.id).toLocaleLowerCase('it-IT').includes(q))){
      if(journey.filter==='oneway'&&!r.oneWayDestination||journey.filter==='full'&&r.oneWayDestination)continue;
      const card=el('div',null,'traveller');
      card.append(el('strong',r.name||r.id),el('small',r.id+' · '+r.pax+' pax'),
        el('small','Scalo prenotato: '+r.booked),el('small','Salito a: '+(r.boarded||'In attesa')),
        el('small',r.oneWayDestination?'Sola andata · Sbarco a '+r.oneWayDestination:'Rientro: '+r.returnPort+(r.pending?' · Da inviare':'')));
      card.dataset.ticket=r.id;
      const names=passengerDetails(r,r.name);
      if(names){card.append(names);names.open=opened.has(r.id);}
      if(journey.editing&&!r.oneWayDestination){
        const outstanding=pending.find(e=>e.ticket===r.id&&e.error);
        if(outstanding?.error){
          card.append(el('small',outstanding.error));
          const resolve=el('button','Verificato · ricarica','ghost');
          resolve.onclick=()=>guarded(async()=>{await fetchJourney(t);localStorage.removeItem(returnPrefix+outstanding.event);showReturnQueue();drawJourney();});card.append(resolve);
        }else{
          const button=el('button','Modifica rientro','ghost');
          button.onclick=()=>editReturn(t,r,data.ports);card.append(button);
        }
      }
      list.append(card);
    }
    if(!list.children.length)list.append(el('p','Nessun biglietto trovato.'));
  }
  search.oninput=()=>{journey.query=search.value;renderPeople();};renderPeople();
}
function editReturn(t,r,ports){
  const dialog=$('returnDialog'),select=$('newReturnPort');
  $('returnDetails').textContent=[r.name,r.id,r.pax+' passeggeri'].join(' · ');
  select.replaceChildren(...ports.map(port=>new Option(port,port)));select.value=r.returnPort;
  $('saveReturn').onclick=()=>guarded(async()=>{
    if(!offline.ready)throw Error('Memoria locale non disponibile. Riapri la postazione in una sola scheda.');
    if(!select.value||select.value===r.returnPort){dialog.close();return;}
    const entries=returnEdits().filter(e=>e.date===t.date&&e.corsa===t.corsa&&e.ticket===r.id);
    const event=crypto.randomUUID(),last=entries.at(-1);
    const edit={date:t.date,corsa:t.corsa,ticket:r.id,stamp:r.stamp,returnPort:select.value,version:Math.max(r.version,last?last.version+1:0),event,at:Date.now(),operator:state.operator};
    localStorage.setItem(returnPrefix+event,JSON.stringify(edit));dialog.close();showReturnQueue();drawJourney();sendReturns();
  });
  dialog.showModal();
}
async function sendReturns(){
  if(journey.sending||!offline.ready||!state.token||state.readonly||offline.auth||navigator.onLine===false)return;
  journey.sending=true;
  const session=state.token;
  try{
    const blocked=new Set();let sent=false;
    for(const e of returnEdits()){
      if(session!==state.token)break;
      const key=JSON.stringify([e.date,e.corsa,e.ticket]);
      if(e.error){blocked.add(key);continue;}
      if(blocked.has(key))continue;
      const reply=await api('changeReturn',{...e,port:'',round:1},true);
      if(reply.esito!=='OK'){
        blocked.add(key);localStorage.setItem(returnPrefix+e.event,JSON.stringify({...e,error:reply.message||reply.esito}));continue;
      }
      const cached=journey.cache.get(tripKey(e)),r=cached?.tickets.find(r=>r.id===e.ticket);
      if(r&&r.version<=reply.version)Object.assign(r,{returnPort:e.returnPort,version:reply.version});
      localStorage.removeItem(returnPrefix+e.event);sent=true;
    }
    if(sent&&journey.selected&&!$('situationPanel').hidden&&!$('returnDialog').open)drawJourney();
  }catch(err){if(journey.editing&&!$('situationPanel').hidden)$('situationStatus').textContent=err.message;}
  finally{journey.sending=false;showReturnQueue();}
}
$('backSituation').onclick=()=>guarded(async()=>{
  journey.serial++;journey.selected=null;show('situationPanel',false);show(journey.from);show('menuButton');
  if(journey.from==='operation'&&journey.backCamera)await startCamera();
});
$('goSituation').onclick=()=>guarded(()=>openJourney(false));
$('manageReturns').onclick=()=>guarded(()=>openJourney(true));
$('situationDay').onchange=journeyDays;$('situationTrip').onchange=selectJourney;
$('cancelReturn').onclick=()=>$('returnDialog').close();
setInterval(async()=>{
  if(document.hidden||!state.token)return;
  showReturnQueue();await sendReturns();
  if(!$('situationPanel').hidden&&!$('returnDialog').open&&journey.selected&&!journey.loading&&
    !$('situationBody').contains(document.activeElement)){
    journey.loading=true;try{await updateJourney();}finally{journey.loading=false;}
  }
},15000);
