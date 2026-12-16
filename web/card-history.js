(() => {
  'use strict';
  const operations = new WeakMap();
  const tr = (key,args) => t('archive.' + key,args);
  const format = value => new Date(value).toLocaleString(document.documentElement.lang,{dateStyle:'medium',timeStyle:'short'});
  const node = (tag,val,cls) => {
    const el = document.createElement(tag);
    if(val != null) el.textContent = val;
    if(cls) el.className = cls;
    return el;
  };
  async function request(path, options = {}){
    const res = await fetch(path, {cache:'no-store',credentials:'same-origin',redirect:'error',...options});
    if(res.status === 401) location.replace('/web/login.html');
    if(!res.ok) throw Object.assign(new Error('request failed'),{status:res.status});
    return res.json();
  }
  function clear(target){
    operations.get(target)?.abort();
    operations.delete(target);
    target.replaceChildren();
  }
  function locationName(e, key){
    const list = e[key+'_list_title'] || (e[key+'_list_id'] ? '#' + e[key+'_list_id'] : '—');
    if(e.from_board_id && e.to_board_id && e.from_board_id !== e.to_board_id){
      return (e[key+'_board_title'] || tr('boardID',{id:e[key+'_board_id']})) + ' / ' + list;
    }
    return list;
  }
  function historyEvent(e){
    const li = node('li'), time = node('time',format(e.occurred_at));
    time.dateTime = e.occurred_at;
    const who = e.actor_kind === 'human' || e.actor_kind === 'agent'
      ? tr(e.actor_kind) + (e.actor_name ? ': ' + e.actor_name : '') : tr('unknown');
    const action = t('archive.kinds.' + e.kind,null,true) || tr('event');
    li.append(time,node('p',action + ' · ' + who));
    const from = locationName(e,'from'), to = locationName(e,'to');
    if(from !== '—' || to !== '—')
      li.append(node('p',tr('movement',{from,to}),'muted'));
    return li;
  }
  async function show(target, id){
    clear(target);
    const ctrl = new AbortController();
    operations.set(target,ctrl);
    const status = node('p',t('settings.loading'),'muted');
    status.setAttribute('role','status');
    const list = node('ol',null,'card-history');
    const more = node('button',tr('more'),'btn');
    more.type = 'button';
    more.hidden = true;
    target.append(status,list,more);
    async function load(before){
      more.disabled = true;
      try{
        const data = await request('/api/cards/' + id + '/history' + (before ? '?before='+encodeURIComponent(before) : ''),
          {signal:ctrl.signal});
        if(ctrl.signal.aborted) return;
        if(!before){
          const notes = [data.history_since ? tr('since',{time:format(data.history_since)}) : ''];
          if(data.attribution_since) notes.push(tr('attribution',{time:format(data.attribution_since)}));
          if(!data.events.length) notes.push(tr('historyEmpty'));
          status.textContent = notes.filter(Boolean).join(' ');
        }
        list.append(...data.events.map(historyEvent));
        more.textContent = tr('more');
        more.hidden = !(data.has_more && data.next_before);
        more.onclick = () => load(data.next_before);
      }catch{
        if(ctrl.signal.aborted) return;
        status.textContent = tr('historyError');
        more.textContent = t('report.refresh');
        more.hidden = false;
        more.onclick = () => load(before);
      }finally{
        more.disabled = false;
      }
    }
    await load();
  }
  window.cardHistory = {show,clear,node,request,format};
})();
