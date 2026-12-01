const palette=['#497665','#a16b43','#526f9e','#8b608c','#9c655d','#73813e','#477e85','#7f6c47'];

export function applySpeakerToDelta(delta,speakerId,DeltaCtor){
 if(!speakerId||!delta?.ops?.length||!DeltaCtor)return delta;
 const next=new DeltaCtor();
 for(const op of delta.ops){
  if(typeof op.insert==='string'){
   const parts=op.insert.split(/(\n)/);
   for(const part of parts){
    if(!part)continue;
    if(part==='\n'){
     const attrs={...(op.attributes||{})};
     delete attrs.speaker;
     next.insert('\n',Object.keys(attrs).length?attrs:undefined);
    }else{
     next.insert(part,{...(op.attributes||{}),speaker:speakerId});
    }
   }
  }else{
   next.insert(op.insert,op.attributes);
  }
 }
 return next;
}

export function createPartsTyping(c){
 const {rt,$,icon,btn,esc,persist,syncCurrent,Delta,participantName,isPart,hasModal}=c;
 const active=()=>c.getEditor?.()||c.getState().speeches.find(s=>s.id===rt.speechId);
 const activeSpeaker=()=>{
  const s=active();
  return isPart(s)&&rt.activeSpeakerId&&s.participants.some(p=>p.id===rt.activeSpeakerId)?rt.activeSpeakerId:'';
 };
 const hasSpeakerInDelta=(delta,sid)=>{
  if(!sid||!delta?.ops)return false;
  for(const op of delta.ops)if(typeof op.insert==='string'&&op.attributes?.speaker===sid)return true;
  return false;
 };
 let attachedQ=null,composing=false,pendingRanges=[],inHistoryReplay=0,suppressAuto=0;

 function reset(){
  rt.activeSpeakerId='';
  pendingRanges=[];
  composing=false;
 }
 function withSuppressed(fn){
  suppressAuto++;
  try{return fn();}finally{suppressAuto--;}
 }
 function selection(){
  const q=rt.q,r=rt.selection||{index:0,length:0},len=Math.max(0,(q?.getLength()||1)-1);
  return {index:Math.min(len,Math.max(0,r.index)),length:Math.max(0,Math.min(r.length,len-r.index))};
 }
 function collectUntaggedRanges(delta,sid){
  const ranges=[];let pos=0;
  for(const op of delta.ops||[]){
   if(typeof op.retain==='number'){pos+=op.retain;continue;}
   if(typeof op.delete==='number')continue;
   if(typeof op.insert==='string'){
    if(op.attributes?.speaker!==sid){
     const regex=/[^\n]+/g;let m;
     while((m=regex.exec(op.insert)))ranges.push({index:pos+m.index,length:m[0].length});
    }
    pos+=op.insert.length;
   }else{pos+=1;}
  }
  return ranges;
 }
 function applyRanges(q,ranges,sid){
  if(!q||!Delta||!ranges.length||!sid)return false;
  const len=Math.max(0,(q.getLength()||1)-1),merged=[];
  for(const item of [...ranges].sort((a,b)=>a.index-b.index)){
   const start=Math.max(0,Math.min(len,item.index)),end=Math.max(start,Math.min(len,item.index+item.length));
   if(end<=start)continue;
   if(merged.length&&start<=merged.at(-1).end)merged.at(-1).end=Math.max(merged.at(-1).end,end);
   else merged.push({start,end});
  }
  if(!merged.length)return false;
  const patch=new Delta();let cursor=0;
  for(const item of merged){
   if(item.start>cursor)patch.retain(item.start-cursor);
   patch.retain(item.end-item.start,{speaker:sid});
   cursor=item.end;
  }
  if(!patch.ops.length)return false;
  suppressAuto++;
  try{q.updateContents(patch,'silent');}finally{suppressAuto--;}
  q.format('speaker',sid,'silent');
  return true;
 }
 function flushPendingRanges(q){
  if(composing||!pendingRanges.length||rt.q!==q)return;
  const sid=activeSpeaker(),queued=pendingRanges.splice(0);
  if(!sid)return;
  if(applyRanges(q,queued,sid)){
   syncCurrent?.();
   renderPartsBar();
   persist?.();
  }
 }
 function syncCursor(){
  const sid=activeSpeaker(),q=rt.q;
  if(q&&sid&&!composing)q.format('speaker',sid,'silent');
 }
 function attachEditor(q){
  if(!q||attachedQ===q)return;
  attachedQ=q;
  reset();
  if(Delta&&q.clipboard?.convert){
   const origConvert=q.clipboard.convert.bind(q.clipboard);
   q.clipboard.convert=(input,formats)=>{
    const converted=origConvert(input,formats);
    const sid=activeSpeaker();
    return sid?applySpeakerToDelta(converted,sid,Delta):converted;
   };
  }
  if(q.history){
   for(const method of ['undo','redo']){
    if(typeof q.history[method]!=='function')continue;
    const orig=q.history[method].bind(q.history);
    q.history[method]=(...args)=>{inHistoryReplay++;try{return orig(...args);}finally{inHistoryReplay--;}};
   }
  }
  q.root?.addEventListener('compositionstart',()=>{composing=true;});
  q.root?.addEventListener('compositionend',()=>{composing=false;queueMicrotask(()=>flushPendingRanges(q));});
  q.on('text-change',(delta,oldDelta,source)=>{
   if(source!=='user'||inHistoryReplay>0||suppressAuto>0||hasModal?.())return;
   const sid=activeSpeaker();
   if(!sid)return;
   const untagged=collectUntaggedRanges(delta,sid);
   const sawNewline=(delta.ops||[]).some(op=>typeof op.insert==='string'&&op.insert.includes('\n'));
   if(untagged.length){
    if(composing)pendingRanges.push(...untagged);
    else applyRanges(q,untagged,sid);
   }
   if(sawNewline&&!composing)q.format('speaker',sid,'silent');
   if(untagged.length||hasSpeakerInDelta(delta,sid))globalThis.SePrepareMetrics?.used('demonstracao','atribuir_falas');
  });
  q.on('editor-change',(name,range)=>{
   if(name==='selection-change'&&range&&range.length===0){
    const sid=activeSpeaker();
    if(sid&&!composing)q.format('speaker',sid,'silent');
   }
  });
 }
 function tagPasteDelta(delta){
  const sid=activeSpeaker();
  return sid?applySpeakerToDelta(delta,sid,Delta):delta;
 }
 // Intentional iOS policy: do NOT render any floating selection toolbar beside Copy/Paste on iPhone/iPad.
 function renderPartsBar(){
  const s=active(),bar=$('#partAssignments');
  if(!isPart(s)||!bar||!rt.q)return true;
  if(rt.activeSpeakerId&&!s.participants.some(p=>p.id===rt.activeSpeakerId))rt.activeSpeakerId='';
  bar.dataset.action='add-participant';
  const r=selection(),roles=new Set(rt.q.getContents(r.index,r.length||1).ops.filter(o=>typeof o.insert==='string'&&o.insert.trim()).map(o=>o.attributes?.speaker||''));
  const role=roles.size===1?[...roles][0]:'',typingId=!r.length?activeSpeaker():'',typingIndex=typingId?s.participants.findIndex(p=>p.id===typingId):-1;
  const cursorSpeaker=!r.length?(rt.q.getFormat(r.index,0).speaker||role||''):'';
  const canClear=r.length>0||Boolean(typingId)||Boolean(cursorSpeaker);
  const label=r.length?(role?SPLocale.t('Trecho de ')+participantName(s,role):roles.size>1?SPLocale.t('Trechos com identificações diferentes'):SPLocale.tr`${r.length} caracteres selecionados`):typingId?SPLocale.t('Digitando como: ')+participantName(s,typingId):s.participants.length?SPLocale.t('Selecione um trecho ou toque no participante'):SPLocale.t('Selecione um trecho e indique quem fala');
  const labelClass=typingIndex>=0?'is-typing-speaker':'',labelStyle=typingIndex>=0?`--speaker-accent:${palette[typingIndex%palette.length]}`:'';
  const manageBtn=SPLocale.h`<button type="button" class="btn small link manage-participants-btn" data-action="manage-participants" aria-label="${esc(SPLocale.t('Adicionar ou gerenciar participantes'))}"><span class="participants-add-icon" aria-hidden="true">${icon('Plus')}${icon('Users')}</span><span>${esc(SPLocale.t('Participantes'))}</span></button>`;
  bar.innerHTML=SPLocale.h`<div class="assignment-heading"><span id="speakerSelectionLabel" role="status" class="${labelClass}" style="${labelStyle}" title="${esc(SPLocale.t('Toque para adicionar participante'))}">${esc(label)}</span>${manageBtn}</div><div class="speaker-chips">${s.participants.map((p,i)=>{const isSel=r.length&&roles.size===1&&role===p.id,isTyping=!r.length&&typingId===p.id;const chipLabel=r.length?SPLocale.t('Identificar seleção como fala de ')+p.name:(isTyping?SPLocale.t('Parar de digitar como ')+p.name:SPLocale.t('Digitar como ')+p.name);return SPLocale.h`<button type="button" class="speaker-chip ${isSel||isTyping?'active':''}${isTyping?' is-typing':''}" data-action="assign-speaker" data-id="${esc(p.id)}" style="--speaker-accent:${palette[i%palette.length]}" aria-pressed="${isTyping?'true':'false'}" aria-label="${esc(chipLabel)}"><span class="speaker-color"></span>${esc(p.name)}${p.id===s.myParticipantId?SPLocale.html('<small>você</small>'):''}</button>`;}).join('')}${s.participants.length?SPLocale.h`<button type="button" class="speaker-chip clear-speaker${canClear?'':' is-disabled'}" data-action="clear-speaker" aria-disabled="${canClear?'false':'true'}">Sem participante</button>`:btn('add-participant',SPLocale.t('Adicionar participante'),'Plus','small secondary')}</div>`;
  let style=$('#partSpeakerStyles');if(!style){style=document.createElement('style');style.id='partSpeakerStyles';document.head.append(style);}
  const css=s.participants.map((p,i)=>`.part-editor .ql-editor [data-speaker="${CSS.escape(p.id)}"]{--speaker-accent:${palette[i%palette.length]};--speaker-tint:${palette[i%palette.length]}18}`).join('\n');if(style.textContent!==css)style.textContent=css;
  for(const el of rt.q.root.querySelectorAll('[data-speaker]')){const title=participantName(s,el.dataset.speaker)+(s.myParticipantId===el.dataset.speaker?SPLocale.t(' · Sua fala'):'');if(el.title!==title)el.title=title;}
  return true;
 }
 function toggleActiveSpeaker(id,refreshFn){
  const s=active(),q=rt.q;
  if(!q||!isPart(s))return;
  const r=selection();
  if(!id){
   const roleAtCursor=q.getFormat(r.index,0).speaker||'';
   if(!rt.activeSpeakerId&&!roleAtCursor)return;
   rt.activeSpeakerId='';
   if(!q.hasFocus())q.setSelection(r.index,0,'silent');
   q.format('speaker',false,'silent');
   refreshFn?refreshFn():renderPartsBar();
   return;
  }
  if(!s.participants.some(p=>p.id===id))return;
  const next=rt.activeSpeakerId===id?'':id;
  rt.activeSpeakerId=next;
  if(!q.hasFocus())q.setSelection(r.index,0,'silent');
  q.format('speaker',next||false,'silent');
  refreshFn?refreshFn():renderPartsBar();
 }
 function onClearSelection(){rt.activeSpeakerId='';}
 function onParticipantRemoved(id){if(rt.activeSpeakerId===id)rt.activeSpeakerId='';}

 return {attachEditor,renderPartsBar,toggleActiveSpeaker,tagPasteDelta,syncCursor,onClearSelection,onParticipantRemoved,reset,withSuppressed};
}
