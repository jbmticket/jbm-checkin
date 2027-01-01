'use strict';
// One tab owns the durable queue for this deployment. Each acceptance is one
// synchronous storage write, independent of Sheets and of the size of the list.
const offline={
  prefix:'jbm:offline:1:'+location.pathname.replace(/[^/]*$/,'')+'|'+window.JBM_CONFIG?.apiUrl+'|',
  events:new Map(),ready:false,sending:false,epoch:0,auth:false,error:''
};
function initialiseOffline(){
  if(!navigator.locks){offline.error='Serve un browser aggiornato con Web Locks su HTTPS.';queueStatus();return;}
  navigator.locks.request(offline.prefix,{ifAvailable:true},async lock=>{
    if(!lock){offline.error='Check-in aperto in un’altra scheda. Chiudila e ricarica.';queueStatus();return;}
    for(const k of Object.keys(localStorage)){
      if(!k.startsWith(offline.prefix))continue;
      const e=JSON.parse(localStorage.getItem(k));
      if(!e?.id||k!==offline.prefix+e.id||!['pending','review','ack'].includes(e.phase))throw Error('Registro locale non leggibile.');
      offline.events.set(e.id,e);
    }
    offline.ready=true;queueStatus();
    await new Promise(()=>{}); // released by the browser when the page is destroyed
  }).catch(e=>{offline.ready=false;offline.error=e.message;queueStatus();});
}
function storeEvent(e){
  localStorage.setItem(offline.prefix+e.id,JSON.stringify(e));
  offline.events.set(e.id,e);
}
function removeEvent(e){
  localStorage.removeItem(offline.prefix+e.id);offline.events.delete(e.id);
}
function physicalMovement(e){return e.kind==='exit'||e.kind==='reboard';}
function sameVoyage(e){return e.date===state.trip?.date && e.corsa===state.trip?.corsa;}
function sameGate(e){
  return sameVoyage(e)&&e.port===state.port&&(e.round||1)===(state.round||1);
}
function queueStatus(){
  const all=[...offline.events.values()], pending=all.filter(e=>e.phase==='pending');
  const review=all.filter(e=>e.phase==='review');
  $('queueStatus').textContent='Da inviare: '+pending.length+' · Da verificare: '+review.length+
    (offline.error?' · '+offline.error:'');
  $('renewLogin').hidden=!offline.auth;
  const list=$('queueReview');list.replaceChildren();
  for(const e of review){
    const row=el('div'),why=labels[e.reason]||({IMBARCO_CHIUSO:'IMBARCO CHIUSO',DATI_MODIFICATI:'DATI MODIFICATI',ESITO_DA_VERIFICARE:'REGISTRAZIONE INTERROTTA'}[e.reason])||e.reason;
    row.append(el('span',(e.kind==='exit'?'Sbarco · ':e.kind==='reboard'?'Rientro · ':'Imbarco · ')+dateLabel(e.date)+' · '+e.corsa+' · '+e.port+' · '+e.code+' · '+why+(e.reason==='CORSA_ANNULLATA'?' · Verifica la presenza con il responsabile al banco. ':' ')));
    const canReviewHere=sameGate(e)||(sameVoyage(e)&&(physicalMovement(e)||['CORSA_ANNULLATA','SCALO_SALTATO'].includes(e.reason)));
    if(state.operator===e.operator&&canReviewHere){
      const button=el('button','Verificato');button.onclick=()=>guarded(async()=>{
        if(!confirm('Hai verificato il biglietto '+e.code+' e la situazione del passeggero?'))return;
        if(!await refresh())throw Error('Attendi il prossimo aggiornamento della lista e riprova.');
        removeEvent(e);queueStatus();
      });row.append(button);
    }
    list.append(row);
  }
  const others=new Set(all.filter(e=>e.phase!=='ack'&&e.operator!==state.operator).map(e=>e.operator));
  if(others.size&&state.token)list.append(el('small','Operazioni salvate per: '+[...others].join(', ')+'. Accedi con il relativo operatore.'));
}
function paintPending(e,render=true){
  if(physicalMovement(e)||state.snapshot?.departureCancelled||state.snapshot?.portSkipped)return;
  const r=manifest.codes.get(ticketCode(e.code));
  if(!sameGate(e)||!r||r.id!==e.code||r.qr!==e.qr)return;
  if(r.alternate){
    Object.assign(r,{state:'imbarcati',port:e.port,operator:e.operator,time:new Date(e.at).toISOString()});
    if(!state.snapshot.lista.includes(r)){
      state.snapshot.lista.push(r);
      state.snapshot.totale+=r.pax;state.snapshot.imbarcati+=r.pax;
      r.counts.forEach((v,i)=>{state.snapshot.counts.totale[i]+=v;state.snapshot.counts.imbarcati[i]+=v;});
      state.snapshot.operatori[e.operator]=(state.snapshot.operatori[e.operator]||0)+r.pax;
    }
    if(render)renderStats();
    return;
  }
  applyBoardingReceipt({esito:'VALIDO',ticket:e.code,pax:e.pax,counts:e.counts,
    port:r.port,time:new Date(e.at).toISOString(),operator:e.operator},e.code,render);
}
function mergeOffline(fresh){
  for(const e of offline.events.values()){
    if(!sameVoyage(e))continue;
    if(e.phase==='ack'&&fresh&&(physicalMovement(e)||sameGate(e))){removeEvent(e);continue;}
    if(sameGate(e)&&e.phase!=='review')paintPending(e,false);
  }
  queueStatus();
}
function acceptLocal(code,approval){
  if(!offline.ready)throw Error(offline.error||'Memoria locale non pronta.');
  if(manifest.context!==JSON.stringify(context())||!Array.isArray(state.snapshot?.lista))throw Error('Apri l’imbarco e scarica la lista.');
  if(state.snapshot.portSkipped)return {esito:'SCALO_SALTATO'};
  const key=ticketCode(code);
  if(manifest.codes.has(key)&&!manifest.codes.get(key))throw Error('Codice ambiguo nella lista.');
  const r=manifest.codes.get(key);
  if(state.snapshot.departureCancelled){
    if(manifest.cancelled.has(key))return {esito:'CORSA_ANNULLATA'};
    if(r?.state==='annullati')return {esito:'ANNULLATO'};
    if(r||exitPassenger(key))return {esito:'CORSA_ANNULLATA'};
    return {esito:'NON_TROVATO'};
  }
  if(!r)return {esito:'NON_TROVATO'};
  if(manifest.codes.get(ticketCode(r.id))!==r||manifest.codes.get(ticketCode(r.qr))!==r)throw Error('Codice ambiguo nella lista.');
  if(r.state==='annullati')return {esito:'ANNULLATO'};
  for(const e of offline.events.values()){
    if(physicalMovement(e))continue;
    if(e.date===state.trip?.date&&e.corsa===state.trip?.corsa&&e.code===r.id&&(e.round||1)===(state.round||1)&&(sameGate(e)||(state.snapshot.boardingPiers||[]).includes(e.port)&&(state.snapshot.boardingPiers||[]).includes(state.port))){
      if(e.phase==='review')throw Error('Biglietto da verificare. Consulta gli esiti di sincronizzazione.');
      return {duplicate:true,r};
    }
  }
  if(r.state==='imbarcati'||r.alreadyBoarded)return {duplicate:true,r};
  if(r.state!=='mancanti'||!Array.isArray(r.counts)||r.counts.length!==3||
     !r.counts.every(n=>Number.isSafeInteger(n)&&n>=0)||r.pax<=0||
     r.counts.reduce((x,y)=>x+y,0)!==r.pax)throw Error('Dati passeggeri non validi.');
  if(r.alternate){
    const signature=JSON.stringify([state.token,context(),r.id,r.qr,r.port,r.counts,r.pax]);
    if(approval!==signature)return {confirmation:signature,r};
  }
  const e={id:crypto.randomUUID(),...context(),code:r.id,qr:r.qr,pax:r.pax,
    counts:r.counts.slice(),at:Date.now(),operator:state.operator,phase:'pending',force:!!r.alternate,origin:r.origin===true,
    ...(r.ticketRevision==null?{}:{ticketRevision:r.ticketRevision})};
  storeEvent(e);paintPending(e);queueStatus();
  return {duplicate:false,r};
}
async function sendPending(){
  if(state.readonly||offline.sending||!offline.ready||offline.auth||!state.token||navigator.onLine===false)return;
  offline.sending=true;
  const session=state.token,operator=state.operator;
  try{
    while(state.token===session){
      const available=[...offline.events.values()].filter(e=>e.operator===operator&&e.phase==='pending');
      if(!available.length)break;
      available.sort((a,b)=>a.at-b.at);
      const first=available[0];
      const gate={date:first.date,corsa:first.corsa,port:first.port,round:first.round||1};
      if(physicalMovement(first)){
        const reply=await api(first.kind==='reboard'?'reboard':'disembark',{...gate,event:first.id,code:first.code,qty:first.qty,
          exitCounts:first.exitCounts,physicalRevision:first.physicalRevision,at:first.at},true);
        if(reply.esito==='OK'&&(reply.event!==first.id||reply.qty!==first.qty))throw Error('Ricevuta movimento non valida.');
        settleEvent(first,reply.esito==='OK',reply.esito);
      }else{
        const events=[];
        for(const e of available){
          if(physicalMovement(e)||e.date!==first.date||e.corsa!==first.corsa||e.port!==first.port||(e.round||1)!==gate.round||events.length===12)break;
          events.push(e);
        }
        const res=await api('offlineBatch',{...gate,events:events.map(({id,code,qr,pax,counts,at,force,ticketRevision})=>
          ({id,code,qr,pax,counts,at,force,...(ticketRevision==null?{}:{ticketRevision})}))},true);
        if(!Array.isArray(res.results)||res.results.length!==events.length)throw Error('Risposta incompleta.');
        for(const [i,e] of events.entries()){
          const reply=res.results[i];
          if(reply.id!==e.id||typeof reply.esito!=='string')throw Error('Ricevuta non valida.');
          settleEvent(e,reply.esito==='VALIDO',reply.esito);
        }
      }
      offline.epoch++;offline.error='';manifest.version='';queueStatus();
      if(state.snapshot?.departureCancelled)renderStats();
      // The next full refresh replaces provisional counters and accepted receipts.
    }
  }catch(e){offline.error=e.message;queueStatus();}
  finally{offline.sending=false;}
}
function unsettledGate(){
  return [...offline.events.values()].some(e=>sameGate(e)&&e.phase!=='ack');
}

