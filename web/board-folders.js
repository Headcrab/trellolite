// Personal presentation only. No access-group, board-order or project mutation.
const boardFolders = (() => {
  const button = document.getElementById('btnBoardFolders');
  const container = document.getElementById('boards');
  const hint = document.getElementById('folderHelp');
  const key = () => 'tl.boardFolders.view.' + state.user.id;
  const label = (key, args) => t('folders.' + key, args);
  let user, enabled = false, pending = false, mapping = Object.create(null), drag;
  // Only view preferences live in this browser, scoped to the signed-in account.
  let collapsed = new Set(), order = [], hintDismissed = false, looseTitle = '';
  function savePrefs(){
    try {localStorage.setItem(key()+'.prefs', JSON.stringify({collapsed:[...collapsed],order,hintDismissed,looseTitle}));}catch{}
  }
  function readPrefs(){
    let prefs;
    try {prefs = JSON.parse(localStorage.getItem(key()+'.prefs'));}catch{}
    const strings = value => Array.isArray(value) ? value.filter(v=>typeof v==='string') : [];
    collapsed = new Set(strings(prefs?.collapsed));
    order = [...new Set(strings(prefs?.order))];
    hintDismissed = prefs?.hintDismissed===true;
    looseTitle = typeof prefs?.looseTitle==='string' ? prefs.looseTitle : '';
  }
  document.getElementById('dismissFolderHelp').onclick=()=>{
    hintDismissed=true; savePrefs(); hint.hidden=true; button.focus();
  };
  function visible() { return enabled; }
  function finish(){
    if(!drag) return;
    const {row, handle, pointer, target} = drag;
    drag = null;
    row.classList.remove('folder-dragging');
    target?.classList.remove('folder-target','folder-before','folder-after');
    if(handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }
  const error = err => popupUI.error(t('app.errors.cant_save',{msg:err.message}));
  const names = () => [...new Set(Object.values(mapping))].sort((a,b)=>a.localeCompare(b));
  function prunePrefs(){
    const current=new Set(Object.values(mapping));
    order=order.filter(n=>!n || current.has(n));
    collapsed=new Set([...collapsed].filter(n=>!n || current.has(n)));
    savePrefs();
  }
  async function load(){
    const data = await fetchJSON('/api/me/board-folders');
    if(!data || Array.isArray(data) || typeof data !== 'object') throw new Error(label('unavailable'));
    mapping = data; prunePrefs();
  }
  async function toggle(on){
    if(pending || !state.user) return;
    pending = button.disabled = true;
    try {
      if(on) await load();
      enabled = on;
      try{ localStorage.setItem(key(), String(on)); }catch{}
      renderBoardsList();
    }catch(err){ error(err); }
    finally{pending = button.disabled = false;}
  }
  button.addEventListener('click',()=>toggle(!enabled));
  function init(){
    if(!state.user || user===state.user.id) return;
    user=state.user.id; mapping=Object.create(null); enabled=false;
    readPrefs();
    try { if(localStorage.getItem(key())==='true') toggle(true); }catch{}
  }
  const displayName=name=>name || looseTitle || label('loose');
  function validateName(name){
    if(!name || Array.from(name).length>80 || /[\x00-\x1f\x7f]/.test(name)) throw new Error(label('invalid'));
    return name;
  }
  async function newName(current=''){
    const value=await inputDialog({title:label(current?'rename':'new'),label:label('name'),value:current});
    if(value===undefined) return;
    return validateName(value.trim());
  }
  async function assign(source, target, picker=false){
    if(pending || !enabled) return;
    pending = button.disabled = true;
    try{
      let name; const ids=[source];
      if(picker){
        const existing=names();
        const choice=await selectDialog({title:label('move'),label:label('destination'),options:[
          {value:'new',label:label('new')}, ...existing.map((name,i)=>({value:i,label:name})),{value:'out',label:displayName('')}]});
        if(choice===undefined)return;
        name=choice==='new'?await newName():choice==='out'?'':existing[Number(choice)];
      }else if(target?.classList.contains('folder-heading')){
        name=target.dataset.folder;
      }else if(target?.matches('.board-item')){
        const dest=Number(target.dataset.id);
        if(!dest || dest===source) return;
        if(mapping[dest]) name=mapping[dest];
        else {name=await newName(); ids.push(dest);}
      }
      if(name===undefined || (ids.length===1 && (mapping[source]||'')===name))return;
      await fetchJSON('/api/me/board-folders',{method:'POST',body:{board_ids:ids,name}});
      for(const id of ids){ if(name) mapping[id]=name; else delete mapping[id]; }
      prunePrefs();
      renderBoardsList();
      const row=container.querySelector('[data-id="'+source+'"]');
      (row?.hidden ? heading(name)?.querySelector('.folder-toggle') : row?.querySelector('.folder-handle'))?.focus({preventScroll:true});
    }catch(err){error(err);}
    finally{pending=button.disabled=false;}
  }
  function reorderRow(row,target,after){
    try{
      storeBoardMove(+row.dataset.id,+target.dataset.id,after);renderBoardsList();
      container.querySelector('[data-id="'+row.dataset.id+'"] .t')?.focus({preventScroll:true});
    }catch(err){error(err);}
  }
  function orderedNames(){
    const remaining=new Set([...names(),'']), result=[];
    for(const name of order){if(remaining.delete(name)) result.push(name);}
    return result.concat([...remaining]);
  }
  const headings=()=>[...container.querySelectorAll('.folder-heading')];
  const heading=name=>headings().find(el=>el.dataset.folder===name);
  async function renameFolder(from,name){
    if(pending)return;
    validateName(name);
    if(names().includes(name) || (from && name===displayName('')))throw new Error(label('duplicate'));
    // The empty bucket is not a folder in the database. Its caption is a view
    // preference only: unassigned boards remain unassigned, including future ones.
    if(from===''){
      looseTitle=name===label('loose')?'':name;
      savePrefs(); renderBoardsList();
      heading('')?.querySelector('.folder-toggle')?.focus({preventScroll:true});return;
    }
    pending=button.disabled=true;
    try{
      // Rename the complete personal folder atomically, not just filtered rows.
      await fetchJSON('/api/me/board-folders',{method:'PATCH',body:{from,name}});
      for(const id of Object.keys(mapping)){if(mapping[id]===from)mapping[id]=name;}
      if(collapsed.delete(from))collapsed.add(name);
      order=order.map(n=>n===from?name:n);
      savePrefs(); renderBoardsList();
      heading(name)?.querySelector('.folder-toggle')?.focus({preventScroll:true});
    }catch(err){
      if(err.message==='folder name already exists')err=new Error(label('duplicate'));
      else if(err.message==='folder not found')err=new Error(label('missing'));
      throw err;
    }finally{pending=button.disabled=false;}
  }
  function moveFolder(name,index){
    const list=orderedNames(), from=list.indexOf(name);
    if(from<0 || index<0 || index>=list.length || index===from)return;
    list.splice(from,1);list.splice(index,0,name);order=list;
    savePrefs(); renderBoardsList();
    heading(name)?.querySelector('.folder-toggle')?.focus({preventScroll:true});
  }
  async function pickPosition(name){
    if(pending)return;
    pending=button.disabled=true;
    try{
      const list=orderedNames(), index=list.indexOf(name);
      const options=[{value:0,label:label('first')},...list.filter(n=>n!==name).map((n,i)=>({value:i+1,label:label('after',{name:displayName(n)})}))];
      const choice=selectDialog({title:label('order'),label:label('position'),options});
      document.getElementById('selectControl').value=String(index);
      const value=await choice;
      if(value!==undefined)moveFolder(name,Number(value));
    }finally{pending=button.disabled=false;}
  }
  function groupHeader(name,rows){
    const head=document.createElement('li');head.className='folder-heading';head.dataset.folder=name;
    const toggle=document.createElement('button');toggle.type='button';toggle.className='folder-toggle';
    const title=document.createElement('span');title.textContent=displayName(name);
    toggle.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><use href="#i-chevr-right"/></svg>';
    toggle.append(title);head.append(toggle);
    function show(){
      const folded=collapsed.has(name);
      toggle.setAttribute('aria-expanded',String(!folded));
      for(const row of rows)row.hidden=folded;
    }
    function fold(){
      if(collapsed.has(name))collapsed.delete(name);else collapsed.add(name);
      savePrefs();show();
    }
    show();
    const edit=()=>{if(!pending)editTitle(toggle,label('rename'),displayName(name),value=>renameFolder(name,value));};
    // Chromium may omit the compatibility click on the first touch after a
    // drop. Use the completed tap itself, not a synthetic click, on touch.
    let lastTouchUp=-Infinity;
    toggle.addEventListener('pointerup',e=>{
      if(e.pointerType!=='touch' || !e.isPrimary || drag?.pointer!==e.pointerId ||
         drag.active || !toggle.contains(document.elementFromPoint(e.clientX,e.clientY)))return;
      lastTouchUp=e.timeStamp;
      if(lastTap?.node===toggle && e.timeStamp-lastTap.time<420){cancelActivation();edit();}
      else{
        lastTap={node:toggle,time:e.timeStamp};
        pendingBoardClick=setTimeout(()=>{if(toggle.isConnected)fold();},425);
      }
    });
    bindActivation(toggle,edit,fold,e=>!e.detail || (e.pointerType!=='touch' &&
      !e.sourceCapabilities?.firesTouchEvents && (e.type!=='dblclick' || e.timeStamp-lastTouchUp>100)));
    toggle.setAttribute('aria-keyshortcuts','F2 Alt+ArrowUp Alt+ArrowDown');
    toggle.title=label('headingHelp');
    head.oncontextmenu=e=>{
      // A touch double-tap can dispatch contextmenu to the newly inserted
      // editor. Do not let the document's generic board menu steal its focus.
      e.stopPropagation();
      if(e.target.closest('input')){
        if(e.timeStamp-lastTouchUp<300)e.preventDefault();
        return;
      }
      e.preventDefault();
      if(!drag?.active){finish();cancelActivation();pickPosition(name);}
    };
    toggle.onkeydown=e=>{
      if(e.key==='F2'){e.preventDefault();edit();}
      if(!pending && e.altKey && ['ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault();moveFolder(name,orderedNames().indexOf(name)+(e.key==='ArrowUp'?-1:1));
      }
    };
    return head;
  }
  function draw(){
    finish(); init();
    button.setAttribute('aria-pressed',String(enabled));
    container.classList.toggle('folder-view',enabled);
    hint.hidden=!enabled || hintDismissed;
    if(!enabled)return;
    const groups=new Map();
    for(const row of [...container.children]){
      const name=mapping[row.dataset.id]||'';
      if(!groups.has(name)) groups.set(name,[]);
      groups.get(name).push(row);
      const handle=document.createElement('button');
      handle.className='btn icon folder-handle';handle.type='button';
      handle.title=label('handle',{board:row.querySelector('.t').textContent});
      handle.setAttribute('aria-label',handle.title);
      handle.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7V5h6l2 2h10v12H3z"/><path d="M7 13h9m-3-3 3 3-3 3"/></svg>';
      row.append(handle);
      handle.onclick=()=>assign(Number(row.dataset.id),null,true);
      const title=row.querySelector('.t');
      title.setAttribute('aria-keyshortcuts',((title.getAttribute('aria-keyshortcuts')||'')+' Alt+ArrowUp Alt+ArrowDown').trim());
      title.addEventListener('keydown',e=>{
        if(!e.altKey || !['ArrowUp','ArrowDown'].includes(e.key) || e.isComposing)return;
        e.preventDefault();if(e.repeat || pending)return;
        const down=e.key==='ArrowDown',neighbor=down?row.nextElementSibling:row.previousElementSibling;
        if(!neighbor?.matches('.board-item'))return;
        reorderRow(row,neighbor,down);
      });
    }
    // Always retain a destination for removing the last board from a folder.
    if(!groups.has('')) groups.set('',[]);
    for(const name of orderedNames().filter(n=>groups.has(n))){
      const rows=groups.get(name);
      container.append(groupHeader(name,rows),...rows);
    }
  }
  // A folder heading reorders folders only; a board handle assigns boards only.
  function dropTarget(x,y){
    const el=document.elementFromPoint(x,y)?.closest('#boards .board-item,#boards .folder-heading');
    if(drag.folder===undefined || !el)return el;
    return el.classList.contains('folder-heading')?el:heading(mapping[el.dataset.id]||'');
  }
  // Row edges reorder loose boards; dropping in the center still creates a
  // folder. In a named folder another member is always a reorder target.
  function relativeDrop(target,y){
    if(!target?.matches('.board-item') || drag.folder!==undefined || drag.handle.matches('.folder-handle'))return null;
    const from=mapping[drag.row.dataset.id]||'', to=mapping[target.dataset.id]||'';
    if(from!==to)return null;
    const r=target.getBoundingClientRect(), fraction=(y-r.top)/r.height;
    if(!to && fraction>.30 && fraction<.70)return null;
    if(Math.abs(fraction-.5)<.08)return !!(drag.row.compareDocumentPosition(target)&Node.DOCUMENT_POSITION_FOLLOWING);
    return fraction>.5;
  }
  container.addEventListener('pointerdown',e=>{
    if(!enabled || pending || !e.isPrimary || e.button!==0 || e.target.closest('input'))return;
    const row=e.target.closest('.board-item,.folder-heading');if(!row)return;
    const handle=e.target.closest('.folder-handle,.folder-toggle,.board-item .ico,.board-item .t') || row;
    if(row.matches('.folder-heading') && !handle.matches('.folder-toggle'))return;
    drag={row,handle,folder:row.dataset.folder,pointer:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now()};
  });
  function directTouch(){
    const pane=document.getElementById('boardNav');
    return drag && (drag.active || !drag.handle.matches('.board-item .t,.board-item') ||
      pane.scrollHeight<=pane.clientHeight || performance.now()-drag.at>=210);
  }
  container.addEventListener('touchmove',e=>{if(directTouch()&&e.cancelable)e.preventDefault();},{passive:false});
  container.addEventListener('pointermove',e=>{
    if(!drag || drag.pointer!==e.pointerId)return;
    if(!drag.active){
      if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<8)return;
      if(e.pointerType==='touch'&&!directTouch())return finish();
      drag.active=true;blockDragClick();
      drag.handle.setPointerCapture(e.pointerId);drag.row.classList.add('folder-dragging');
    }
    const nav=document.getElementById('boardNav'),rect=nav.getBoundingClientRect();
    if(e.clientX>=rect.left && e.clientX<=rect.right){
      if(e.clientY<rect.top+36)nav.scrollTop-=15;
      else if(e.clientY>rect.bottom-36)nav.scrollTop+=15;
    }
    const target=dropTarget(e.clientX,e.clientY);
    drag.target?.classList.remove('folder-target','folder-before','folder-after');
    drag.target=target!==drag.row ? target:null;
    if(drag.target){
      const relative=relativeDrop(drag.target,e.clientY), visible=headings();
      drag.target.classList.add(drag.folder!==undefined ? (visible.indexOf(drag.target)>visible.indexOf(drag.row)?'folder-after':'folder-before') : relative===null?'folder-target':relative?'folder-after':'folder-before');
    }
  });
  document.addEventListener('pointerup',e=>{
    if(!drag || drag.pointer!==e.pointerId)return;
    const {row,folder,active}=drag;
    const target=dropTarget(e.clientX,e.clientY);
    const relative=relativeDrop(target,e.clientY);
    finish();if(!active || !target || target===row)return;
    if(folder!==undefined){
      const list=orderedNames();
      moveFolder(folder,list.indexOf(target.dataset.folder));
    }else if(relative!==null){
      reorderRow(row,target,relative);
    }else assign(Number(row.dataset.id),target);
  });
  container.addEventListener('pointercancel',finish);
  container.addEventListener('lostpointercapture',e=>{if(e.target===drag?.handle)finish();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')finish();});
  window.addEventListener('blur',finish);
  return {draw,visible};
})();
