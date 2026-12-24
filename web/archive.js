(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tr = (key,args) => t('archive.'+key,args);
  const {request,node,format,show,clear} = window.cardHistory;
  const board = Number(new URLSearchParams(location.search).get('board'));
  const endpoint = '/api/boards/' + board + '/archive';
  const history = $('historyDialog'), restore = $('restoreDialog'), bulk = $('bulkDialog');
  let data, user, pending, selectedCard, preview, loading = false;
  try{
    const theme = localStorage.getItem('theme');
    if(theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  }catch{}

  function post(path, payload){
    return request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  }
  function options(list, items, placeholder){
    const prev = list.value;
    list.replaceChildren(new Option(placeholder,''));
    for(const [id,title] of items) list.add(new Option(title,id));
    if(items.has(prev)) list.value = prev;
  }
  function cardMeta(c){
    return [c.list_title || (c.list_id && '#' + c.list_id),
      c.archived_at && tr('archivedOn',{time:format(c.archived_at)}),
      c.archived_by && tr('by',{name:c.archived_by})].filter(Boolean).join(' · ');
  }
  function render(){
    const search = $('archiveSearch').value.trim().toLocaleLowerCase();
    const list = $('archiveList').value;
    const cards = data.cards.filter(c => (!list || list === String(c.list_id)) &&
      (c.title + '\n' + (c.description || '') + '\n#' + c.id + '\n#' + (c.code || '')).toLocaleLowerCase().includes(search));
    const table = $('archivedCards');
    table.replaceChildren();
    $('archiveCount').textContent = tr('cardCount',{count:cards.length,total:data.cards.length});
    if(!cards.length) table.append(node('p',tr(data.cards.length ? 'notFound' : 'empty'),'muted'));
    for(const c of cards){
      const row = node('article',null,'archive-card'), summary = node('div',null,'archive-summary');
      const code = cardRefs.normalize(c.code);
      if(code) summary.append(cardRefs.button(code));
      const heading=node('h3',c.title);objectIcons.decorate(heading,c);summary.append(heading,node('p',cardMeta(c),'muted'));
      const actions = node('div',null,'card-actions'), detail = node('button',tr('details'),'btn'),
        unarchive = node('button',tr('restore'),'btn');
      detail.type = unarchive.type = 'button';
      detail.dataset.history = unarchive.dataset.restore = c.id;
      detail.setAttribute('aria-label',tr('details') + ': ' + c.title);
      unarchive.setAttribute('aria-label',tr('restore') + ': ' + c.title);
      detail.onclick = () => openHistory(c);
      unarchive.onclick = () => openRestore(c);
      actions.append(detail,unarchive);
      row.append(summary,actions);
      table.append(row);
    }
  }
  function openHistory(c){
    objectIcons.text($('historyTitle'),c.title,c);
    cardRefs.controls($('archiveRefs'), c, 'archived');
    const info = [cardMeta(c)];
    if(c.created_at) info.push(t('report.created') + ': ' + format(c.created_at));
    if(c.start_date) info.push(t('report.start') + ': ' + c.start_date);
    if(c.due_at) info.push(t('report.due') + ': ' + format(c.due_at));
    if(c.requested_at) info.push(t('app.dialogs.card.requested') + ': ' + format(c.requested_at));
    if(c.assignee_agent_id || c.assignee_id || c.assignee) info.push(t('report.owner') + ': ' +
      (c.assignee_agent_id ? t('app.dialogs.card.agentName',{name:c.assignee || '#' + c.assignee_agent_id}) : c.assignee || '#' + c.assignee_id));
    $('archivedMeta').textContent = info.join(' · ');
    $('archivedNotes').textContent = c.description || tr('noDescription');
    history.showModal();
    show($('historyArchive'),c.id);
    pending?.abort();
    const controller = pending = new AbortController();
    const comments = $('archiveComments');
    comments.hidden = true;
    const body = comments.querySelector('div');
    body.replaceChildren();
    request('/api/cards/'+c.id+'/archive/comments',{signal:controller.signal}).then(rows => {
      if(controller.signal.aborted || !Array.isArray(rows) || !rows.length) return;
      for(const comment of rows){
        const item = node('article'), text = node('div','','comment-body md-preview');
        text.innerHTML = renderMarkdownSafe(comment.body);
        const who = commentAuthorLabel(comment, comment.user_name || comment.author || '');
        item.append(node('small',[who,comment.created_at ? format(comment.created_at) : ''].filter(Boolean).join(' · '),'muted'),text);
        body.append(item);
      }
      comments.hidden = false;
    }).catch(() => {});
  }
  function openRestore(c){
    selectedCard = c;
    objectIcons.text($('restoreName'),c.title,c);
    const select = $('restoreList');
    options(select,new Map(data.lists.map(l => [String(l.id),l.title])),tr('chooseColumn'));
    select.value = data.lists.some(l => l.id === c.list_id) ? String(c.list_id) : '';
    $('confirmCardRestore').disabled = !data.lists.length;
    $('restoreStatus').textContent = data.lists.length ? '' : tr('noColumn');
    restore.showModal();
  }
  async function load(message){
    if(loading) return;
    loading = $('refreshArchive').disabled = true;
    const status = $('archiveStatus');
    status.textContent = t('settings.loading');
    try{
      data = await request(endpoint);
      objectIcons.text($('archiveBoard'),data.board.title,data.board);
      const filters = new Map(data.cards.map(c => [String(c.list_id),c.list_title || '#' + c.list_id]));
      options($('archiveList'),filters,tr('allColumns'));
      const chosen = new Map(data.lists.map(l => [String(l.id),l.title]));
      options($('bulkDoneList'),chosen,tr('chooseColumn'));
      if(!$('bulkDoneList').value){
        try{
          const saved = localStorage.getItem('doneColumn:' + user.id + ':' + board);
          if(chosen.has(saved)) $('bulkDoneList').value = saved;
        }catch{}
      }
      $('previewBulk').disabled = !data.lists.length;
      $('archiveWorkspace').hidden = false;
      $('exportArchive').hidden = false;
      status.textContent = message || '';
      render();
    }catch(e){
      $('archiveWorkspace').hidden = $('exportArchive').hidden = true;
      $('archiveBoard').textContent = '';
      status.textContent = t(e.status === 403 ? 'report.denied' : 'report.failed');
    }finally{ loading = $('refreshArchive').disabled = false; }
  }

  $('restoreForm').onsubmit = async e => {
    e.preventDefault();
    if(!selectedCard || !$('restoreList').value || $('confirmCardRestore').disabled) return;
    $('confirmCardRestore').disabled = $('cancelRestore').disabled = true;
    $('restoreStatus').textContent = '';
    try{
      const result = await post('/api/cards/' + selectedCard.id + '/restore',
        {board_id:board,target_list_id:Number($('restoreList').value)});
      restore.close();
      await load(tr('restored',{count:result.count}));
      $('refreshArchive').focus();
    }catch{
      $('restoreStatus').textContent = tr('actionError');
    }finally{ $('confirmCardRestore').disabled = $('cancelRestore').disabled = false; }
  };
  $('bulkForm').onsubmit = async e => {
    e.preventDefault();
    if($('previewBulk').disabled) return;
    $('previewBulk').disabled = true;
    try{
      const body = {done_list_id:Number($('bulkDoneList').value),days:Number($('bulkDays').value)};
      const out = await post(endpoint + '/bulk',{...body,preview:true});
      $('bulkStatus').textContent = out.count ? '' : tr('noCandidates');
      if(out.count){
        preview = {...body,preview:false,confirm_token:out.confirm_token};
        const column = data.lists.find(l => l.id === body.done_list_id)?.title || '';
        $('bulkCount').textContent = tr('confirmCount',{count:out.count,column,days:body.days});
        $('bulkError').textContent = '';
        bulk.showModal();
      }
    }catch{ $('bulkStatus').textContent = tr('actionError'); }
    finally{ $('previewBulk').disabled = false; }
  };
  $('confirmBulk').onclick = async () => {
    if(!preview || $('confirmBulk').disabled) return;
    $('confirmBulk').disabled = $('cancelBulk').disabled = true;
    try{
      const out = await post(endpoint + '/bulk',preview);
      bulk.close();
      preview = undefined;
      await load(tr('archiveCount',{count:out.count}));
      $('refreshArchive').focus();
    }catch(e){
      $('bulkError').textContent = tr(e.status === 409 ? 'retryPreview' : 'actionError');
    }finally{ $('confirmBulk').disabled = $('cancelBulk').disabled = false; }
  };
  for(const [dialog,button] of [[restore,'cancelRestore'],[bulk,'cancelBulk']]){
    $(button).onclick = () => dialog.close();
    dialog.oncancel = e => { if($(button).disabled) e.preventDefault(); };
  }
  history.onclose = () => {clear($('historyArchive'));pending?.abort();};
  $('closeHistory').onclick = () => history.close();
  $('archiveSearch').oninput = $('archiveList').onchange = render;
  $('refreshArchive').onclick = () => user ? load() : init();
  async function init(){
    if(!Number.isSafeInteger(board) || board <= 0){
      $('archiveStatus').textContent = t('report.pickBoard');
      $('refreshArchive').hidden = true;
      return;
    }
    $('back').href = '/?board=' + board;
    $('exportArchive').href = endpoint + '/export';
    try{
      ({user} = await request('/api/auth/me'));
      if(!user){ location.replace('/web/login.html'); return; }
      if(user.lang && user.lang !== i18n.lang) await i18n.setLang(user.lang);
      await load();
      const code = cardRefs.normalize(new URLSearchParams(location.search).get('card'));
      if(code && data){
        const card = data.cards.find(c => c.code === code);
        if(card) openHistory(card);
        else $('archiveStatus').textContent = t('app.refs.unavailable');
        window.history.replaceState(null, '', '/web/archive.html?board=' + board);
      }
    }catch{ $('archiveStatus').textContent = t('report.failed'); }
  }
  new Promise(resolve => i18n.onReady(resolve)).then(init);
})();
