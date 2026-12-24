(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tr = (key,args) => t('smart.'+key,args);
  const base = '/api/me/smart-folders';
  const state = {folders:[],presets:[],options:{boards:[],lists:[],users:[],agents:[]},selected:null,preview:null,editing:false,editID:null,request:0,configRequest:0,loading:false,offset:0,limit:50,visibleLimit:50,timer:null,saving:false,formRequest:0,cardsAbort:null,configAbort:null};
  const defaults = {board_ids:[],list_ids:[],user_ids:[],agent_ids:[],assignee:'any',status:'any',due:'any',completion:'any',color:'',text:'',min_days:0,sort:'due'};
  const checked = id => Array.from($(id).querySelectorAll('input:checked'), x=>Number(x.value));
  const chosen = () => state.selected && (state.selected.kind==='preset'?state.presets:state.folders).find(x=>String(x.id)===String(state.selected.id));
  const selectedName = () => state.selected?.kind==='preset'?tr('preset_'+state.selected.id):chosen()?.name||tr('custom');
  const filters = () => ({...defaults,...(state.preview||chosen()?.filters||{})});
  const make = (tag,text,cls) => {const x=document.createElement(tag);if(text!=null)x.textContent=text;if(cls)x.className=cls;return x};
  const validColor = c => /^#[0-9a-f]{6}$/i.test(c||'');
  const signature = f => JSON.stringify(f);

  async function api(path='',opt={}){
    const r=await fetch(base+path,{...opt,cache:'no-store',credentials:'same-origin',headers:{...(opt.body?{'Content-Type':'application/json'}:{})}});
    if(r.status===401){location.href='/web/login.html';throw Error('auth')}
    if(!r.ok)throw Error(String(r.status));
    return r.status===204?null:r.json();
  }
  function clearCards(){
    $('smartCards').replaceChildren();
    $('smartSummary').textContent='';
    $('smartUnknown').hidden=true;
    $('smartMore').hidden=true;
  }
  function status(key,args,error=false){$('smartStatus').textContent=key?tr(key,args):'';$('smartStatus').classList.toggle('error',error)}
  function showOptions(id,values,prefix=''){
    const select=$(id);
    select.replaceChildren(...values.map(([v,label])=>{const op=make('option',tr(prefix+label));op.value=v;return op}));
  }
  function choices(container,items,ids,label){
    const set=new Set(ids||[]), elems=[];
    for(const item of items){const l=make('label'),box=make('input');box.type='checkbox';box.value=item.id;box.checked=set.delete(item.id);l.append(box,make('span',label(item)));elems.push(l)}
    for(const id of set){const l=make('label'),box=make('input');box.type='checkbox';box.value=id;box.checked=true;l.append(box,make('span',tr('unknownChoice',{id})));elems.push(l)}
    if(!elems.length)elems.push(make('span',tr('noChoices'),'muted'));
    $(container).replaceChildren(...elems);
  }
  function renderNav(){
    for(const [el,arr,kind] of [['smartPresets',state.presets,'preset'],['smartSaved',state.folders,'folder']]){
      const sig=JSON.stringify(arr.map(item=>[item.id,item.name,state.selected?.kind===kind&&String(state.selected.id)===String(item.id)]));
      if($(el).dataset.sig===sig)continue;
      const focus=document.activeElement?.dataset?.folder;
      $(el).dataset.sig=sig;
      $(el).replaceChildren(...arr.map(item=>{
        const li=make('li'),b=make('button',kind==='preset'?tr('preset_'+item.id):item.name);
        b.type='button';b.dataset.folder=String(item.id);b.dataset.kind=kind;
        if(state.selected?.kind===kind&&String(state.selected.id)===String(item.id))b.setAttribute('aria-current','true');
        b.addEventListener('click',()=>{closeForm();select(kind,item.id)});
        li.append(b);return li;
      }));
      if(focus)Array.from($(el).querySelectorAll('button')).find(b=>b.dataset.folder===focus)?.focus();
    }
    $('smartNoSaved').hidden=state.folders.length>0;
  }
  function heading(){
    $('smartViewTitle').textContent=state.preview?tr('preview'):selectedName();
    $('smartDelete').hidden=state.selected?.kind!=='folder';
    $('smartSaveAs').hidden=!state.selected;
  }
  function select(kind,id){
    state.selected={kind,id};state.preview=null;state.visibleLimit=50;
    renderNav();heading();loadCards(true);
  }
  function updateLists(ids){
    const boardIDs=checked('smartBoards'),boards=new Map(state.options.boards.map(b=>[b.id,b.title]));
    choices('smartLists',state.options.lists.filter(l=>!boardIDs.length||boardIDs.includes(l.board_id)),ids,l=>(boards.get(l.board_id)||'')+' / '+l.title);
  }
  function updateVisibility(){
    const show=$('smartAssignee').value==='selected';
    $('smartPeopleField').hidden=!show;$('smartAgentsField').hidden=!show;
    $('smartCustomColor').hidden=$('smartColor').value!=='custom';
  }
  function setForm(name,f){
    f={...defaults,...f};
    $('smartName').value=name;
    $('smartText').value=f.text;
    choices('smartBoards',state.options.boards,f.board_ids,b=>b.title);
    updateLists(f.list_ids);
    choices('smartPeople',state.options.users,f.user_ids,u=>u.name);
    choices('smartAgents',state.options.agents,f.agent_ids,a=>a.name);
    $('smartAssignee').value=f.assignee;
    $('smartWorkflow').value=f.status;
    $('smartDeadline').value=f.due;
    $('smartCompletion').value=f.completion;
    $('smartColor').value=validColor(f.color)?'custom':f.color;
    $('smartCustomColor').value=validColor(f.color)?f.color:'#2563eb';
    $('smartDays').value=f.min_days||'';
    $('smartSort').value=f.sort;
    updateVisibility();
  }
  function getForm(){
    const assignee=$('smartAssignee').value;
    return {board_ids:checked('smartBoards'),list_ids:checked('smartLists'),user_ids:assignee==='selected'?checked('smartPeople'):[],agent_ids:assignee==='selected'?checked('smartAgents'):[],assignee,status:$('smartWorkflow').value,due:$('smartDeadline').value,completion:$('smartCompletion').value,color:$('smartColor').value==='custom'?$('smartCustomColor').value:$('smartColor').value,text:$('smartText').value.trim(),min_days:Number($('smartDays').value)||0,sort:$('smartSort').value};
  }
  async function openForm(kind){
    const request=++state.formRequest;
    state.editing=true;
    state.editID=kind==='edit'&&state.selected?.kind==='folder'?state.selected.id:null;
    const f=kind==='new'?defaults:filters();
    const name=kind==='new'?'':selectedName();
    try{state.options=await api('/options')}catch{popupUI.error(tr('failed'))}
    if(!state.editing||request!==state.formRequest)return;
    setForm(name,f);$('smartForm').hidden=false;$('smartName').focus();
  }
  function closeForm(){
    ++state.formRequest;state.editing=false;state.editID=null;state.preview=null;$('smartForm').hidden=true;
  }
  async function saveFolder(e){
    e.preventDefault();
    if(state.saving)return;
    const name=$('smartName').value.trim();
    const f=getForm();
    if(!name){$('smartName').focus();return}
    if(f.assignee==='selected'&&!f.user_ids.length&&!f.agent_ids.length){popupUI.error(tr('chooseAssignee'));return}
    state.saving=true;$('smartSave').disabled=true;
    try{
      const folder=await api(state.editID?'/'+state.editID:'',{method:state.editID?'PUT':'POST',body:JSON.stringify({name,filters:f})});
      closeForm();
      const i=state.folders.findIndex(x=>x.id===folder.id);
      if(i<0)state.folders.push(folder);else state.folders[i]=folder;
      ++state.configRequest;select('folder',folder.id);
      refreshConfig();
    }catch{popupUI.error(tr('saveFailed'))}finally{state.saving=false;$('smartSave').disabled=false}
  }
  async function deleteFolder(){
    if(state.selected?.kind!=='folder'||state.saving)return;
    const id=state.selected.id,dlg=$('smartConfirm');
    dlg.returnValue='cancel';dlg.showModal();
    dlg.addEventListener('close',async()=>{
      if(dlg.returnValue!=='delete')return;
      try{
        await api('/'+id,{method:'DELETE'});
        ++state.configRequest;state.folders=state.folders.filter(x=>x.id!==id);
        closeForm();if(state.presets.length)select('preset',state.presets[0].id);else{state.selected=null;renderNav();heading();loadCards(true)}
        refreshConfig();
      }catch{popupUI.error(tr('saveFailed'))}
    },{once:true});
  }
  const fmt=v=>v?new Date(v).toLocaleString(i18n.lang,{dateStyle:'medium',timeStyle:'short'}):tr('noValue');
  function cardNode(c){
    const a=make('a',null,'smart-card');a.href=cardRefs.path(c.code);a.dataset.code=c.code;
    if(validColor(c.color))a.style.borderLeftColor=c.color;
    const title=make('span',c.title,'smart-card-title');objectIcons.decorate(title,c);
    a.append(make('span',c.code,'smart-code'),title,make('span',c.board+' / '+c.list,'smart-meta'));
    a.append(make('span',tr('assigneeLabel',{name:c.assignee||tr('noValue')}),'smart-meta'));
    if(c.reviewer)a.append(make('span',tr('reviewerLabel',{name:c.reviewer}),'smart-meta'));
    a.append(make('span',tr('dueLabel',{date:fmt(c.due_at)}),'smart-meta'));
    a.append(make('span',c.days_in_list==null?tr('ageUnknown'):tr('age',{days:c.days_in_list}),'smart-tag'));
    return a;
  }
  async function loadCards(reset=false){
    if(reset)state.visibleLimit=50;
    const req=++state.request, f=filters(), sig=signature(f);
    state.cardsAbort?.abort();const controller=new AbortController();state.cardsAbort=controller;
    const oldFocus=document.activeElement?.dataset?.code;
    if(reset)status('loading');
    try{
      // Retain the user's pagination depth on periodic refreshes. The server
      // enforces its own page size; deduplicate stable card IDs across pages.
      const all=new Map();let result,total=0,unknown=0;
      for(let offset=0;offset<state.visibleLimit;offset+=state.limit){
        result=await api('/cards?'+new URLSearchParams({filters:sig,offset:String(offset),limit:String(state.limit)}),{signal:controller.signal});
        if(req!==state.request)return;
        total=result.total;unknown=result.unknown_age||0;
        for(const c of result.cards||[])all.set(c.id,c);
        if(offset+state.limit>=total)break;
      }
      if(req!==state.request||signature(filters())!==sig)return;
      $('smartCards').replaceChildren(...Array.from(all.values(),cardNode));
      if(oldFocus)Array.from($('smartCards').children).find(x=>x.dataset.code===oldFocus)?.focus();
      $('smartSummary').textContent=tr('count',{count:total})+(f.min_days?' · '+tr('days')+' '+f.min_days:'');
      $('smartUnknown').hidden=!unknown;
      $('smartUnknown').textContent=unknown?tr('unknownExcluded',{count:unknown}):'';
      $('smartMore').hidden=all.size>=total||!total;
      status(all.size?'':'empty');
    }catch{if(req===state.request&&!controller.signal.aborted){clearCards();status('failed',undefined,true)}}
  }
  async function refreshConfig(){
    const req=++state.configRequest;
    state.configAbort?.abort();const controller=new AbortController();state.configAbort=controller;
    try{
      const data=await api('',{signal:controller.signal});
      if(req!==state.configRequest)return;
      const before=signature(chosen()?.filters);
      state.folders=data.folders||[];state.presets=data.presets||[];
      if(!chosen()&&!state.editing){const preset=state.presets[0];if(preset){state.selected={kind:'preset',id:preset.id};state.preview=null}}
      renderNav();
      if(!state.editing){heading();if(before!==signature(chosen()?.filters))state.visibleLimit=50;await loadCards()}
    }catch{if(req===state.configRequest&&!controller.signal.aborted){++state.request;state.cardsAbort?.abort();clearCards();status('failed',undefined,true)}}
  }
  async function init(){
    try{const me=await fetch('/api/auth/me',{cache:'no-store'});if(!me.ok){location.href='/web/login.html';return}
      const data=await me.json();if(data?.user?.lang)await i18n.setLang(data.user.lang);
    }catch{status('failed',undefined,true);return}
    showOptions('smartWorkflow',[['any','any'],['backlog','backlog'],['work','work'],['review','review'],['done','done']]);
    showOptions('smartAssignee',[['any','any'],['me','me'],['reviewer_me','reviewer_me'],['unassigned','unassigned'],['selected','selected']]);
    showOptions('smartDeadline',[['any','any'],['overdue','overdue'],['week','week'],['none','noDue']]);
    showOptions('smartCompletion',[['any','any'],['open','open'],['done','completed']]);
    showOptions('smartColor',[['','any'],['none','noColor'],['custom','specificColor']]);
    showOptions('smartSort',[['due','sortDue'],['oldest','sortOldest'],['newest','sortNewest'],['title','sortTitle'],['longest','sortLongest']]);
    $('smartNew').onclick=()=>openForm('new');$('smartEdit').onclick=()=>openForm('edit');$('smartSaveAs').onclick=()=>openForm('copy');$('smartDelete').onclick=deleteFolder;
    $('smartCancel').onclick=()=>{closeForm();heading();loadCards(true)};
    $('smartPreview').onclick=()=>{if(!$('smartForm').reportValidity())return;state.preview=getForm();heading();loadCards(true)};
    $('smartForm').onsubmit=saveFolder;
    $('smartAssignee').onchange=updateVisibility;$('smartColor').onchange=updateVisibility;
    $('smartBoards').onchange=()=>{const ids=checked('smartLists'),boardIDs=checked('smartBoards');updateLists(ids.filter(id=>!boardIDs.length||state.options.lists.some(l=>l.id===id&&boardIDs.includes(l.board_id))))};
    $('smartMore').onclick=()=>{state.visibleLimit+=state.limit;loadCards()};
    await refreshConfig();
    const refresh=()=>{if(document.visibilityState==='visible'){refreshConfig();if(state.editing)loadCards()}};
    state.timer=setInterval(refresh,15000);
    window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
  }
  document.addEventListener('DOMContentLoaded',init,{once:true});
})();
