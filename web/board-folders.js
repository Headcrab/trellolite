// Personal presentation only. No access-group, board-order or project mutation.
const boardFolders = (() => {
  const button = document.getElementById('btnBoardFolders');
  const container = document.getElementById('boards');
  const hint = document.getElementById('folderHelp');
  const key = () => 'tl.boardFolders.view.' + state.user.id;
  const label = (key, args) => t('folders.' + key, args);
  let user, enabled = false, pending = false, mapping = Object.create(null), drag;
  function visible() { return enabled; }
  function finish(){
    if(!drag) return;
    const {row, handle, pointer, target} = drag;
    drag = null;
    row.classList.remove('folder-dragging');
    target?.classList.remove('folder-target');
    if(handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }
  const error = err => popupUI.error(t('app.errors.cant_save',{msg:err.message}));
  const names = () => [...new Set(Object.values(mapping))].sort((a,b)=>a.localeCompare(b));
  async function load(){
    const data = await fetchJSON('/api/me/board-folders');
    if(!data || Array.isArray(data) || typeof data !== 'object') throw new Error(label('unavailable'));
    mapping = data;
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
    try { if(localStorage.getItem(key())==='true') toggle(true); }catch{}
  }
  async function newName(){
    const value=await inputDialog({title:label('new'),label:label('name')});
    if(value===undefined) return;
    const name=value.trim();
    if(!name || Array.from(name).length>80 || /[\x00-\x1f\x7f]/.test(name)) throw new Error(label('invalid'));
    return name;
  }
  async function assign(source, target, picker=false){
    if(pending || !enabled) return;
    pending = button.disabled = true;
    try{
      let name; const ids=[source];
      if(picker){
        const existing=names();
        const choice=await selectDialog({title:label('move'),label:label('destination'),options:[
          {value:'new',label:label('new')}, ...existing.map((name,i)=>({value:i,label:name})),{value:'out',label:label('loose')}]});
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
      renderBoardsList();
      container.querySelector('[data-id="'+source+'"] .folder-handle')?.focus({preventScroll:true});
    }catch(err){error(err);}
    finally{pending=button.disabled=false;}
  }
  function draw(){
    finish(); init();
    button.setAttribute('aria-pressed',String(enabled));
    container.classList.toggle('folder-view',enabled);
    hint.hidden=!enabled;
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
    }
    // Always retain a destination for removing the last board from a folder.
    if(!groups.has('')) groups.set('',[]);
    const order=[...groups.keys()].filter(Boolean).sort((a,b)=>a.localeCompare(b)).concat('');
    for(const name of order){
      const head=document.createElement('li');head.className='folder-heading';head.dataset.folder=name;
      head.textContent=name||label('loose');container.append(head,...groups.get(name));
    }
  }
  // Pointer capture on the handle leaves ordinary touch scrolling and
  // color/title activation untouched. Mouse users can drag the board title too.
  container.addEventListener('pointerdown',e=>{
    if(!enabled || pending || !e.isPrimary || e.button!==0) return;
    const handle=e.target.closest(e.pointerType==='mouse'?'.folder-handle,.board-item .t':'.folder-handle');
    const row=handle?.closest('.board-item');if(!row)return;
    drag={row,handle,pointer:e.pointerId,x:e.clientX,y:e.clientY};
  });
  container.addEventListener('pointermove',e=>{
    if(!drag || drag.pointer!==e.pointerId)return;
    if(!drag.active){
      if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<8)return;
      drag.active=true;blockDragClick();
      drag.handle.setPointerCapture(e.pointerId);drag.row.classList.add('folder-dragging');
    }
    const nav=document.getElementById('boardNav'),rect=nav.getBoundingClientRect();
    if(e.clientX>=rect.left && e.clientX<=rect.right){
      if(e.clientY<rect.top+36)nav.scrollTop-=15;
      else if(e.clientY>rect.bottom-36)nav.scrollTop+=15;
    }
    const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('#boards .board-item,#boards .folder-heading');
    drag.target?.classList.remove('folder-target');
    drag.target=target!==drag.row ? target:null;
    drag.target?.classList.add('folder-target');
  });
  document.addEventListener('pointerup',e=>{
    if(!drag || drag.pointer!==e.pointerId)return;
    const {row,active}=drag;
    const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('#boards .board-item,#boards .folder-heading');
    finish();if(active && target && target!==row)assign(Number(row.dataset.id),target);
  });
  container.addEventListener('pointercancel',finish);
  container.addEventListener('lostpointercapture',e=>{if(e.target===drag?.handle)finish();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')finish();});
  window.addEventListener('blur',finish);
  return {draw,visible};
})();