function settleEvent(event,ok,reason){
  const inContext=physicalMovement(event)?sameVoyage(event):sameGate(event);
  if(ok&&!inContext)removeEvent(event);
  else storeEvent({...event,phase:ok?'ack':'review',reason});
}
function exitPassenger(code){
  const key=ticketCode(code);
  if(!key)return null;
  const matches=(state.snapshot?.physicalPassengers||[]).filter(r=>ticketCode(r.id)===key||ticketCode(r.qr)===key);
  return matches.length===1?matches[0]:null;
}
function ticketHasUnsettledMovement(id){
  return [...offline.events.values()].some(e=>sameVoyage(e)&&e.code===id&&(physicalMovement(e)||e.phase!=='ack'));
}
function exitEstimate(){
  const occupancy=state.snapshot?.occupancy;
  if(!occupancy)return null;
  let aboard=occupancy.aboard,provisional=false;
  for(const e of offline.events.values()){
    if(!sameVoyage(e)||!physicalMovement(e)||e.phase==='review')continue;
    const person=exitPassenger(e.code);
    if(person&&person.physicalRevision===e.physicalRevision){
      aboard+=e.kind==='reboard'?e.qty:-e.qty;
      provisional=true;
    }
  }
  return {aboard:Math.max(0,aboard),provisional};
}
function availableMovementCounts(person,kind){
  const n=person?.aboardCounts;
  if(!Array.isArray(n)||n.length!==3||!n.every(Number.isSafeInteger)||!Array.isArray(person.counts)||person.counts.length!==3||
     !person.counts.every((v,i)=>Number.isSafeInteger(v)&&n[i]>=0&&n[i]<=v)||n.reduce((a,b)=>a+b,0)!==person.aboardPax)return null;
  return kind==='reboard'?person.counts.map((v,i)=>v-n[i]):n;
}
function queueExit(target,counts){
  if(state.snapshot?.portSkipped)throw Error('Scalo saltato. Seleziona un altro porto.');
  if(target.kind==='reboard'&&state.snapshot?.departureCancelled)throw Error(labels.CORSA_ANNULLATA);
  if(state.readonly||!state.token||!sameGate(target)||!offline.ready)throw Error('Postazione di imbarco non disponibile.');
  const person=exitPassenger(target.code);
  if(!person||person.physicalRevision!==target.physicalRevision)throw Error('Presenza aggiornata. Seleziona di nuovo il biglietto.');
  if(ticketHasUnsettledMovement(person.id))throw Error('Il biglietto ha un movimento da sincronizzare o verificare.');
  const kind=target.kind==='reboard'?'reboard':'exit';
  const max=availableMovementCounts(person,kind);
  if(!max||!Array.isArray(counts)||counts.length!==3||
     !counts.every((n,i)=>Number.isSafeInteger(n)&&n>=0&&n<=max[i]))throw Error('Controlla le quantità per categoria.');
  const qty=counts.reduce((sum,n)=>sum+n,0);
  if(qty<1)throw Error('Seleziona almeno una persona.');
  const event={id:crypto.randomUUID(),kind,...context(),code:person.id,physicalRevision:person.physicalRevision,
    qty,exitCounts:counts.slice(),at:Date.now(),operator:state.operator,phase:'pending'};
  storeEvent(event);queueStatus();renderStats();
  return event;
}
