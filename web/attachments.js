// Files are addressed only by card and attachment IDs. No server fetch or public link.
window.cardFiles = (() => {
  const byId = id => document.getElementById(id);
  const max = 8 * 1024 * 1024;
  let active = 0, request = 0;
  const valid = n => Number.isSafeInteger(n) && n > 0;
  function open(id) {
    active = Number(id); request++;
    for (const input of ['cvCardFile','cvCommentFile']) byId(input).value='';
    byId('cvCardFile').disabled=false;
    byId('cvFiles').replaceChildren(); byId('cvFileStatus').textContent='';
  }
  function close(){active=0;request++;byId('cvFiles').replaceChildren();byId('cvComments').querySelectorAll('.attachment-items').forEach(el=>el.remove());}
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
  async function upload(id,file,comment){
    if(!valid(Number(id))||!file||file.size===0||file.size>max)throw Error(t('attachments.limit'));
    const body=new FormData();body.set('file',file);if(comment!==undefined)body.set('comment',comment);
    const r=await fetch(url(id),{method:'POST',body,credentials:'same-origin'});
    if(!r.ok)throw Error(r.status===413?t('attachments.limit'):r.status===409?t('attachments.quota'):r.status===415?t('attachments.type'):t('attachments.failed')+' ('+r.status+')');
  }
  function bind(){
    const input=byId('cvCardFile');input.addEventListener('change',async()=>{
      const id=active,file=input.files[0];if(!file||!id)return;
      input.disabled=true;byId('cvFileStatus').textContent=t('attachments.uploading');
      try{await upload(id,file);await refresh(id);}
      catch(e){if(id===active)byId('cvFileStatus').textContent=e.message;}
      finally{if(id===active){input.disabled=false;input.value='';}}
    });
  }
  return {open,close,bind,upload,refresh};
})();
