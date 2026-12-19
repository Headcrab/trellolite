// Files are addressed only by card and attachment IDs. No server fetch or public link.
window.cardFiles = (() => {
  const byId = id => document.getElementById(id);
  const max = 8 * 1024 * 1024;
  let active = 0, request = 0, current;
  const valid = n => Number.isSafeInteger(n) && n > 0;
  function open(id) {
    resetComposer();
    active = Number(id); request++;
    current={id:active,draft:null,sending:false,cardUpload:null};
    for(const n of ['Card','Comment'])byId('cv'+n+'PasteHint').textContent='';
    byId('cvCommentText').value='';
    renderDraft();
    for (const input of ['cvCardFile','cvCommentFile']) byId(input).value='';
    renderCardPicker();
    byId('cvFiles').replaceChildren(); byId('cvFileStatus').textContent='';
  }
  function close(){resetComposer();renderDraft();renderCardPicker();active=0;request++;byId('cvFiles').replaceChildren();byId('cvComments').querySelectorAll('.attachment-items').forEach(el=>el.remove());}
  const url = id => '/api/cards/'+id+'/attachments';
  function row(card,f) {
    const item=document.createElement('div'); item.className='attachment-row';
    const download=document.createElement('a'); download.href=url(card)+'/'+f.id;
    download.download=f.name; download.textContent=f.name;
    const size=document.createElement('small');
    size.textContent=new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:1}).format(f.size/1024)+' KiB';
    item.append(download,size);
    const kind=(f.type||'').split('/')[0];
    if(['image','audio','video'].includes(kind)){
      const d=document.createElement('details'), label=document.createElement('summary');
      label.textContent=t('attachments.preview');d.append(label);
      d.addEventListener('toggle',()=>{
        if(!d.open||d.children.length>1)return;
        const media=document.createElement(kind==='image'?'img':kind);
        if(kind==='image'){media.alt=f.name;media.loading='lazy';}
        else{media.controls=true;media.preload='none';if(kind==='video')media.playsInline=true;}
        media.src=download.href+'?preview=1'; d.append(media);
      });item.append(d);
    }
    return item;
  }
  function render(box,id,files) {
    const key=files.map(f=>f.id).join(',');
    if(box.dataset.card===String(id)&&box.dataset.files===key&&box.children.length===files.length)return;
    box.dataset.card=String(id);box.dataset.files=key;
    box.replaceChildren(...files.map(f=>row(id,f)));
  }
  async function refresh(card){
    const id=Number(card);if(active!==id)return;
    const ticket=++request;
    try {
      const response=await fetch(url(id),{credentials:'same-origin',cache:'no-store'});
      if(!response.ok)throw Error(String(response.status));
      const files=(await response.json()).filter(f=>valid(f.id)&&f.card_id===id);
      if(active!==id||ticket!==request)return;
      render(byId('cvFiles'),id,files.filter(f=>!f.comment_id));
      const groups=new Map();
      for(const f of files){if(f.comment_id){if(!groups.has(f.comment_id))groups.set(f.comment_id,[]);groups.get(f.comment_id).push(f);}}
      for(const li of byId('cvComments').children){
        const group=groups.get(Number(li.dataset.id))||[];
        let box=li.querySelector('.attachment-items');if(!box&&!group.length)continue;
        if(!box){box=document.createElement('div');box.className='attachment-items';li.append(box);}
        render(box,id,group);
      }
      byId('cvFileStatus').textContent='';
    }catch{if(active===id&&ticket===request)byId('cvFileStatus').textContent=t('attachments.failed');}
  }
  function uploadError(r, commitment=false){
    const errors = {401:'permission',403:'permission',409:'quota',413:'limit',415:'type',429:'rate'};
    if(commitment){errors[400]='invalidCaption';errors[404]='expired';}
    return Error(t('attachments.'+(errors[r.status]||'uploadError')));
  }
  function fileBody(file) {
    if(!file||file.size===0||file.size>max)throw Error(t('attachments.limit'));
    const body=new FormData();body.set('file',file);
    return body;
  }
  async function upload(id,file){
    if(!valid(id))throw Error(t('attachments.uploadError'));
    const r=await fetch(url(id),{method:'POST',body:fileBody(file),credentials:'same-origin'});
    if(!r.ok)throw uploadError(r);
    const result=await r.json();
    if(!valid(result.id)||result.card_id!==id||result.comment_id)throw Error(t('attachments.uploadError'));
    return result;
  }
  function renderCardPicker(){
    const state=current?.cardUpload, uploaded=state?.uploaded;
    const chip=byId('cvCardFileChip'), thumb=byId('cvCardFileThumb'), name=byId('cvCardFilename');
    const image=uploaded?.type?.startsWith('image/');
    chip.hidden=!state;
    thumb.hidden=!image;
    if(image){
      thumb.src=url(uploaded.card_id)+'/'+uploaded.id+'?preview=1';
    }else thumb.removeAttribute('src');
    name.textContent=state?.name||'';name.title=state?.name||'';
    const status=byId('cvCardFileStatus');
    status.classList.toggle('file-error',!!state?.error);
    status.textContent=state?.pending?t('attachments.uploading'):state?.error||'';
    byId('btnCardFile').disabled=!!state?.pending;
    byId('btnCardPaste').disabled=!!state?.pending||!!current?.readCard;
  }
  const draftURL = (card,id) => '/api/cards/'+card+'/attachment-drafts'+(id?'/'+id:'');
  function discard(draft){
    if(draft?.id)void fetch(draftURL(draft.card,draft.id),{method:'DELETE',credentials:'same-origin',keepalive:true}).catch(()=>{});
  }
  const composer = () => current;
  function commentError(message=''){
    const el=byId('cvCommentFileStatus');el.textContent=message;el.classList.toggle('file-error',!!message);
  }
  function removeDraft(composer){
    const old=composer?.draft;
    if(!old)return;
    composer.draft=null;
    if(old.preview)URL.revokeObjectURL(old.preview);
    discard(old);
  }
  function resetComposer(){
    if(current?.sending && current.draft?.preview)URL.revokeObjectURL(current.draft.preview);
    if(current&&!current.sending)removeDraft(current);
    current=undefined;
  }
  function renderDraft(){
    const draft=current?.draft, sending=!!current?.sending, busy=draft?.pending===true;
    const thumb=byId('cvCommentThumb');
    if(draft?.preview)thumb.src=draft.preview;else thumb.removeAttribute('src');
    thumb.hidden=!draft?.preview;
    const filename=byId('cvCommentFilename');
    filename.textContent=draft?.name||'';filename.title=draft?.name||'';
    byId('cvCommentChip').hidden=!draft;
    byId('btnRemoveCommentFile').disabled=sending;
    byId('btnCommentFile').disabled=sending;
    byId('btnCommentPaste').disabled=sending||busy||!!current?.readComment;
    byId('cvCommentText').readOnly=sending;
    byId('btnAddComment').disabled=busy||sending||!!draft?.error||!!current?.readComment;
    const status=byId('cvCommentFileStatus');
    status.classList.remove('file-error');
    status.textContent=busy?t('attachments.uploading'):draft?.id?t('attachments.ready'):'';
    if(draft?.error)commentError(draft.error);
  }
  async function stage(file){
    const c=current;
    if(!c || c.sending || !file)return;
    removeDraft(c);
    const draft={card:c.id,name:file.name,pending:true};
    c.draft=draft;renderDraft();
    try {
      const response=await fetch(draftURL(c.id),{method:'POST',body:fileBody(file),credentials:'same-origin'});
      if(!response.ok)throw uploadError(response);
      const uploaded=await response.json();
      if(!valid(uploaded.id) || uploaded.card_id!==c.id)throw Error(t('attachments.uploadError'));
      draft.id=uploaded.id;
      if(current!==c||c.draft!==draft){discard(draft);return;}
      draft.pending=false;
      if(uploaded.type?.startsWith('image/'))draft.preview=URL.createObjectURL(new Blob([file],{type:uploaded.type}));
      renderDraft();
    }catch(e){
      if(current!==c||c.draft!==draft){discard(draft);return;}
      discard(draft);draft.id=undefined;draft.pending=false;draft.error=e.message;renderDraft();
    }
  }
  async function commit(c,body){
    const response=await fetch(draftURL(c.id,c.draft.id)+'/commit',{
      method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({body})
    });
    if(!response.ok){
      const error=uploadError(response,true);
      if(response.status===404) c.draft.error=error.message;
      throw error;
    }
  }
  function sending(c,on){
    c.sending=on;
    if(current!==c)return;
    byId('btnCommentPaste').disabled=on||!!c.readComment||!!c.draft?.pending;
    if(on){renderDraft();return;}
    byId('btnRemoveCommentFile').disabled=byId('btnCommentFile').disabled=byId('cvCommentText').readOnly=false;
    byId('btnAddComment').disabled=!!c.draft?.error;
  }
  function committed(c){
    if(c.draft?.preview)URL.revokeObjectURL(c.draft.preview);
    c.draft=null;renderDraft();
  }
  let newFile, newPreview, newRead, newError='';
  function renderNewFile(){
    const thumb=byId('newCardFileThumb'), filename=byId('newCardFilename');
    byId('newCardFileChip').hidden=!newFile;
    thumb.hidden=!newPreview;
    if(newPreview)thumb.src=newPreview;else thumb.removeAttribute('src');
    filename.textContent=filename.title=newFile?.name||'';
    const status=byId('newCardFileStatus');
    status.classList.toggle('file-error',!!newError);status.textContent=newError;
  }
  function cancelNewRead(){
    if(newRead)byId('formCard').querySelector('[type=submit]').disabled=false;
    newRead=null;byId('btnNewCardPaste').disabled=false;
    byId('newCardPasteHint').textContent='';
  }
  function clearNewFile(){
    cancelNewRead();
    if(newPreview)URL.revokeObjectURL(newPreview);
    newFile=newPreview=undefined;newError='';
    byId('newCardFile').value='';renderNewFile();
  }
  const newFileSelection=()=>({file:newFile,invalid:!!newError||!!newRead});
  function chooseNewFile(file){
    if(!file)return;
    clearNewFile();newFile=file;
    if(file.size===0||file.size>max)newError=t('attachments.limit');
    else if(Object.prototype.hasOwnProperty.call(clipboardExtensions,file.type))newPreview=URL.createObjectURL(file);
    renderNewFile();
  }
  function bindNewFile(){
    const input=byId('newCardFile'), dialog=byId('dlgCard'), button=byId('btnNewCardPaste'), hint=byId('newCardPasteHint');
    byId('btnNewCardFile').addEventListener('click',()=>{cancelNewRead();input.click();});
    input.addEventListener('change',()=>chooseNewFile(input.files[0]));
    button.addEventListener('click',async event=>{
      if(!event.isTrusted||!dialog.open||button.closest('[inert]')||newRead)return;
      const submit=byId('formCard').querySelector('[type=submit]'),token=newRead={};
      button.disabled=submit.disabled=true;hint.textContent='';
      const live=()=>newRead===token&&dialog.open;
      try{
        const file=await readClipboardImage(live);
        if(!live())return;
        if(file)chooseNewFile(namedImage(file));else hint.textContent=t('attachments.clipboardNoImage');
      }catch{if(live())hint.textContent=t('attachments.clipboardDenied');}
      finally{if(live()){newRead=null;button.disabled=submit.disabled=false;}}
    });
    for(const type of ['paste','beforeinput'])dialog.addEventListener(type,event=>{
      if(event.defaultPrevented||!dialog.open||event.target.closest?.('dialog')!==dialog||event.target.closest('[inert]')||
         (event.type==='beforeinput'&&event.inputType!=='insertFromPaste'))return;
      const data=event.clipboardData||event.dataTransfer;
      if(!data)return;
      const file=imageFromPaste(data);
      if(!file){
        if(Array.from(data.items||[]).some(item=>item.type.startsWith('image/')))hint.textContent=t('attachments.nativePasteHint');
        return;
      }
      event.preventDefault();
      if(!newRead)chooseNewFile(namedImage(file));
    });
    byId('btnRemoveNewCardFile').addEventListener('click',()=>{
      clearNewFile();byId('btnNewCardFile').focus();
    });
    byId('formCard').addEventListener('reset',clearNewFile);
  }
  async function createWithFile(attempt){
    const form=fileBody(attempt.file);
    form.set('card',JSON.stringify(attempt.payload));
    const res=await fetch('/api/lists/'+attempt.listId+'/cards',{
      method:'POST',credentials:'same-origin',headers:{'Idempotency-Key':attempt.key},body:form
    });
    if(res.ok)return;
    const detail=await res.json().catch(()=>({}));
    const err=res.status===400?Error(t('attachments.createInvalid')):
      detail?.code==='request_conflict'?Error(t('attachments.createConflict')):uploadError(res);
    err.rejected=res.status>=400&&res.status<500;
    throw err;
  }
  async function attachToCard(file){
    const c=current;
    if(!c||!file||c.cardUpload?.pending)return;
    const state={name:file.name,pending:true};
    c.cardUpload=state;renderCardPicker();
    try{
      state.uploaded=await upload(c.id,file);
      if(current===c)await refresh(c.id);
    }catch(e){state.error=e.message;}
    finally{
      state.pending=false;
      if(current===c)renderCardPicker();
    }
  }
  const clipboardExtensions={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'};
  function namedImage(file){
    const ext=clipboardExtensions[file.type]||'unsupported';
    return new File([file],'screenshot-'+Date.now()+'.'+ext,{type:file.type});
  }
  function useImage(file,comment){
    const named=namedImage(file);
    if(comment)void stage(named);else void attachToCard(named);
  }
  async function readClipboardImage(live){
    if(typeof navigator.clipboard?.read!=='function')throw Error('unavailable');
    const items=await navigator.clipboard.read(); // invoke synchronously in the trusted click
    if(!live())return;
    for(const item of items){
      const type=item.types.find(type=>Object.prototype.hasOwnProperty.call(clipboardExtensions,type));
      if(type)return item.getType(type);
    }
  }
  function imageFromPaste(data){
    return Array.from(data.files||[]).find(item=>item.type.startsWith('image/'))||
      Array.from(data.items||[]).find(item=>item.kind==='file'&&item.type.startsWith('image/'))?.getAsFile();
  }
  // An explicit, trusted tap is a separate path for mobile browsers/IMEs
  // that never expose an image File on a native paste into a textarea.
  // Don't read text/HTML or resolve URLs passed to us by another application.
  function bindPasteButton(scope){
    const comment=scope==='Comment', key='read'+scope;
    const button=byId('btn'+scope+'Paste'), hint=byId('cv'+scope+'PasteHint');
    const render=comment?renderDraft:renderCardPicker;
    const cancel=()=>{
      if(current){current[key]=null;render();}
      hint.textContent='';
    };
    byId('btn'+scope+'File').addEventListener('click',cancel);
    if(comment)byId('btnRemoveCommentFile').addEventListener('click',cancel);
    button.addEventListener('click',async event=>{
      const c=current, dialog=byId('dlgCardView');
      if(!event.isTrusted||!c||!dialog.open||c[key]||button.disabled)return;
      const token={};
      c[key]=token;hint.textContent='';render();
      const live=()=>current===c && c[key]===token && dialog.open;
      try{
        const file=await readClipboardImage(live);
        if(!live())return;
        if(file)useImage(file,comment);else hint.textContent=t('attachments.clipboardNoImage');
      }catch{
        if(live())hint.textContent=t('attachments.clipboardDenied');
      }finally{
        if(live()){c[key]=null;render();}
      }
    });
  }
  function pasteImage(event){
    if(event.type==='beforeinput'&&event.inputType!=='insertFromPaste')return;
    const dialog=byId('dlgCardView'), target=event.target, c=current, data=event.clipboardData||event.dataTransfer;
    // Use only data delivered by this paste gesture. Text and HTML without
    // an image File, other dialogs and existing comment editors are untouched.
    if(event.defaultPrevented||!dialog.open||!c||!data||target.closest?.('dialog')!==dialog||target.closest('#cvComments'))return;
    const comment=!!target.closest('.add-comment');
    if(comment?c.sending:c.cardUpload?.pending)return;
    const file=imageFromPaste(data);
    if(!file){
      // Some native paste menus announce a bitmap but withhold its bytes.
      if(Array.from(data.items||[]).some(item=>item.type.startsWith('image/'))){
        byId(comment?'cvCommentPasteHint':'cvCardPasteHint').textContent=t('attachments.nativePasteHint');
      }
      return;
    }
    event.preventDefault();
    // A browser can also dispatch a paste while its clipboard prompt is
    // active. Only one gesture path should handle that file.
    if(comment?c.readComment||c.draft?.pending:c.readCard)return;
    byId(comment?'cvCommentPasteHint':'cvCardPasteHint').textContent='';
    useImage(file,comment);
  }
  function bind(){
    bindNewFile();
    bindPasteButton('Card');bindPasteButton('Comment');
    const picker=byId('cvCommentFile');
    byId('btnCommentFile').addEventListener('click',()=>picker.click());
    picker.addEventListener('change',()=>{
      const file=picker.files[0];picker.value='';
      void stage(file);
    });
    byId('btnRemoveCommentFile').addEventListener('click',()=>{
      removeDraft(current);renderDraft();byId('btnCommentFile').focus();
    });
    window.addEventListener('pagehide',()=>{
      // keepalive covers normal navigation; the server expiry covers abrupt loss.
      if(current&&!current.sending){removeDraft(current);renderDraft();}
    });
    const input=byId('cvCardFile');
    byId('btnCardFile').addEventListener('click',()=>input.click());
    input.addEventListener('change',()=>{
      const file=input.files[0];input.value='';
      void attachToCard(file);
    });
    for(const type of ['paste','beforeinput'])byId('dlgCardView').addEventListener(type,pasteImage);
  }
  return {open,close,bind,refresh,composer,commit,committed,commentError,sending,discard,newFileSelection,createWithFile,clearNewFile};
})();
