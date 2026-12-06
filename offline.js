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
function sameGate(e){
  return e.date===state.trip?.date&&e.corsa===state.trip?.corsa&&e.port===state.port&&(e.round||1)===(state.round||1);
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
    row.append(el('span',dateLabel(e.date)+' · '+e.corsa+' · '+e.port+' · '+e.code+' · '+why+' '));
    if(state.operator===e.operator&&sameGate(e)){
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
    if(!sameGate(e))continue;
    if(e.phase==='ack'&&fresh){removeEvent(e);continue;}
    if(e.phase!=='review')paintPending(e,false);
  }
  queueStatus();
}
function acceptLocal(code,approval){
  if(!offline.ready)throw Error(offline.error||'Memoria locale non pronta.');
  if(manifest.context!==JSON.stringify(context())||!Array.isArray(state.snapshot?.lista))throw Error('Apri l’imbarco e scarica la lista.');
  const key=ticketCode(code);
  if(manifest.codes.has(key)&&!manifest.codes.get(key))throw Error('Codice ambiguo nella lista.');
  const r=manifest.codes.get(key);
  if(!r)throw Error('Assente dalla lista locale. Ripresentare dopo il prossimo aggiornamento.');
  if(manifest.codes.get(ticketCode(r.id))!==r||manifest.codes.get(ticketCode(r.qr))!==r)throw Error('Codice ambiguo nella lista.');
  if(r.state==='annullati')throw Error('Biglietto annullato.');
  for(const e of offline.events.values()){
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
    counts:r.counts.slice(),at:Date.now(),operator:state.operator,phase:'pending',force:!!r.alternate,origin:r.origin===true};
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
      const events=available.filter(e=>e.date===first.date&&e.corsa===first.corsa&&e.port===first.port&&(e.round||1)===(first.round||1)).slice(0,12);
      const res=await api('offlineBatch',{date:first.date,corsa:first.corsa,port:first.port,round:first.round||1,
        events:events.map(({id,code,qr,pax,counts,at,force})=>({id,code,qr,pax,counts,at,force}))},true);
      if(!Array.isArray(res.results)||res.results.length!==events.length)throw Error('Risposta incompleta.');
      offline.epoch++;
      for(const [i,e] of events.entries()){
        const reply=res.results[i];
        if(reply.id!==e.id||typeof reply.esito!=='string')throw Error('Ricevuta non valida.');
        const ok=reply.esito==='VALIDO';
        if(ok&&!sameGate(e))removeEvent(e);
        else storeEvent({...e,phase:ok?'ack':'review',reason:reply.esito});
      }
      offline.error='';manifest.version='';queueStatus();
      // The next full refresh replaces provisional counters and accepted receipts.
    }
  }catch(e){offline.error=e.message;queueStatus();}
  finally{offline.sending=false;}
}
function unsettledGate(){
  return [...offline.events.values()].some(e=>sameGate(e)&&e.phase!=='ack');
}
