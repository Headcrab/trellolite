const api = {
  async me(){ return fetchJSON('/api/auth/me'); },
  async logout(){ return fetchJSON('/api/auth/logout', {method:'POST'}) },
  async getBoards(scope){ return fetchJSON('/api/boards' + (scope? ('?scope='+encodeURIComponent(scope)) : '')) },
  async createBoard(title){ return fetchJSON('/api/boards', {method:'POST', body:{title}}) },
  async listProjects(){ return fetchJSON('/api/projects'); },
  async createProject(name){ return fetchJSON('/api/projects', {method:'POST', body:{name}}); },
  async boardMembers(id){ return fetchJSON(`/api/boards/${id}/members`); },
  async boardAgents(id){ return fetchJSON('/api/boards/' + id + '/agents'); },
  async getBoard(id){ return fetchJSON('/api/boards/'+id) },
  async getBoardFull(id){ return fetchJSON(`/api/boards/${id}/full`) },
  async updateBoard(id, title){ return fetchJSON(`/api/boards/${id}`, {method:'PATCH', body:{title}}) },
  async setBoardColor(id, color){ return fetchJSON(`/api/boards/${id}`, {method:'PATCH', body:{color}}) },
  async deleteBoard(id){ return fetchJSON(`/api/boards/${id}`, {method:'DELETE'}) },
  async getLists(bid){ return fetchJSON(`/api/boards/${bid}/lists`) },
  async createList(bid, title){ return fetchJSON(`/api/boards/${bid}/lists`, {method:'POST', body:{title}}) },
  async getCards(lid){ return fetchJSON(`/api/lists/${lid}/cards`) },
  async createCard(lid, title, description){ return fetchJSON(`/api/lists/${lid}/cards`, {method:'POST', body:{title, description}}) },
  async createCardAdvanced(lid, payload){ return fetchJSON(`/api/lists/${lid}/cards`, {method:'POST', body: payload}) },
  async moveCard(id, targetListId, newIndex){ return fetchJSON(`/api/cards/${id}/move`, {method:'POST', body:{target_list_id: targetListId, new_index: newIndex}}) },
  async updateList(id, payload){ return fetchJSON(`/api/lists/${id}`, {method:'PATCH', body:payload}) },
  async moveList(id, newIndex, targetBoardId){ return fetchJSON(`/api/lists/${id}/move`, {method:'POST', body:{new_index: newIndex, target_board_id: targetBoardId||0}}) },
  async deleteList(id){ return fetchJSON(`/api/lists/${id}`, {method:'DELETE'}) },
  async getComments(cardId){ return fetchJSON(`/api/cards/${cardId}/comments`) },
  async addComment(cardId, body){ return fetchJSON(`/api/cards/${cardId}/comments`, {method:'POST', body:{body}}) },
  async updateCardFields(id, payload){ return fetchJSON(`/api/cards/${id}`, {method:'PATCH', body:payload}) },
  async deleteCard(id){ return fetchJSON(`/api/cards/${id}`, {method:'DELETE'}) },
  async moveBoard(id, newIndex){ return fetchJSON(`/api/boards/${id}/move`, {method:'POST', body:{new_index: newIndex}}) },
  async myGroups(){ return fetchJSON('/api/my/groups'); },
  async createMyGroup(name){ return fetchJSON('/api/groups', {method:'POST', body:{name}}); },
  async myGroupUsers(id){ return fetchJSON(`/api/groups/${id}/users`); },
  async myAddUserToGroup(id, user_id){ return fetchJSON(`/api/groups/${id}/users`, {method:'POST', body:{user_id}}); },
  async myRemoveUserFromGroup(id, uid){ return fetchJSON(`/api/groups/${id}/users/${uid}`, {method:'DELETE'}); },
  async myLeaveGroup(id){ return fetchJSON(`/api/groups/${id}/leave`, {method:'POST'}); },
  async myDeleteGroup(id){ return fetchJSON(`/api/groups/${id}`, {method:'DELETE'}); },
  async boardGroups(id){ return fetchJSON(`/api/boards/${id}/groups`); },
  async addBoardGroup(id, group_id){ return fetchJSON(`/api/boards/${id}/groups`, {method:'POST', body:{group_id}}); },
  async removeBoardGroup(id, gid){ return fetchJSON(`/api/boards/${id}/groups/${gid}`, {method:'DELETE'}) },
  // Admin
  async adminListGroups(){ return fetchJSON('/api/admin/groups'); },
  async adminCreateGroup(name){ return fetchJSON('/api/admin/groups', {method:'POST', body:{name}}); },
  async adminDeleteGroup(id){ return fetchJSON(`/api/admin/groups/${id}`, {method:'DELETE'}); },
  async adminGroupUsers(id){ return fetchJSON(`/api/admin/groups/${id}/users`); },
  async adminAddUserToGroup(id, user_id){ return fetchJSON(`/api/admin/groups/${id}/users`, {method:'POST', body:{user_id}}); },
  async adminRemoveUserFromGroup(id, uid){ return fetchJSON(`/api/admin/groups/${id}/users/${uid}`, {method:'DELETE'}); },
  async adminListUsers(q, limit){ const p = new URLSearchParams(); if(q) p.set('q', q); if(limit) p.set('limit', String(limit)); return fetchJSON(`/api/admin/users${p.toString()?('?' + p.toString()):''}`); },
  // Share
  async getOrCreateShare(cardId){ return fetchJSON(`/api/cards/${cardId}/share`, {method:'POST'}); },
};

async function fetchJSON(url, opts={}){
  const init = {headers:{'Content-Type':'application/json'}};
  if(opts.method) init.method = opts.method;
  if(opts.body) init.body = JSON.stringify(opts.body);
  const res = await fetch(url, init);
  if(!res.ok){
    let msg = res.statusText;
    try {
      const j = await res.json();
      if(j?.error) msg = j.error;
      if(j?.code === 'ineligible_assignee') msg = t('app.dialogs.card.moveConflict');
      if(j?.code === 'invalid_assignee') msg = t('app.dialogs.card.invalidAssignee');
    } catch{}
    if(res.status === 401){
      // redirect to login page only for non-GET (mutation) requests
      const method = (init.method||'GET').toUpperCase();
      if(method !== 'GET' && !location.pathname.endsWith('/web/login.html')){
        location.href = '/web/login.html';
        return Promise.reject(new Error('unauthorized'));
      }
    }
    throw new Error(msg);
  }
  if(res.status === 204) return null;
  // some backends may send empty body with 200; guard json parse
  const text = await res.text();
  if(!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

const state = { boards: [], currentBoardId: null, boardMembers: new Map(), lists: [], cards: new Map(), currentCard: null, dragListCrossDrop: false, user: null, searchQuery: '', boardHoverTimer: null, boardHoverTargetId: 0, duplicationInProgress: false };
const DND_MIME = 'application/x-trellolite';
const el = (id) => document.getElementById(id);
const els = { boards: el('boards'), boardTitle: el('boardTitle'), lists: el('lists'),
  dlgBoard: el('dlgBoard'), formBoard: el('formBoard'), dlgList: el('dlgList'),
  formList: el('formList'), dlgCard: el('dlgCard'), formCard: el('formCard'),
  cardTitle: el('cardTitle'), cardDescription: el('cardDescription'), cardDueAt: el('cardDueAt'),
  btnNewBoard: el('btnNewBoard'), btnNewList: el('btnNewList'),
  btnRenameBoard: el('btnRenameBoard'), btnDeleteBoard: el('btnDeleteBoard'),
  dlgCardView: el('dlgCardView'), cvTitle: el('cvTitle'), cvDescription: el('cvDescription'),
  dlgCardView: el('dlgCardView'), cvTitle: el('cvTitle'), cvDescription: el('cvDescription'),
  cardAssignee: el('cardAssignee'), cardRequestedAt: el('cardRequestedAt'),
  cvAssignee: el('cvAssignee'), cvRequestedAt: el('cvRequestedAt'), cvDueAt: el('cvDueAt'), cvComments: el('cvComments'), cvCommentText: el('cvCommentText'),
  btnAddComment: el('btnAddComment'), btnCloseCardView: el('btnCloseCardView'), btnSaveCardView: el('btnSaveCardView'),
  dlgConfirm: el('dlgConfirm'), formConfirm: el('formConfirm'), confirmMessage: el('confirmMessage'),
  dlgColor: el('dlgColor'), formColor: el('formColor'), colorCustom: el('colorCustom'),
  dlgInput: el('dlgInput'), formInput: el('formInput'), inputTitle: el('inputTitle'), inputLabel: el('inputLabel'), inputValue: el('inputValue'),
  dlgSelect: el('dlgSelect'), formSelect: el('formSelect'), selectTitle: el('selectTitle'), selectLabel: el('selectLabel'), selectControl: el('selectControl'),
  dlgDateTime: el('dlgDateTime'), dtMonth: el('dtMonth'), dtGrid: el('dtGrid'), dtPrev: el('dtPrev'), dtNext: el('dtNext'), dtHour: el('dtHour'), dtMinute: el('dtMinute'), btnDtOk: el('btnDtOk'), btnDtCancel: el('btnDtCancel'), btnDtClear: el('btnDtClear'), cardDueAt: el('cardDueAt') };

function applyThemeIcon(mode){
  const btn = document.getElementById('btnTheme'); if(!btn) return;
  const use = btn.querySelector('svg use');
  if(!use){
    btn.innerHTML = '<svg><use href="#i-auto"></use></svg>';
  }
  const icon = mode === 'dark' ? '#i-moon' : mode === 'light' ? '#i-sun' : '#i-auto';
  const useEl = btn.querySelector('use');
  if(useEl){
    useEl.setAttribute('href', icon);
    try{ useEl.setAttributeNS('http://www.w3.org/1999/xlink','href', icon); }catch{}
  }
}

// On narrow screens the board picker replaces the canvas. Keep its state
// independent from the user's desktop preference, including on rotation.
const narrow = window.matchMedia('(max-width: 760px)');
function applySidebarState(collapsed){
  el('app').classList.toggle('sidebar-collapsed', collapsed);
  const btn = el('btnSidebarToggle');
  btn.setAttribute('aria-expanded', String(!collapsed));
  const key = collapsed ? 'app.sidebar.expand' : 'app.sidebar.collapse';
  btn.dataset.tTitle = btn.dataset.tAriaLabel = key;
  btn.title = window.t ? t(key) : 'Доски';
  btn.setAttribute('aria-label', btn.title);
}

function restoreSidebar(){
  let saved = false;
  try{ saved = localStorage.getItem('sidebarCollapsed') === 'true'; }catch{}
  applySidebarState(narrow.matches || saved);
}

function closeBoardPicker(){
  if(!narrow.matches) return;
  applySidebarState(true);
  el('btnSidebarToggle').focus();
}

function getPreferredTheme(){
  const saved = localStorage.getItem('theme');
  if(saved === 'light' || saved === 'dark' || saved === 'auto') return saved;
  return 'auto';
}

function setTheme(mode){
  const html = document.documentElement;
  if(mode === 'auto'){
    html.removeAttribute('data-theme');
  } else {
    html.setAttribute('data-theme', mode);
  }
  applyThemeIcon(mode);
}

function confirmDialog(message){
  return new Promise((resolve) => {
    if(els.dlgConfirm.open || els.dlgConfirm.dataset.pending){ resolve(false); return; }
    els.dlgConfirm.dataset.pending = '1';
    els.confirmMessage.textContent = message || (typeof t==='function'? t('app.dialogs.are_you_sure') : 'Вы уверены?');
    els.dlgConfirm.returnValue = '';
    els.dlgConfirm.showModal();
    const onClose = () => {
      els.dlgConfirm.removeEventListener('close', onClose);
      delete els.dlgConfirm.dataset.pending;
      resolve(els.dlgConfirm.returnValue === 'ok');
    };
    els.dlgConfirm.addEventListener('close', onClose);
  });
}

init();

async function init(){
  // Theme init
  const mode = getPreferredTheme(); setTheme(mode); applyThemeIcon(mode);
    // Apply local UI prefs (card title font/size)
    try{
      const root = document.documentElement;
      const s = localStorage.getItem('pref_card_title_size');
      const f = localStorage.getItem('pref_card_title_font');
      if(s) root.style.setProperty('--card-title-size', s);
      if(f) root.style.setProperty('--card-title-font', f);
    }catch{}
  restoreSidebar();
  narrow.addEventListener('change', restoreSidebar);
  const btnSidebar = el('btnSidebarToggle');
  btnSidebar.addEventListener('click', () => {
    const collapsed = btnSidebar.getAttribute('aria-expanded') === 'true';
    applySidebarState(collapsed);
    if(!narrow.matches){
      try{ localStorage.setItem('sidebarCollapsed', JSON.stringify(collapsed)); }catch{}
    }
  });
  el('boardNav').addEventListener('keydown', e => {
    if(e.key === 'Escape') closeBoardPicker();
  });
  const btnTheme = document.getElementById('btnTheme');
  if(btnTheme){
    btnTheme.innerHTML = '<svg><use href="#i-auto"></use></svg>';
    btnTheme.addEventListener('click', () => {
      const current = getPreferredTheme();
      const next = current === 'auto' ? 'light' : current === 'light' ? 'dark' : 'auto';
      localStorage.setItem('theme', next); setTheme(next);
    });
  }
  const scopeSel = document.getElementById('boardsScope');
  // Новые переключатели фильтра: Мои/Группы
  const scopeMineBtn = document.getElementById('scopeMine');
  const scopeGroupsBtn = document.getElementById('scopeGroups');
  const loadScope = () => {
    try{
      const s = JSON.parse(localStorage.getItem('boardsScopeToggles')||'');
      if(s && typeof s.mine==='boolean' && typeof s.groups==='boolean'){
        if(scopeMineBtn) scopeMineBtn.setAttribute('aria-pressed', String(!!s.mine));
        if(scopeGroupsBtn) scopeGroupsBtn.setAttribute('aria-pressed', String(!!s.groups));
      }
    }catch{}
    // Если оба выключены, включим оба по умолчанию
    const mineOn = scopeMineBtn && scopeMineBtn.getAttribute('aria-pressed')==='true';
    const groupsOn = scopeGroupsBtn && scopeGroupsBtn.getAttribute('aria-pressed')==='true';
    if(scopeMineBtn && scopeGroupsBtn && !mineOn && !groupsOn){ scopeMineBtn.setAttribute('aria-pressed','true'); scopeGroupsBtn.setAttribute('aria-pressed','true'); }
  };
  const saveScope = () => {
    try{ localStorage.setItem('boardsScopeToggles', JSON.stringify({ mine: scopeMineBtn?.getAttribute('aria-pressed')==='true', groups: scopeGroupsBtn?.getAttribute('aria-pressed')==='true' })); }catch{}
  };
  const ensureAtLeastOne = (toggledBtn) => {
    const mineOn = scopeMineBtn?.getAttribute('aria-pressed')==='true';
    const groupsOn = scopeGroupsBtn?.getAttribute('aria-pressed')==='true';
    if(!mineOn && !groupsOn){
      // Включим другой, если пользователь выключил последний
      if(toggledBtn===scopeMineBtn && scopeGroupsBtn) scopeGroupsBtn.setAttribute('aria-pressed','true');
      if(toggledBtn===scopeGroupsBtn && scopeMineBtn) scopeMineBtn.setAttribute('aria-pressed','true');
    }
  };
  const onToggle = (btn) => {
    const cur = btn.getAttribute('aria-pressed')==='true';
    btn.setAttribute('aria-pressed', String(!cur));
    ensureAtLeastOne(btn); saveScope(); refreshBoards();
  };
  if(scopeMineBtn) scopeMineBtn.addEventListener('click', () => onToggle(scopeMineBtn));
  if(scopeGroupsBtn) scopeGroupsBtn.addEventListener('click', () => onToggle(scopeGroupsBtn));
  loadScope();
  const btnGroupsPanel = document.getElementById('btnGroupsPanel');
  if(btnGroupsPanel){ btnGroupsPanel.addEventListener('click', openGroupsPanel); }
  // Board titles filter locally. Only a submitted exact code performs a lookup.
  const q = document.getElementById('q');
  if(q){
    const apply = () => {
      state.searchQuery = q.value.trim().toLowerCase();
      el('openByCode').hidden = !cardRefs.normalize(q.value);
      renderBoardsList();
    };
    let timer;
    q.addEventListener('click', () => applySidebarState(false));
    q.addEventListener('input', () => {
      applySidebarState(false);
      clearTimeout(timer); timer = setTimeout(apply, 150);
    });
    q.form.addEventListener('submit', e => {
      e.preventDefault();
      clearTimeout(timer);
      const code = cardRefs.normalize(q.value);
      if(code){ location.assign(cardRefs.path(code)); return; }
      applySidebarState(false);
      apply();
      els.boards.querySelector('.t')?.focus();
    });
    q.addEventListener('keydown', e => {
      if(e.key !== 'Escape') return;
      e.preventDefault(); clearTimeout(timer);
      if(q.value){ q.value=''; apply(); }
      else closeBoardPicker();
    });
  }

  // Try to fetch current user; if not authorized, redirect to login (no anonymous access)
  try {
    const me = await api.me();
    state.user = me && me.user ? me.user : null;
    if (!state.user) { location.href = '/web/login.html'; return; }
    // Apply per-user language preference if provided by server
    try{
      if(window.i18n && state.user && state.user.lang){
        await i18n.setLang(state.user.lang);
        i18n.apply();
      }
    }catch{}
    updateUserBar();
  } catch {
    state.user = null; updateUserBar(); location.href = '/web/login.html'; return;
  }
  // Resolve references through the authenticated endpoint, not by guessing
  // the board from the prefix or fetching every accessible board's cards.
  const params = new URLSearchParams(location.search);
  const pending = cardRefs.consumeLogin();
  const requestedCode = cardRefs.normalize(params.get('card')) || (!location.search ? pending : '');
  let targetBoard = Number(params.get('board')), ref;
  const unavailable = () => {
    el('cardRefError').hidden = false;
    el('cardRefError').textContent = t('app.refs.unavailable');
  };
  if(requestedCode){
    try {
      ref = await fetchJSON('/api/card-refs/' + encodeURIComponent(requestedCode));
      if(ref?.code !== requestedCode || !Number.isSafeInteger(ref.board_id) || ref.board_id <= 0){
        throw new Error('invalid card reference');
      }
      if(ref.archived){
        location.replace('/web/archive.html?' + new URLSearchParams({board:ref.board_id, card:ref.code}));
        return;
      }
      targetBoard = ref.board_id;
    } catch {
      ref = null;
      unavailable();
    }
  } else if(params.has('card') && !(targetBoard > 0 && /^[1-9]\d*$/.test(params.get('card')))){
    unavailable();
  }
  if(targetBoard > 0){
    scopeMineBtn.setAttribute('aria-pressed', 'true');
    scopeGroupsBtn.setAttribute('aria-pressed', 'true');
  }
  await refreshBoards(targetBoard); bindUI(); setupContextMenu();
  if(ref){
    const card = findCardInState(ref.id)?.card;
    if(targetBoard === state.currentBoardId && card?.code === requestedCode){
      document.querySelector('.card[data-id="' + card.id + '"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
      openCard(card);
    } else unavailable();
  } else if(!requestedCode && targetBoard > 0 && targetBoard === state.currentBoardId && params.has('card')){
    // Numeric links from existing reports and bookmarks remain valid.
    const card = findCardInState(Number(params.get('card')))?.card;
    if(card) openCard(card);
  }
  el('createFirstBoard').addEventListener('click', () => els.btnNewBoard.click());
}

function bindUI(){
  const btnLogout = document.getElementById('btnLogout');
  if(btnLogout){ btnLogout.addEventListener('click', async () => { try { await api.logout(); location.href = '/web/login.html'; } catch(e){ alert((typeof t==='function'? t('app.errors.cant_save',{msg:e.message}) : ('Не удалось выйти: '+e.message))); } }); }
  
  const btnAdmin = document.getElementById('btnAdmin');
  if(btnAdmin){ btnAdmin.addEventListener('click', () => { location.href = '/web/admin.html'; }); }
  // User menu close behaviors (click outside, on item, Esc)
  const userMenu = document.getElementById('userMenu');
  if(userMenu){
    const panel = userMenu.querySelector('.menu-panel');
    if(panel){
      panel.addEventListener('click', (e) => {
        const item = e.target && e.target.closest('[role="menuitem"]');
        if(item){ userMenu.open = false; }
      });
    }
    document.addEventListener('click', (e) => {
      if(!userMenu.contains(e.target)) userMenu.open = false;
    });
    userMenu.addEventListener('keydown', (e) => { if(e.key === 'Escape'){ userMenu.open = false; userMenu.querySelector('summary').focus(); } });
  }
  els.btnNewBoard.addEventListener('click', async () => {
    els.formBoard.reset();
  // populate projects
  const sel = document.getElementById('projectSelect'); if(sel){ sel.innerHTML=''; try{ const items = await api.listProjects(); const opt0=document.createElement('option'); opt0.value=''; opt0.textContent=(typeof t==='function'? t('app.dialogs.board_new.no_project') : '(без проекта)'); sel.appendChild(opt0); for(const p of (items||[])){ const o=document.createElement('option'); o.value=String(p.id); o.textContent=p.name; sel.appendChild(o);} } catch{} }
    els.dlgBoard.returnValue=''; els.dlgBoard.showModal();
  });
  els.dlgBoard.addEventListener('close', async () => {
    if(els.dlgBoard.returnValue === 'ok'){
      const fd = new FormData(els.formBoard);
      const title = (fd.get('title')||'').toString().trim(); if(!title) return;
      const project_id = parseInt((fd.get('project_id')||'').toString(), 10) || 0;
      const b = await fetchJSON('/api/boards', {method:'POST', body:{ title, project_id }});
      await refreshBoards(); if(state.currentBoardId !== b.id) await openBoard(b.id);
      closeBoardPicker();
    } else { els.formBoard.reset(); }
  });
  // Cancel buttons should behave like Esc (no validation)
  els.dlgBoard.querySelector('button[value="cancel"][type="button"]').addEventListener('click', () => { els.formBoard.reset(); els.dlgBoard.close('cancel'); });
  const btnNewProject = document.getElementById('btnNewProject');
  if(btnNewProject){ btnNewProject.addEventListener('click', async () => {
  const name = await inputDialog({ title:(typeof t==='function'? t('app.dialogs.board_new.new_project') : 'Новый проект…'), label:(typeof t==='function'? t('app.dialogs.board_new.name') : 'Название') }); if(!name) return;
  try { await api.createProject(name.trim()); const sel=document.getElementById('projectSelect'); if(sel){ const items = await api.listProjects(); sel.innerHTML=''; const opt0=document.createElement('option'); opt0.value=''; opt0.textContent=(typeof t==='function'? t('app.dialogs.board_new.no_project') : '(без проекта)'); sel.appendChild(opt0); for(const p of (items||[])){ const o=document.createElement('option'); o.value=String(p.id); o.textContent=p.name; sel.appendChild(o);} sel.selectedIndex = 1; } }
  catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось создать проект: ' + err.message)); }
  }); }

  els.btnNewList.addEventListener('click', () => { if(!state.currentBoardId) return; els.formList.reset(); els.dlgList.returnValue=''; els.dlgList.showModal(); });
  els.dlgList.addEventListener('close', async () => {
    if(els.dlgList.returnValue === 'ok'){
      const fd = new FormData(els.formList);
      const title = fd.get('title').trim(); if(!title) return;
      try {
        const l = await api.createList(state.currentBoardId, title);
        if(!state.lists.some(x => x.id === l.id)){
          state.lists.push(l); state.cards.set(l.id, []);
          const col = buildListColumn(l);
          els.lists.appendChild(col);
        }
  } catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось создать список: ' + err.message)); }
    } else { els.formList.reset(); }
  });
  els.dlgList.querySelector('button[value="cancel"][type="button"]').addEventListener('click', () => { els.formList.reset(); els.dlgList.close('cancel'); });

  // Card dialog event handlers
  const btnCloseCardDialog = document.getElementById('btnCloseCardDialog');
  const btnCancelCardDialog = document.getElementById('btnCancelCardDialog');
  
  if (btnCloseCardDialog) {
    btnCloseCardDialog.addEventListener('click', () => {
      els.formCard.reset(); 
      delete els.formCard.dataset.listId; 
      els.dlgCard.close();
    });
  }
  
  if (btnCancelCardDialog) {
    btnCancelCardDialog.addEventListener('click', () => {
      els.formCard.reset(); 
      delete els.formCard.dataset.listId; 
      els.dlgCard.close();
    });
  }
  
  els.formCard.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(els.formCard);
    const title = fd.get('title').trim();
    const description = (fd.get('description')||'').trim();
    const description_is_md = !!els.formCard.querySelector('[name="description_is_md"]')?.checked;
    const listId = parseInt(els.formCard.dataset.listId, 10);
    const submit = els.formCard.querySelector('button[type="submit"]');
    if(!title || !listId || submit.disabled) return;
    const fields = { ...assignmentChanges(els.cardAssignee), ...cardDateChanges(els.cardRequestedAt, els.cardDueAt) };
    const board = state.currentBoardId;
    submit.disabled = true;
    try {
      await api.createCardAdvanced(listId, { title, description, description_is_md, ...fields });
      els.formCard.reset();
      delete els.formCard.dataset.listId;
      els.dlgCard.close();
      if(state.currentBoardId === board) await renderBoard(board);
    } catch(err){
      alert(t('app.errors.cant_save',{msg: err.message}));
    } finally {
      submit.disabled = false;
    }
  });

  // Board rename/delete
  els.btnRenameBoard.addEventListener('click', async () => {
    if(!state.currentBoardId) return;
    const current = els.boardTitle.textContent.trim();
  const name = await inputDialog({ title:'Переименование доски', label:'Новое название', value: current });
    if(!name || name.trim() === current) return;
    try { await api.updateBoard(state.currentBoardId, name.trim()); els.boardTitle.title = els.boardTitle.textContent = name.trim(); await refreshBoards(); }
  catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось переименовать: ' + err.message)); }
  });
  els.btnDeleteBoard.addEventListener('click', async () => {
    if(!state.currentBoardId) return;
    const ok = await confirmDialog('Удалить текущую доску безвозвратно?');
    if(!ok) return;
    try { await api.deleteBoard(state.currentBoardId); await refreshBoards(); }
  catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить доску: ' + err.message)); }
  });

  // Board groups access dialog
  const btnBoardGroups = document.getElementById('btnBoardGroups');
  const dlgGroups = document.getElementById('dlgGroups');
  const groupsList = document.getElementById('groupsList');
  const formGroups = document.getElementById('formGroups');
  if(btnBoardGroups && dlgGroups && groupsList){
    btnBoardGroups.addEventListener('click', async () => {
      if(!state.currentBoardId) return;
      // Only board owner may manage access
      const board = state.boards.find(b => b.id === state.currentBoardId);
      if(!(state.user && board && board.created_by && state.user.id === board.created_by)){
  alert(typeof t==='function'? t('app.errors.failed') : 'Только владелец доски может управлять доступом.');
        return;
      }
      groupsList.innerHTML = (typeof t==='function'? t('profile.loading') : 'Загрузка...'); dlgGroups.returnValue=''; dlgGroups.showModal();
      try {
        const [mine, current] = await Promise.all([api.myGroups(), api.boardGroups(state.currentBoardId)]);
        const currentSet = new Set((current||[]).map(g=>g.id));
        groupsList.innerHTML = '';
        if(!mine || mine.length===0){
          groupsList.textContent = (typeof t==='function'? t('app.dialogs.groups.empty') : 'Вы не состоите ни в одной группе.');
        } else {
          for(const g of mine){
            const id = `g_${g.id}`;
            const row = document.createElement('label'); row.className='group-row';
            row.innerHTML = `<input type="checkbox" id="${id}" data-gid="${g.id}"> <span>${escapeHTML(g.name)}</span>`;
            const cb = row.querySelector('input'); cb.checked = currentSet.has(g.id);
            groupsList.appendChild(row);
          }
        }
      } catch(err){ groupsList.textContent = (typeof t==='function'? t('app.dialogs.groups.error') : 'Ошибка загрузки групп') + ': ' + err.message; }
    });
    dlgGroups.addEventListener('close', async () => {
      if(dlgGroups.returnValue !== 'ok') return;
      if(!state.currentBoardId) return;
      try {
        const [mine, current] = await Promise.all([api.myGroups(), api.boardGroups(state.currentBoardId)]);
        const currentSet = new Set((current||[]).map(g=>g.id));
        const rows = [...groupsList.querySelectorAll('input[type="checkbox"][data-gid]')];
        for(const cb of rows){
          const gid = parseInt(cb.dataset.gid, 10);
          const should = cb.checked; const has = currentSet.has(gid);
          if(should && !has){ try { await api.addBoardGroup(state.currentBoardId, gid); } catch(err){ console.warn('add group failed', err.message); } }
          if(!should && has){ try { await api.removeBoardGroup(state.currentBoardId, gid); } catch(err){ console.warn('remove group failed', err.message); } }
        }
      } catch(err){ console.warn('sync groups failed:', err.message); }
    });
    const cancelBtn = formGroups?.querySelector('button[value="cancel"][type="button"]');
    if(cancelBtn){ cancelBtn.addEventListener('click', () => { dlgGroups.close('cancel'); }); }
  }

  // Card view dialog
  const archiveDialog = el('archiveConfirm');
  let archiveTarget;
  el('archiveCard').addEventListener('click', () => {
    const card = state.currentCard;
    if(!card || !state.currentBoardId) return;
    archiveTarget = {id:card.id, boardId:state.currentBoardId};
    el('cardToArchive').textContent = card.title;
    el('archiveError').textContent = '';
    archiveDialog.showModal();
  });
  el('cancelCardArchive').onclick = () => archiveDialog.close();
  archiveDialog.addEventListener('cancel', event => {
    if(el('confirmCardArchive').disabled) event.preventDefault();
  });
  el('confirmCardArchive').onclick = async () => {
    if(!archiveTarget || el('confirmCardArchive').disabled) return;
    el('cancelCardArchive').disabled = el('confirmCardArchive').disabled = true;
    const {id, boardId} = archiveTarget;
    try{
      await fetchJSON('/api/cards/' + id + '/archive', {method:'POST',body:{board_id:boardId}});
      archiveDialog.close();
      els.dlgCardView.close();
      if(state.currentBoardId === boardId) await renderBoard(boardId);
      els.boardTitle.focus();
    }catch{
      el('archiveError').textContent = t('archive.actionError');
    }finally{
      el('cancelCardArchive').disabled = el('confirmCardArchive').disabled = false;
    }
  };
  el('activeCardHistory').addEventListener('toggle', () => {
    if(el('activeCardHistory').open && state.currentCard)
      window.cardHistory.show(el('historyActive'), state.currentCard.id);
    else window.cardHistory.clear(el('historyActive'));
  });
  els.dlgCardView.addEventListener('close', () => {
    if(new URLSearchParams(location.search).has('card')){
      history.replaceState(null, '', '/?board=' + state.currentBoardId);
    }
  });
  els.btnCloseCardView.addEventListener('click', () => els.dlgCardView.close());
  els.btnSaveCardView.addEventListener('click', async () => {
    const c = state.currentCard; if(!c) return;
    const payload = {};
    const title = els.cvTitle.value.trim(); if(title && title !== c.title) payload.title = title;
    const description = els.cvDescription.value.trim(); if(description !== c.description) payload.description = description;
  const isMdToggle = document.getElementById('cvMdToggle');
  if(isMdToggle){ const md = isMdToggle.getAttribute('aria-pressed') === 'true'; if(typeof c.description_is_md === 'boolean'){ if(md !== !!c.description_is_md) payload.description_is_md = md; } else { payload.description_is_md = md; } }
    if(els.btnSaveCardView.disabled) return;
    Object.assign(payload, assignmentChanges(els.cvAssignee), cardDateChanges(els.cvRequestedAt, els.cvDueAt));
    if(Object.keys(payload).length===0){ els.dlgCardView.close(); return; }
    els.btnSaveCardView.disabled = true;
    try {
      await api.updateCardFields(c.id, payload);
      if(state.currentCard === c) els.dlgCardView.close();
      renderBoard(state.currentBoardId);
    } catch(err){ alert(t('app.errors.cant_save',{msg: err.message})); }
    finally { els.btnSaveCardView.disabled = false; }
  });
  // Live preview on typing
  if(els.cvDescription){ els.cvDescription.addEventListener('input', () => { renderCvDescriptionPreview(state.currentCard||{}); }); }
  els.btnAddComment.addEventListener('click', async () => {
    const c = state.currentCard; if(!c) return;
    const body = els.cvCommentText.value.trim(); if(!body) return;
    try { await api.addComment(c.id, body); els.cvCommentText.value=''; await loadComments(c.id); }
  catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось добавить комментарий: ' + err.message)); }
  });

  // Color dialog interactions
  if(els.dlgColor){
    els.dlgColor.addEventListener('click', e => {
      const btn = e.target.closest('.swatch'); if(!btn) return;
      els.dlgColor.dataset.selected = btn.dataset.color || '';
      els.dlgColor.close('ok');
    });
    const clearBtn = els.formColor && els.formColor.querySelector('button[value="clear"]');
    if(clearBtn){ clearBtn.addEventListener('click', () => { els.dlgColor.dataset.selected = ''; els.dlgColor.close('ok'); }); }
  }

  bindAssigneePicker();

  // Custom date-time picker bindings
  const bindDtInput = (inputEl) => {
    if(!inputEl) return;
    inputEl.addEventListener('keydown', e => {
      if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); inputEl.click(); }
    });
    inputEl.addEventListener('click', async () => {
      if(els.dlgDateTime.open) return;
      const iso = await openDateTimePicker(inputEl.dataset.iso || '');
      if(iso !== undefined) setCardDate(inputEl, iso);
      if(inputEl.closest('dialog')?.open) inputEl.focus({preventScroll:true});
    });
  };
  [els.cardRequestedAt, els.cardDueAt, els.cvRequestedAt, els.cvDueAt].forEach(bindDtInput);
}


async function openGroupsPanel(){
  const dlg = document.getElementById('dlgGroupsPanel');
  const list = document.getElementById('groupsPanelList');
  
  if(!dlg || !list) return;
  dlg.returnValue=''; dlg.showModal();
  // close button
  const closeBtn = dlg.querySelector('button[value="cancel"]');
  if(closeBtn){ closeBtn.onclick = () => dlg.close('cancel'); }

  const renderMine = async () => {
    list.innerHTML = (typeof t==='function'? t('profile.loading') : 'Загрузка…');
    try {
      const mine = await api.myGroups();
      list.innerHTML = '';
      // Блок: создание своей группы
      const tools = document.createElement('div'); tools.className='admin-actions';
      tools.innerHTML = `<input id="gpNewGroupNameUser" placeholder="${(typeof t==='function'? t('app.groups_panel.name_placeholder') : 'Название группы')}"><button id="gpBtnCreateGroupUser" class="btn" type="button">${(typeof t==='function'? t('app.groups_panel.create') : 'Создать группу')}</button>`;
      list.appendChild(tools);
      const hint = document.createElement('div'); hint.className='muted'; hint.textContent = (typeof t==='function'? t('app.groups_panel.hint') : 'Создайте свои группы. Создатель — администратор.'); list.appendChild(hint);

      // Разделы: я админ и я участник
      const adminGroups = (mine||[]).filter(g => (g.role||0) >= 2);
      const memberGroups = (mine||[]).filter(g => (g.role||0) < 2);

      const section = (title) => { const h=document.createElement('h4'); h.textContent=title; list.appendChild(h); };
      section(typeof t==='function'? t('app.groups_panel.admin_title') : 'Мои группы (я админ)');
      if(adminGroups.length===0){ const d=document.createElement('div'); d.className='muted'; d.textContent=(typeof t==='function'? t('app.groups_panel.admin_empty') : 'Администратор ни в одной группе.'); list.appendChild(d); }
      for(const g of adminGroups){
        const row = document.createElement('div'); row.className='group-row';
        const usersLbl = (typeof t==='function'? t('app.groups_panel.users_btn') : 'Пользователи…');
        const delLbl = (typeof t==='function'? t('app.groups_panel.delete_btn') : 'Удалить');
        row.innerHTML = `<span><svg aria-hidden=\"true\" style=\"width:14px;height:14px;vertical-align:-2px;margin-right:6px\"><use href=\"#i-users\"></use></svg>${escapeHTML(g.name)}</span><div class=\"spacer\"></div><button class=\"btn\" data-act=\"users\" data-id=\"${g.id}\">${usersLbl}</button><button class=\"btn\" data-act=\"del\" data-id=\"${g.id}\">${delLbl}</button>`;
        list.appendChild(row);
      }
      section(typeof t==='function'? t('app.groups_panel.member_title') : 'Группы, в которых я состою');
      if(memberGroups.length===0){ const d=document.createElement('div'); d.className='muted'; d.textContent=(typeof t==='function'? t('app.groups_panel.member_empty') : 'Нет групп.'); list.appendChild(d); }
      for(const g of memberGroups){
        const row = document.createElement('div'); row.className='group-row';
        const leaveLbl = (typeof t==='function'? t('app.groups_panel.leave_btn') : 'Выйти');
        row.innerHTML = `<span><svg aria-hidden=\"true\" style=\"width:14px;height:14px;vertical-align:-2px;margin-right:6px\"><use href=\"#i-user\"></use></svg>${escapeHTML(g.name)}</span><div class=\"spacer\"></div><button class=\"btn\" data-act=\"leave\" data-id=\"${g.id}\">${leaveLbl}</button>`;
        list.appendChild(row);
      }
    } catch(err){ list.textContent = (typeof t==='function'? t('app.dialogs.members.status.error',{msg: err.message}) : ('Ошибка: ' + err.message)); }
  };


  const wireUserCreate = () => {
    const userNameEl = document.getElementById('gpNewGroupNameUser');
    const userBtn = document.getElementById('gpBtnCreateGroupUser');
    if(userBtn){
      userBtn.onclick = async () => {
        const name = (userNameEl.value||'').trim(); if(!name) return;
        try { await api.createMyGroup(name); userNameEl.value=''; await rerender(); }
  catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось создать группу: ' + err.message)); }
      };
    }
  };

  const rerender = async () => { await renderMine(); wireUserCreate(); };

  await rerender();

  // no global admin tools here

  list.onclick = async (e) => {
    const btn = e.target.closest('button'); if(!btn) return;
    const id = parseInt(btn.dataset.id,10);
    if(btn.dataset.act==='del'){
  const ok = await confirmDialog(typeof t==='function'? t('app.groups_panel.confirm_delete') : 'Удалить группу?'); if(!ok) return;
      try{
        // Если пользователь админ — удаление своей группы, иначе (если админ системы) — админский маршрут
        if(state.user && state.user.is_admin){ try { await api.adminDeleteGroup(id); } catch(e) { /* может не быть прав если это чужая группа */ } }
        await api.myDeleteGroup(id);
        await rerender();
  }catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить: '+err.message)); }
    }
    if(btn.dataset.act==='users'){
      // Открыть диалог управления участниками; если не админ системы — используем self-эндпоинты в обёртке
      openMembersDialogSelf(id);
    }
    if(btn.dataset.act==='leave'){
  const ok = await confirmDialog(typeof t==='function'? t('app.groups_panel.confirm_leave') : 'Покинуть эту группу?'); if(!ok) return;
      try { await api.myLeaveGroup(id); await rerender(); }
  catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось выйти из группы: ' + err.message)); }
    }
  };
}

function openMembersDialogSelf(groupId){
  const dlg = document.getElementById('dlgMembers'); const list = document.getElementById('membersList'); const inp = document.getElementById('userSearch'); const status = document.getElementById('membersStatus');
  if(!dlg) return;
  const cancelBtn = document.querySelector('#formMembers button[value="cancel"][type="button"]');
  if(cancelBtn){ cancelBtn.onclick = () => dlg.close('cancel'); }
  const renderMembers = async () => {
    list.innerHTML = (typeof t==='function'? t('profile.loading') : 'Загрузка...'); if(status) status.textContent='';
    try{
      const users = await api.myGroupUsers(groupId);
      list.innerHTML = '';
      for(const u of (users||[])){
        const row = document.createElement('div'); row.className='group-row';
  row.innerHTML = `<span>${escapeHTML(u.name || ('#'+u.id))}</span><div class=\"spacer\"></div><button class=\"btn\" data-act=\"rm\" data-id=\"${u.id}\">${(typeof t==='function'? t('app.dialogs.members.remove') : 'Убрать')}</button>`;
        list.appendChild(row);
      }
      if(status) status.textContent = (typeof t==='function'? t('app.dialogs.members.status.count',{n:(users||[]).length}) : (`Участников: ${(users||[]).length}`));
      if(list.innerHTML==='') list.textContent = (typeof t==='function'? t('app.dialogs.members.status.empty') : 'Пока пусто.');
    }catch(err){ list.textContent = (typeof t==='function'? t('app.dialogs.members.status.error',{msg: err.message}) : ('Ошибка: '+err.message)); }
  };
  const searchAndRender = async () => {
    const q = (inp.value||'').trim(); if(!q){ renderMembers(); return; }
    list.innerHTML = (typeof t==='function'? t('profile.loading') : 'Поиск...'); if(status) status.textContent='';
    try{
      // использовать self-поиск
      const params = new URLSearchParams({ q, limit: '20' });
      const users = await fetchJSON(`/api/groups/${groupId}/users/search?${params.toString()}`);
      const members = await api.myGroupUsers(groupId); const memberSet = new Set((members||[]).map(u=>u.id));
      list.innerHTML = '';
      for(const u of (users||[])){
        const isMember = memberSet.has(u.id);
        const row = document.createElement('div'); row.className='group-row';
  row.innerHTML = `<span>${escapeHTML(u.name || ('#'+u.id))}</span><div class=\"spacer\"></div>` + (isMember? `<button class=\"btn\" data-act=\"rm\" data-id=\"${u.id}\">${(typeof t==='function'? t('app.dialogs.members.remove') : 'Убрать')}</button>`: `<button class=\"btn\" data-act=\"add\" data-id=\"${u.id}\">${(typeof t==='function'? t('app.dialogs.members.add') : 'Добавить')}</button>`);
        list.appendChild(row);
      }
      if(status) status.textContent = (typeof t==='function'? t('app.dialogs.members.status.found',{n:(users||[]).length}) : (`Найдено: ${(users||[]).length}`));
      if(list.innerHTML==='') list.textContent = (typeof t==='function'? t('app.dialogs.members.status.not_found') : 'Ничего не найдено.');
    }catch(err){ list.textContent = (typeof t==='function'? t('app.dialogs.members.status.search_error',{msg: err.message}) : ('Ошибка поиска: '+err.message)); }
  };
  list.onclick = async (e) => {
    const btn = e.target.closest('button'); if(!btn) return; const uid = parseInt(btn.dataset.id,10);
  if(btn.dataset.act==='add'){ try{ await api.myAddUserToGroup(groupId, uid); await searchAndRender(); }catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось добавить: '+err.message)); } }
  if(btn.dataset.act==='rm'){ try{ await api.myRemoveUserFromGroup(groupId, uid); await searchAndRender(); }catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось убрать: '+err.message)); } }
  };
  // Debounced search
  let t; inp.oninput = () => { clearTimeout(t); t = setTimeout(searchAndRender, 250); };
  dlg.returnValue=''; dlg.showModal();
  renderMembers();
}

function openMembersDialog(groupId){
  const dlg = document.getElementById('dlgMembers'); const list = document.getElementById('membersList'); const inp = document.getElementById('userSearch'); const status = document.getElementById('membersStatus');
  if(!dlg) return;
  const cancelBtn = document.querySelector('#formMembers button[value="cancel"][type="button"]');
  if(cancelBtn){ cancelBtn.onclick = () => dlg.close('cancel'); }
  const renderMembers = async () => {
    list.innerHTML = (typeof t==='function'? t('profile.loading') : 'Загрузка...'); if(status) status.textContent='';
    try{
      const users = await api.adminGroupUsers(groupId);
      list.innerHTML = '';
      for(const u of (users||[])){
        const row = document.createElement('div'); row.className='group-row';
  row.innerHTML = `<span>${escapeHTML(u.name || ('#'+u.id))}</span><div class=\"spacer\"></div><button class=\"btn\" data-act=\"rm\" data-id=\"${u.id}\">${(typeof t==='function'? t('app.dialogs.members.remove') : 'Убрать')}</button>`;
        list.appendChild(row);
      }
      if(status) status.textContent = (typeof t==='function'? t('app.dialogs.members.status.count',{n:(users||[]).length}) : (`Участников: ${(users||[]).length}`));
      if(list.innerHTML==='') list.textContent = (typeof t==='function'? t('app.dialogs.members.status.empty') : 'Пока пусто.');
    }catch(err){ list.textContent = (typeof t==='function'? t('app.dialogs.members.status.error',{msg: err.message}) : ('Ошибка: '+err.message)); }
  };
  const searchAndRender = async () => {
    const q = (inp.value||'').trim(); if(!q){ renderMembers(); return; }
    list.innerHTML = (typeof t==='function'? t('profile.loading') : 'Поиск...'); if(status) status.textContent='';
    try{
      const users = await api.adminListUsers(q, 20);
      const members = await api.adminGroupUsers(groupId); const memberSet = new Set((members||[]).map(u=>u.id));
      list.innerHTML = '';
      for(const u of (users||[])){
        const isMember = memberSet.has(u.id);
        const row = document.createElement('div'); row.className='group-row';
  row.innerHTML = `<span>${escapeHTML(u.name || ('#'+u.id))}</span><div class=\"spacer\"></div>` + (isMember? `<button class=\"btn\" data-act=\"rm\" data-id=\"${u.id}\">${(typeof t==='function'? t('app.dialogs.members.remove') : 'Убрать')}</button>`: `<button class=\"btn\" data-act=\"add\" data-id=\"${u.id}\">${(typeof t==='function'? t('app.dialogs.members.add') : 'Добавить')}</button>`);
        list.appendChild(row);
      }
      if(status) status.textContent = (typeof t==='function'? t('app.dialogs.members.status.found',{n:(users||[]).length}) : (`Найдено: ${(users||[]).length}`));
      if(list.innerHTML==='') list.textContent = (typeof t==='function'? t('app.dialogs.members.status.not_found') : 'Ничего не найдено.');
    }catch(err){ list.textContent = (typeof t==='function'? t('app.dialogs.members.status.search_error',{msg: err.message}) : ('Ошибка поиска: '+err.message)); }
  };
  list.onclick = async (e) => {
    const btn = e.target.closest('button'); if(!btn) return; const uid = parseInt(btn.dataset.id,10);
  if(btn.dataset.act==='add'){ try{ await api.adminAddUserToGroup(groupId, uid); await searchAndRender(); }catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось добавить: '+err.message)); } }
  if(btn.dataset.act==='rm'){ try{ await api.adminRemoveUserFromGroup(groupId, uid); await searchAndRender(); }catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось убрать: '+err.message)); } }
  };
  // Debounced search
  let t; inp.oninput = () => { clearTimeout(t); t = setTimeout(searchAndRender, 250); };
  dlg.returnValue=''; dlg.showModal();
  renderMembers();
}

function updateUserBar(){
  // Toggle admin visibility in the new user menu
  const btnAdmin = document.getElementById('btnAdmin');
  if(btnAdmin) { btnAdmin.style.display = (state.user && state.user.is_admin) ? 'block' : 'none'; }
  // Update avatar letter in topbar
  const avEl = document.querySelector('.topbar .avatar');
  if(avEl){
    const src = (state.user && (state.user.name || state.user.email)) || '';
    const letter = (src.trim().charAt(0).toUpperCase() || 'U');
    avEl.textContent = letter;
  }
}

// ---- Context menu ----
let ctxMenuEl;
function setupContextMenu(){
  // Create menu element once
  ctxMenuEl = document.createElement('div');
  ctxMenuEl.className = 'ctx-menu';
  ctxMenuEl.style.display = 'none';
  document.body.appendChild(ctxMenuEl);

  const hide = () => { ctxMenuEl.style.display = 'none'; ctxMenuEl.innerHTML = ''; };
  document.addEventListener('click', hide);
  window.addEventListener('resize', hide);
  window.addEventListener('scroll', hide, true);
  document.addEventListener('keydown', (e) => { if(e.key === 'Escape') hide(); });
  // Keyboard navigation inside menu
  ctxMenuEl.addEventListener('keydown', (e) => {
    const items = [...ctxMenuEl.querySelectorAll('li:not(.disabled):not(.sep)')];
    if(items.length === 0) return;
    const active = document.activeElement && document.activeElement.closest('.ctx-menu li');
    let idx = items.indexOf(active);
    if(e.key === 'ArrowDown'){
      e.preventDefault();
      idx = (idx + 1) % items.length; items[idx].focus();
    } else if(e.key === 'ArrowUp'){
      e.preventDefault();
      idx = (idx - 1 + items.length) % items.length; items[idx].focus();
    } else if(e.key === 'Home'){
      e.preventDefault(); items[0].focus();
    } else if(e.key === 'End'){
      e.preventDefault(); items[items.length - 1].focus();
    } else if(e.key === 'Enter' || e.key === ' '){
      e.preventDefault(); if(active){ active.click(); }
    }
  });

  document.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    // Build items based on target
    const items = await buildContextMenuItems(e);
    if(!items || items.length === 0){ hide(); return; }
    renderContextMenu(items, e.clientX, e.clientY);
  });
}

function renderContextMenu(items, x, y){
  ctxMenuEl.innerHTML = '';
  const ul = document.createElement('ul');
  ul.setAttribute('role', 'menu');
  for(const it of items){
    if(it.type === 'separator' || it.label === '---'){
      const hr = document.createElement('li'); hr.className = 'sep'; ul.appendChild(hr); continue;
    }
    const li = document.createElement('li');
    li.textContent = it.label;
    li.setAttribute('role', 'menuitem');
    if(it.danger) li.classList.add('danger');
    if(it.disabled){ li.classList.add('disabled'); }
    else if(typeof it.action === 'function'){
      li.addEventListener('click', () => { it.action(); ctxMenuEl.style.display='none'; });
    }
    if(!it.disabled){ li.tabIndex = 0; }
    ul.appendChild(li);
  }
  ctxMenuEl.appendChild(ul);
  ctxMenuEl.style.display = 'block';
  // position with viewport bounds consideration
  const rect = ctxMenuEl.getBoundingClientRect();
  let left = x, top = y;
  if(left + rect.width > window.innerWidth) left = Math.max(4, window.innerWidth - rect.width - 4);
  if(top + rect.height > window.innerHeight) top = Math.max(4, window.innerHeight - rect.height - 4);
  ctxMenuEl.style.left = left + 'px';
  ctxMenuEl.style.top = top + 'px';
  // focus first actionable item
  const first = ctxMenuEl.querySelector('li[role="menuitem"]:not(.disabled):not(.sep)');
  if(first) first.focus();
}

async function buildContextMenuItems(e){
  const targetCard = e.target.closest('.card');
  if(targetCard){
    const id = parseInt(targetCard.dataset.id, 10);
    const listId = parseInt(targetCard.closest('.cards')?.dataset.listId || '0', 10);
    const c = (state.cards.get(listId) || []).find(x => x.id === id);
    return [
      { label: (typeof t==='function'? t('app.ctx.open_edit') : 'Открыть/Редактировать'), action: () => openCard(c) },
      { label: (typeof t==='function'? t('app.ctx.duplicate_card') : 'Дубликат карточки'), action: async () => { await duplicateCard(id, listId); } },
      { label: (typeof t==='function'? t('app.ctx.move') : 'Переместить…'), action: async () => { await moveCardPrompt(id, listId); } },
      { label: (typeof t==='function'? t('app.ctx.share') : 'Поделиться'), action: async () => { await shareCard(c); } },
      { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), action: async () => {
          const color = await pickColor(c?.color || ''); if(color === undefined) return;
          try { await api.updateCardFields(id, { color: color || '' }); if(c){ c.color = color || ''; const el = document.querySelector(`.card[data-id="${id}"]`); if(el){ if(c.color) el.style.setProperty('--clr', c.color); else el.style.removeProperty('--clr'); } } }
          catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось сохранить цвет карточки: ' + err.message)); }
        } },
      { label: '---' },
      { label: (typeof t==='function'? t('app.ctx.delete_card') : 'Удалить карточку'), danger: true, action: async () => {
          const ok = await confirmDialog('Удалить карточку безвозвратно?'); if(!ok) return;
          try { await api.deleteCard(id); const el = document.querySelector(`.card[data-id="${id}"]`); if(el) el.remove(); const arr = state.cards.get(listId) || []; state.cards.set(listId, arr.filter(x=>x.id!==id)); }
          catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить карточку: ' + err.message)); }
        } },
    ];
  }

  const targetList = e.target.closest('section.list');
  if(targetList){
    const listId = parseInt(targetList.dataset.id, 10);
    const l = state.lists.find(x => x.id === listId);
    return [
      { label: (typeof t==='function'? t('app.ctx.add_card') : 'Добавить карточку'), action: () => { openNewCard(listId); } },
    { label: (typeof t==='function'? t('app.ctx.rename_list') : 'Переименовать список'), action: async () => {
      const current = l?.title || targetList.querySelector('h3')?.textContent?.trim() || '';
      const name = await inputDialog({ title:'Переименование списка', label:'Новое название', value: current }); if(!name || !name.trim() || name.trim() === current) return;
          try { await api.updateList(listId, { title: name.trim() }); if(l){ l.title = name.trim(); } const h3 = targetList.querySelector('h3'); if(h3) h3.textContent = name.trim(); }
          catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось переименовать: ' + err.message)); }
        } },
  { label: (typeof t==='function'? t('app.ctx.duplicate_list') : 'Дубликат списка'), action: async () => { await duplicateList(listId); } },
  { label: (typeof t==='function'? t('app.ctx.move') : 'Переместить…'), action: async () => { await moveListPrompt(listId); } },
      { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), action: async () => {
          const color = await pickColor(l?.color || ''); if(color === undefined) return;
          try { await api.updateList(listId, { color: color || '' }); if(l){ l.color = color || ''; } if(color) targetList.style.setProperty('--clr', color); else targetList.style.removeProperty('--clr'); }
          catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось сохранить цвет списка: ' + err.message)); }
        } },
      { label: '---' },
      { label: (typeof t==='function'? t('app.ctx.delete_list') : 'Удалить список'), danger: true, action: async () => {
          const ok = await confirmDialog('Удалить список и его карточки?'); if(!ok) return;
          try { await api.deleteList(listId); state.lists = state.lists.filter(x => x.id !== listId); state.cards.delete(listId); targetList.remove(); }
          catch(err){ alert(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить список: ' + err.message)); }
        } },
    ];
  }

  const targetBoardLi = e.target.closest('#boards li');
  if(targetBoardLi){
    const boardId = parseInt(targetBoardLi.dataset.id, 10);
    const b = state.boards.find(x => x.id === boardId);
    const isOwner = !!(state.user && b && b.created_by && state.user.id === b.created_by);
    return [
      { label: (typeof t==='function'? t('app.ctx.open_board') : 'Открыть доску'), action: () => openBoard(boardId) },
    { label: (typeof t==='function'? t('app.ctx.rename_board') : 'Переименовать доску'), disabled: !isOwner, action: async () => {
      const current = b?.title || targetBoardLi.querySelector('.t')?.textContent?.trim() || '';
      const name = await inputDialog({ title:'Переименование доски', label:'Новое название', value: current }); if(!name || !name.trim() || name.trim() === current) return;
          try { await api.updateBoard(boardId, name.trim()); if(b){ b.title = name.trim(); } const t = targetBoardLi.querySelector('.t'); if(t) t.textContent = name.trim(); await refreshBoards(); }
          catch(err){ alert('Не удалось переименовать: ' + err.message); }
        } },
      { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), disabled: !isOwner, action: async () => {
          const color = await pickColor(b?.color || ''); if(color === undefined) return;
          try { await api.setBoardColor(boardId, color || ''); if(b){ b.color = color || ''; } if(color) targetBoardLi.style.setProperty('--clr', color); else targetBoardLi.style.removeProperty('--clr'); }
          catch(err){ alert('Не удалось сохранить цвет доски: ' + err.message); }
        } },
      { label: '---' },
      { label: (typeof t==='function'? t('app.ctx.delete_board') : 'Удалить доску'), danger: true, disabled: !isOwner, action: async () => {
          const ok = await confirmDialog('Удалить доску безвозвратно?'); if(!ok) return;
          try { await api.deleteBoard(boardId); await refreshBoards(); if(state.currentBoardId === boardId){ state.currentBoardId = null; els.boardTitle.textContent=''; els.lists.innerHTML=''; }
          } catch(err){ alert('Не удалось удалить доску: ' + err.message); }
        } },
    ];
  }

  // Containers / empty areas
  if(e.target.closest('#boards')){
    return [
  { label: (typeof t==='function'? t('app.ctx.new_board') : 'Новая доска'), action: () => { els.formBoard.reset(); els.dlgBoard.returnValue=''; els.dlgBoard.showModal(); } },
    ];
  }
  if(e.target.closest('#boardHeader') || e.target.closest('.main')){
    const boardId = state.currentBoardId;
    const b = state.boards.find(x => x.id === boardId);
    const base = [];
    if(boardId){
      const isOwner = !!(state.user && b && b.created_by && state.user.id === b.created_by);
      base.push(
        { label: (typeof t==='function'? t('app.ctx.new_list') : 'Новый список'), action: () => { if(!state.currentBoardId) return; els.formList.reset(); els.dlgList.returnValue=''; els.dlgList.showModal(); } },
    { label: (typeof t==='function'? t('app.ctx.rename_board') : 'Переименовать доску'), disabled: !isOwner, action: async () => {
      const current = els.boardTitle.textContent.trim();
      const name = await inputDialog({ title:'Переименование доски', label:'Новое название', value: current }); if(!name || !name.trim() || name.trim() === current) return;
            try { await api.updateBoard(boardId, name.trim()); els.boardTitle.title = els.boardTitle.textContent = name.trim(); await refreshBoards(); }
            catch(err){ alert('Не удалось переименовать: ' + err.message); }
          } },
        { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), disabled: !isOwner, action: async () => {
            const color = await pickColor(b?.color || ''); if(color === undefined) return;
            try { await api.setBoardColor(boardId, color || ''); if(b){ b.color = color || ''; } await refreshBoards(); }
            catch(err){ alert('Не удалось сохранить цвет доски: ' + err.message); }
          } },
        { label: '---' },
        { label: (typeof t==='function'? t('app.ctx.delete_board') : 'Удалить доску'), danger: true, disabled: !isOwner, action: async () => {
            const ok = await confirmDialog('Удалить текущую доску безвозвратно?'); if(!ok) return;
            try { await api.deleteBoard(boardId); await refreshBoards(); }
            catch(err){ alert('Не удалось удалить доску: ' + err.message); }
          } },
      );
    } else {
      base.push({ label: (typeof t==='function'? t('app.ctx.new_board') : 'Новая доска'), action: () => { els.formBoard.reset(); els.dlgBoard.returnValue=''; els.dlgBoard.showModal(); } });
    }
    return base;
  }

  const cardsContainer = e.target.closest('.cards');
  if(cardsContainer){
    const listId = parseInt(cardsContainer.dataset.listId || '0', 10);
  return [ { label: (typeof t==='function'? t('app.ctx.add_card') : 'Добавить карточку'), action: () => { openNewCard(listId); } } ];
  }

  // Fallback: generic new board
  return [ { label: (typeof t==='function'? t('app.ctx.new_board') : 'Новая доска'), action: () => { els.formBoard.reset(); els.dlgBoard.returnValue=''; els.dlgBoard.showModal(); } } ];
}

// Duplicate a card (title, description, due_at, color).
// If targetListId is omitted, duplicate into the same list.
async function duplicateCard(cardId, sourceListId, targetListId){
  const srcArr = state.cards.get(sourceListId) || [];
  const src = srcArr.find(x => x.id === cardId);
  if(!src) return;
  const destListId = (targetListId ?? sourceListId);
  try {
    const created = await api.createCardAdvanced(destListId, {
      title: src.title || '',
      description: src.description || '',
      description_is_md: !!src.description_is_md
    });
    const payload = {};
    if(src.due_at) payload.due_at = src.due_at;
    if(src.color) payload.color = src.color;
    if(Object.keys(payload).length){
      try { await api.updateCardFields(created.id, payload); Object.assign(created, payload); } catch{}
    }
    // Сначала обновим state, чтобы обработчик SSE card.created не добавил дубликат
    const destArr = state.cards.get(destListId) || [];
    if(!destArr.some(x => x.id === created.id)){
      destArr.push(created); state.cards.set(destListId, destArr);
    }
    const cardsEl = document.querySelector(`.cards[data-list-id="${destListId}"]`);
    if(cardsEl){ renderListCardsTree(cardsEl, destListId); }
  } catch(err){ alert('Не удалось дублировать карточку: ' + err.message); }
}

// Duplicate a list (title, color) and copy its cards
async function duplicateList(listId){
  const l = state.lists.find(x => x.id === listId); if(!l) return;
  const title = (l.title || '') + ' (копия)';
  try {
    state.duplicationInProgress = true;
    const nl = await api.createList(state.currentBoardId, title);
    if(l.color){ try { await api.updateList(nl.id, { color: l.color }); nl.color = l.color; } catch{} }
    // Если список уже добавлен через SSE, повторно не добавляем
    let targetList = state.lists.find(x => x.id === nl.id);
    if(!targetList){
      targetList = nl;
      state.lists.push(nl);
      if(!state.cards.has(nl.id)) state.cards.set(nl.id, []);
      if(!els.lists.querySelector(`section.list[data-id='${nl.id}']`)){
        const col = buildListColumn(nl); els.lists.appendChild(col);
      }
    } else {
      // Убедимся, что колонка присутствует
      if(!els.lists.querySelector(`section.list[data-id='${nl.id}']`)){
        const col = buildListColumn(targetList); els.lists.appendChild(col);
      }
      if(l.color){
        const col = els.lists.querySelector(`section.list[data-id='${nl.id}']`);
        if(col){ if(targetList.color) col.style.setProperty('--clr', targetList.color); else col.style.removeProperty('--clr'); }
      }
    }
    // Copy cards sequentially
    const cards = state.cards.get(listId) || [];
    for(const c of cards){ try { await duplicateCard(c.id, listId, nl.id); } catch{} }
  } catch(err){ alert('Не удалось дублировать список: ' + err.message); }
  finally { state.duplicationInProgress = false; }
}

// Prompt-driven card move to another list within current board (to end)
async function moveCardPrompt(cardId, currentListId){
  const lists = state.lists || []; if(!lists.length) return;
  const idx = await selectDialog({ title:'Переместить карточку', label:'Список назначения', options: lists.map((l,i)=>({value: String(i), label: l.title})) });
  if(idx === undefined || idx === null) return;
  const target = lists[parseInt(idx,10)]; if(!target) return;
  await moveDroppedCard(cardId, target.id, 0, null);
}

// Prompt-driven list move to another board (to end)
async function moveListPrompt(listId){
  const boards = state.boards || []; if(!boards.length) return;
  const idx = await selectDialog({ title:'Переместить список', label:'Доска назначения', options: boards.map((b,i)=>({value: String(i), label: b.title + (b.id===state.currentBoardId?' (текущая)':'' )})) });
  if(idx === undefined || idx === null) return;
  const target = boards[parseInt(idx,10)]; if(!target) return;
  try { await api.moveList(listId, 1<<30, target.id); renderBoard(state.currentBoardId); }
  catch(err){ alert('Не удалось переместить список: ' + err.message); }
}

// App-level dialogs
function inputDialog({ title, label, value }){
  return new Promise((resolve) => {
    els.inputTitle.textContent = title || 'Ввод';
    els.inputLabel.textContent = label || 'Значение';
    els.inputValue.value = value || '';
    const onClose = () => {
      els.dlgInput.removeEventListener('close', onClose);
      const rv = els.dlgInput.returnValue;
      if(rv !== 'ok'){ resolve(undefined); return; }
      resolve(els.inputValue.value);
    };
    els.dlgInput.addEventListener('close', onClose);
    const cancelBtn = els.formInput.querySelector('button[value="cancel"][type="button"]');
    if(cancelBtn){ cancelBtn.onclick = () => { els.dlgInput.close('cancel'); }; }
    els.dlgInput.returnValue=''; els.dlgInput.showModal();
    setTimeout(()=>{ els.inputValue.focus(); els.inputValue.select(); }, 0);
  });
}

function selectDialog({ title, label, options }){
  return new Promise((resolve) => {
    els.selectTitle.textContent = title || 'Выбор';
    els.selectLabel.textContent = label || 'Выберите';
    els.selectControl.innerHTML = '';
    for(const opt of (options||[])){
      const o = document.createElement('option'); o.value = String(opt.value); o.textContent = String(opt.label); els.selectControl.appendChild(o);
    }
    const onClose = () => {
      els.dlgSelect.removeEventListener('close', onClose);
      const rv = els.dlgSelect.returnValue;
      if(rv !== 'ok'){ resolve(undefined); return; }
      resolve(els.selectControl.value);
    };
    els.dlgSelect.addEventListener('close', onClose);
    const cancelBtn = els.formSelect.querySelector('button[value="cancel"][type="button"]');
    if(cancelBtn){ cancelBtn.onclick = () => { els.dlgSelect.close('cancel'); }; }
    els.dlgSelect.returnValue=''; els.dlgSelect.showModal();
    setTimeout(()=>{ els.selectControl.focus(); }, 0);
  });
}

// Color picker helper: returns string (e.g., #3b82f6), '' for none, or undefined if canceled
function pickColor(current){
  return new Promise((resolve) => {
    if(!els.dlgColor){ resolve(undefined); return; }
  if('selected' in els.dlgColor.dataset){ delete els.dlgColor.dataset.selected; }
    if(els.colorCustom){ els.colorCustom.value = (current && /^#([0-9a-f]{6})$/i.test(current)) ? current : '#3b82f6'; }
    const onClose = () => {
      els.dlgColor.removeEventListener('close', onClose);
      const rv = els.dlgColor.returnValue;
      if(rv !== 'ok'){ resolve(undefined); return; }
      const sel = els.dlgColor.dataset.selected;
      if(sel !== undefined){ resolve(sel); return; }
      // If no swatch was clicked, use custom input value
      resolve(els.colorCustom ? els.colorCustom.value : '');
    };
    els.dlgColor.addEventListener('close', onClose);
    els.dlgColor.returnValue = '';
    els.dlgColor.showModal();
  });
}

function updateBoardHeaderActions(){
  const enabled = !!state.currentBoardId;
  el('emptyBoard').hidden = enabled;
  el('boardHeader').hidden = !enabled;
  for(const [id,route] of [['btnAnalytics','analytics'],['btnArchive','archive']]){
    if(enabled) el(id).href = '/web/' + route + '.html?board=' + state.currentBoardId;
    else el(id).removeAttribute('href');
  }
  const btns = [document.getElementById('btnBoardGroups'), els.btnRenameBoard, els.btnDeleteBoard, els.btnNewList];
  const board = state.boards.find(b => b.id === state.currentBoardId) || null;
  const isOwner = !!(state.user && board && board.created_by && state.user.id === board.created_by);
  for(const b of btns){ if(!b) continue; b.disabled = !enabled || (!isOwner && (b.id==='btnBoardGroups' || b===els.btnRenameBoard || b===els.btnDeleteBoard)); }
}

function renderBoardsList(){
  els.boards.innerHTML = '';
  const q = (state.searchQuery||'').toLowerCase();
  const list = (state.boards||[]).filter(b => !q || (b.title||'').toLowerCase().includes(q));
  const notice = el('boardNotice');
  notice.hidden = list.length > 0;
  notice.textContent = list.length ? '' : window.t ? t(q ? 'app.sidebar.no_match' : 'app.sidebar.empty') : 'Доски не найдены';
  for(const b of list){
    const li = document.createElement('li');
    li.dataset.id = b.id;
    const isOwner = !!(state.user && b.created_by && state.user.id === b.created_by);
    const iconId = (!isOwner && b.via_group) ? '#i-users' : '#i-board';
  const dragTitle = (typeof t==='function'? t('app.sidebar.drag_board') : 'Перетащить доску');
  const colorTitle = (typeof t==='function'? t('app.sidebar.color') : 'Цвет');
  li.innerHTML = `<span class="drag-handle" title="${dragTitle}"><svg aria-hidden="true"><use href="#i-grip"></use></svg></span><span class="ico"><svg aria-hidden="true"><use href="${iconId}"></use></svg></span><button type="button" class="t" title="${escapeHTML(b.title)}">${escapeHTML(b.title)}</button><button class="btn icon btn-color" title="${colorTitle}" aria-label="${colorTitle}"><svg aria-hidden="true"><use href="#i-palette"></use></svg></button>`;
    li.addEventListener('click', () => {
      closeBoardPicker();
      openBoard(b.id);
    });
    if(b.color){ li.style.setProperty('--clr', b.color); }
    const colorBtn = li.querySelector('.btn-color');
    if(colorBtn){
      colorBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if(!(state.user && b.created_by && state.user.id === b.created_by)) return;
        const color = await pickColor(b.color || ''); if(color === undefined) return;
        try { await api.setBoardColor(b.id, color || ''); b.color = color || ''; if(b.color) li.style.setProperty('--clr', b.color); else li.style.removeProperty('--clr'); }
        catch(err){ alert('Не удалось сохранить цвет: ' + err.message); }
      });
      if(!(state.user && b.created_by && state.user.id === b.created_by)){
        colorBtn.disabled = true;
      }
    }
    if(b.id === state.currentBoardId){
      li.classList.add('active');
      li.querySelector('.t').setAttribute('aria-current', 'true');
    }
    els.boards.appendChild(li);
  }
  enableBoardsDnD();
  updateBoardHeaderActions();
}

async function refreshBoards(preferredBoard){
  // Определяем область на основе переключателей
  const mineOn = (document.getElementById('scopeMine')?.getAttribute('aria-pressed')==='true');
  const groupsOn = (document.getElementById('scopeGroups')?.getAttribute('aria-pressed')==='true');
  const scope = mineOn && groupsOn ? 'all' : mineOn ? 'mine' : groupsOn ? 'groups' : 'mine';
  let data;
  try { data = await api.getBoards(scope); }
  catch(err){
    console.warn('getBoards failed:', err.message);
    el('boardNotice').hidden = false;
    el('boardNotice').textContent = t('app.board.load_error');
    if(!state.currentBoardId) applySidebarState(false);
    return;
  }
  state.boards = Array.isArray(data) ? data : (data && Array.isArray(data.boards) ? data.boards : []);
  renderBoardsList();
  // Ensure selection exists
  const ids = new Set((state.boards||[]).map(b=>b.id));
  if(!state.currentBoardId || !ids.has(state.currentBoardId)){
    if(state.boards && state.boards.length){ await openBoard(ids.has(preferredBoard) ? preferredBoard : state.boards[0].id); }
    else {
      state.currentBoardId = null; els.boardTitle.title = els.boardTitle.textContent = ''; els.lists.innerHTML = '';
      if(sse){ sse.close(); sse = null; }
      updateBoardHeaderActions();
    }
  }
}

async function openBoard(id){
  if(state.currentBoardId !== id){
    els.lists.replaceChildren();
    els.boardTitle.removeAttribute('title');
  }
  state.currentBoardId = id;
  updateBoardHeaderActions();
  for(const li of els.boards.children){
    const active = Number(li.dataset.id) === id;
    li.classList.toggle('active', active);
    li.querySelector('.t').setAttribute('aria-current', String(active));
  }
  await renderBoard(id);
}

let sse;
let boardRequest = 0;
const pendingCardMoves = new Map(); // card ID -> board ID
async function renderBoard(id, { preserveOnError = false } = {}){
  // A PATCH or an unrelated SSE can request a snapshot before /move commits.
  // Keep the optimistic order until the last write settles, then read once.
  if(!els.lists.childElementCount) els.boardTitle.textContent = typeof t === 'function' ? t('app.board.loading') : 'Загрузка...';
  if([...pendingCardMoves.values()].includes(id)) return;
  const request = ++boardRequest;
  const stale = () => state.currentBoardId !== id || request !== boardRequest;
  try {
    const full = await api.getBoardFull(id);
    if(stale()) return;
    // Preload board members for assignee select and card badges
    try {
      const members = await api.boardMembers(full.board.id);
      if(!stale()) state.boardMembers.set(full.board.id, members||[]);
    } catch(e){ console.warn('board members load failed', e.message); }
    if(stale()) return;
    els.boardTitle.title = els.boardTitle.textContent = full.board.title;
    state.lists = full.lists || []; state.cards.clear();
    for(const l of state.lists){ state.cards.set(l.id, (full.cards && full.cards[l.id]) || []); }
    renderLists();
    // SSE subscribe
    if(sse) { sse.close(); sse = null; }
    sse = new EventSource(`/api/boards/${id}/events`);
    sse.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch{} };
  } catch(err){ if(stale() || preserveOnError) return; els.boardTitle.textContent = (typeof t==='function'? t('app.board.load_error') : 'Ошибка загрузки'); alert((typeof t==='function'? (t('app.errors.failed')+': ') : 'Ошибка: ') + err.message); }
}

function onEvent(ev){
  if(!ev || ev.board_id !== state.currentBoardId) return;
  switch(ev.type){
    case 'list.created': {
      const l = ev.payload; if(!l) return;
      if(!state.lists.some(x => x.id === l.id)){
        state.lists.push(l); state.cards.set(l.id, []);
        els.lists.appendChild(buildListColumn(l));
      }
      break;
    }
    case 'list.updated': {
      const id = ev.payload?.id; if(!id) return;
      // Во время дублирования избегаем полной перерисовки, чтобы не потерять локальные вставки
      if(!state.duplicationInProgress){ renderBoard(state.currentBoardId); }
      break;
    }
    case 'list.moved': {
      const id = ev.payload?.id; if(!id) return;
      // Плавная локальная перестановка колонки без полной перерисовки
      const listsContainer = els.lists;
      const cols = [...listsContainer.querySelectorAll('.list')];
      const target = cols.find(x => +x.dataset.id === id);
      if(!target) { renderBoard(state.currentBoardId); break; }
      // Получим текущий порядок из DOM как эталон и оставим его; серверный порядок придёт позднее через /full при следующей загрузке.
      // Здесь переставим элемент на позицию new_index, если прислан.
      const idx = ev.payload?.new_index;
      if(typeof idx === 'number'){
        const siblings = cols.filter(x => x !== target);
        const beforeEl = idx >= siblings.length ? null : siblings[idx];
        if(beforeEl){ listsContainer.insertBefore(target, beforeEl); } else { listsContainer.appendChild(target); }
      }
      break;
    }
    case 'board.moved': {
      // Обновить порядок в сайдбаре без полной перезагрузки
      const id = ev.payload?.id; if(!id) return;
      const li = [...els.boards.children].find(x => +x.dataset.id === id); if(!li) return;
      const idx = ev.payload?.new_index;
      if(typeof idx === 'number'){
        const siblings = [...els.boards.children].filter(x => x !== li);
        const beforeEl = idx >= siblings.length ? null : siblings[idx];
        if(beforeEl){ els.boards.insertBefore(li, beforeEl); } else { els.boards.appendChild(li); }
      }
      break;
    }
    case 'list.deleted': {
      const id = ev.payload?.id; if(!id) return;
      state.lists = state.lists.filter(x => x.id !== id); state.cards.delete(id);
      const col = els.lists.querySelector(`section.list[data-id='${id}']`); if(col) col.remove();
      break;
    }
    case 'card.created': {
      const c = ev.payload; if(!c) return;
      if(!state.cards.has(c.list_id)) state.cards.set(c.list_id, []);
      const arr = state.cards.get(c.list_id);
      if(!arr.some(x => x.id === c.id)){
        arr.push(c);
        const cardsEl = document.querySelector(`.cards[data-list-id="${c.list_id}"]`);
        if(cardsEl) renderListCardsTree(cardsEl, c.list_id);
      }
      break;
    }
    case 'card.updated':
    case 'card.assignee_changed':
    case 'card.moved': {
      const c = ev.payload; if(c && typeof c.list_id==='number'){
        const cardsEl = document.querySelector(`.cards[data-list-id="${c.list_id}"]`);
        if(cardsEl) renderListCardsTree(cardsEl, c.list_id);
        else renderBoard(state.currentBoardId);
      } else if(!state.duplicationInProgress){ renderBoard(state.currentBoardId); }
      break;
    }
    case 'comment.created': {
      if(!state.duplicationInProgress){ renderBoard(state.currentBoardId); }
      break;
    }
    case 'board.updated': {
      refreshBoards();
      break;
    }
  }
}

function buildListColumn(l){
  const col = document.createElement('section'); col.className='list'; col.dataset.id = l.id;
  col.innerHTML = `
    <header>
  <span class="drag-handle" title="${(typeof t==='function'? t('app.sidebar.drag_list') : 'Перетащить список')}" aria-label="${(typeof t==='function'? t('app.sidebar.drag_list') : 'Перетащить список')}">
        <svg aria-hidden="true"><use href="#i-grip"></use></svg>
      </span>
      <h3 contenteditable="true" spellcheck="false">${escapeHTML(l.title)}</h3>
      <div class="spacer"></div>
  <button class="btn icon btn-color" title="${(typeof t==='function'? t('app.ctx.color') : 'Цвет…')}" aria-label="${(typeof t==='function'? t('app.ctx.color') : 'Цвет…')}"><svg aria-hidden="true"><use href="#i-palette"></use></svg></button>
  <button class="btn icon btn-del-list" title="${(typeof t==='function'? t('app.ctx.delete_list') : 'Удалить список')}" aria-label="${(typeof t==='function'? t('app.ctx.delete_list') : 'Удалить список')}">
        <svg aria-hidden="true"><use href="#i-trash" xlink:href="#i-trash"></use></svg>
      </button>
    </header>
  <div class="cards" data-list-id="${l.id}" data-parent-id="0"></div>
    <div class="add-card"><button class="btn btn-add-card">${(typeof t==='function'? t('app.ctx.add_card') : 'Добавить карточку')}</button></div>`;

  const titleEl = col.querySelector('h3');
  titleEl.addEventListener('keydown', e => {
    if(e.isComposing) return;
    if(e.key === 'Escape') titleEl.textContent = l.title;
    if(e.key === 'Enter' || e.key === 'Escape'){ e.preventDefault(); titleEl.blur(); }
  });
  titleEl.addEventListener('blur', async () => {
    const title = titleEl.textContent.trim(); const old = l.title;
    if(title && title !== old){
      try { await api.updateList(l.id, {title}); l.title = title; }
      catch(err){ alert('Не удалось сохранить заголовок: ' + err.message); titleEl.textContent = old; }
    } else { titleEl.textContent = old; }
  });

  col.querySelector('.btn-del-list').addEventListener('click', async () => {
    const ok = await confirmDialog('Удалить список и его карточки?');
    if(!ok) return;
    try {
      await api.deleteList(l.id);
      state.lists = state.lists.filter(x => x.id !== l.id);
      state.cards.delete(l.id);
      col.remove();
    } catch(err){ alert('Не удалось удалить список: ' + err.message); }
  });

  col.querySelector('.btn-add-card').addEventListener('click', () => openNewCard(l.id));

  // Apply list color and color picker handler
  if(l.color){ col.style.setProperty('--clr', l.color); }
  const listColorBtn = col.querySelector('.btn-color');
  if(listColorBtn){
    listColorBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const color = await pickColor(l.color || '');
      if(color === undefined) return;
      try { await api.updateList(l.id, { color: color || '' }); l.color = color || ''; if(l.color) col.style.setProperty('--clr', l.color); else col.style.removeProperty('--clr'); }
      catch(err){ alert('Не удалось сохранить цвет списка: ' + err.message); }
    });
  }

  const cardsEl = col.querySelector('.cards');
  // Render nested cards tree for this list
  renderListCardsTree(cardsEl, l.id);
  enableListsDnD(col);
  return col;
}

function renderLists(){
  els.lists.innerHTML = '';
  for(const l of state.lists){
    els.lists.appendChild(buildListColumn(l));
  }
  ensureCardDnDInitialized();
  ensureTouchColumnDnD();
}

function isCardCollapsed(id){
  try{
    const raw = localStorage.getItem('collapsedCards') || '{}';
    const map = JSON.parse(raw);
    // По умолчанию карточки свернуты, если состояние ещё не сохранено
    return Object.prototype.hasOwnProperty.call(map, String(id)) ? !!map[id] : true;
  }catch{ return true; }
}

function setCardCollapsed(id, val){
  try{
    const raw = localStorage.getItem('collapsedCards') || '{}';
    const map = JSON.parse(raw);
  // Явно сохраняем и true и false, чтобы состояние не терялось при перерисовках
  map[id] = !!val;
    localStorage.setItem('collapsedCards', JSON.stringify(map));
  }catch{}
}

function renderCard(c){
  const el = document.createElement('article');
  el.className = 'card'; el.draggable = true; el.dataset.id = c.id;
  const cardColorLbl = (typeof t==='function'? t('app.ctx.color') : 'Цвет…');
  const shareLbl = (typeof t==='function'? t('app.ctx.share') : 'Поделиться');
  const collapsed = isCardCollapsed(c.id);
  const toggleTitle = (typeof t==='function'? t('app.card.toggle_children') : 'Скрыть/показать вложенные');
  el.innerHTML = `<button class="btn icon btn-collapse" title="${toggleTitle}" aria-label="${toggleTitle}" aria-expanded="${collapsed?'false':'true'}">${collapsed?'▸':'▾'}</button><span class="card-drag-grip" aria-hidden="true"><svg><use href="#i-grip"></use></svg></span><button type="button" class="title" title="${escapeHTML(c.title)}">${escapeHTML(c.title)}</button>
  <button class="btn icon btn-share" title="${shareLbl}" aria-label="${shareLbl}">
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
      <path d="M10.59 13.41a1 1 0 0 0 1.41 1.41l4.95-4.95a3 3 0 1 0-4.24-4.24l-1.41 1.41a1 1 0 0 0 1.41 1.41l1.41-1.41a1 1 0 1 1 1.41 1.41l-4.95 4.95ZM13.41 10.59a1 1 0 0 0-1.41-1.41L7.05 14.13a3 3 0 1 0 4.24 4.24l1.41-1.41a1 1 0 0 0-1.41-1.41l-1.41 1.41a1 1 0 1 1-1.41-1.41l4.95-4.95Z"/>
    </svg>
  </button>
  <button class="btn icon btn-color" title="${cardColorLbl}" aria-label="${cardColorLbl}"><svg aria-hidden="true"><use href="#i-palette" xlink:href="#i-palette"></use></svg></button><div class="children" data-parent-id="${c.id}"></div>`;
  const code = cardRefs.normalize(c.code);
  if(code) el.querySelector('.title').after(cardRefs.button(code));
  renderTaskMeta(el, c);
  el.querySelector('.title').addEventListener('click', () => openCard(c));
  // Preserve double-click on card whitespace without also opening parent cards.
  el.addEventListener('dblclick', e => {
    if(e.target.closest('.card') === el && !e.target.closest('button')) openCard(c);
  });
  if(c.color){ el.style.setProperty('--clr', c.color); }
  const colorBtn = el.querySelector('.btn-color');
  if(colorBtn){
    colorBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const color = await pickColor(c.color || '');
      if(color === undefined) return;
      try { await api.updateCardFields(c.id, { color: color || '' }); c.color = color || ''; if(c.color) el.style.setProperty('--clr', c.color); else el.style.removeProperty('--clr'); }
      catch(err){ alert('Не удалось сохранить цвет карточки: ' + err.message); }
    });
  }
  const shareBtn = el.querySelector('.btn-share');
  if(shareBtn){ shareBtn.addEventListener('click', (ev) => { ev.stopPropagation(); shareCard(c); }); }
  // Collapse/expand children
  const childrenEl = el.querySelector('.children');
  const toggleBtn = el.querySelector('.btn-collapse');
  if(childrenEl && toggleBtn){
    const applyCollapsed = (on) => {
      toggleBtn.setAttribute('aria-expanded', on?'false':'true');
      toggleBtn.textContent = on ? '▸' : '▾';
      childrenEl.style.display = on ? 'none' : '';
    };
    applyCollapsed(collapsed);
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cur = isCardCollapsed(c.id);
      setCardCollapsed(c.id, !cur); applyCollapsed(!cur);
    });
  }
  return el;
}

async function openCard(c){
  state.currentCard = c;
  el('activeCardHistory').open = false;
  window.cardHistory.clear(el('historyActive'));
  populateAssigneeSelect(els.cvAssignee, c);
  setCardDate(els.cvRequestedAt, c.requested_at, true);
  setCardDate(els.cvDueAt, c.due_at, true);
  els.cvTitle.value = c.title || '';
  els.cvDescription.value = c.description || '';
  applyMdToggle(c);
  // Ensure UI reflects initial toggle state
  const btn = document.getElementById('cvMdToggle');
  if(btn){ btn.setAttribute('aria-pressed', String(!!c.description_is_md)); }
  renderCvDescriptionPreview(c);
  // Открываем диалог сразу, чтобы сбой загрузки комментариев не блокировал редактирование
  els.cvComments.innerHTML = '';
  cardRefs.controls(el('cvRefs'), c, 'cv');
  el('cardRefError').hidden = true;
  els.dlgCardView.showModal();
  // The reused description can retain another card's scroll position while hidden.
  els.cvDescription.scrollTop = 0;
  if(cardRefs.normalize(c.code)) history.replaceState(null, '', cardRefs.path(c.code));
  try {
    await loadComments(c.id);
  } catch(err){
    // Тихо игнорируем ошибку, чтобы пользователь мог редактировать поля
    console.warn('Не удалось загрузить комментарии:', err);
  }
}

function openNewCard(listId){
  els.formCard.reset();
  setCardDate(els.cardRequestedAt, '', true);
  setCardDate(els.cardDueAt, '', true);
  populateAssigneeSelect(els.cardAssignee);
  els.formCard.dataset.listId = listId;
  els.dlgCard.returnValue = '';
  els.dlgCard.showModal();
}

function setCardDate(input, value, initial = false){
  const date = value && Number.isFinite(Date.parse(value)) ? toLocalTextAndISO(value) : {text:'', iso:''};
  input.value = date.text;
  input.dataset.iso = date.iso;
  if(initial) input.dataset.original = date.iso;
}

function cardDateChanges(requested, due){
  const changes = {};
  for(const [name, field] of [['requested_at', requested], ['due_at', due]]){
    if(field.dataset.iso !== field.dataset.original) changes[name] = field.dataset.iso;
  }
  return changes;
}

function assignmentChanges(select){
  const changes = {};
  const value = select.value;
  if(!select.disabled && value && value !== select.dataset.original){
    if(value.startsWith('agent:')) changes.assignee_agent_id = Number(value.slice(6));
    else if(value === '0' && select.dataset.original.startsWith('agent:')) changes.assignee_agent_id = 0;
    else changes.assignee_id = Number(value);
  }
  return changes;
}

function assigneeLabel(c){
  const human = (state.boardMembers.get(state.currentBoardId) || []).find(u => u.id === c.assignee_id);
  const name = c.assignee || human?.name || '#' + (c.assignee_agent_id || c.assignee_id);
  return c.assignee_agent_id ? t('app.dialogs.card.agentName',{name}) : name;
}

function renderTaskMeta(card, c){
  if(!c.assignee_id && !c.assignee_agent_id && !c.requested_at) return;
  const row = document.createElement('div');
  row.className = 'task-meta';
  if(c.assignee_id || c.assignee_agent_id){
    const badge = document.createElement('span');
    badge.className = c.assignee_agent_id ? 'assignee agent' : 'assignee';
    const label = document.createElement('bdi');
    label.textContent = assigneeLabel(c);
    badge.title = t('app.dialogs.card.assignee_title', {name:label.textContent});
    badge.append(label);
    row.append(badge);
  }
  if(c.requested_at && Number.isFinite(Date.parse(c.requested_at))){
    const time = document.createElement('time');
    const date = new Date(c.requested_at);
    const lang = document.documentElement.lang;
    const prefix = t('app.dialogs.card.requested') + ': ';
    time.dateTime = c.requested_at;
    time.textContent = prefix + date.toLocaleDateString(lang,{day:'numeric',month:'short'});
    time.title = prefix + date.toLocaleString(lang);
    row.append(time);
  }
  card.querySelector('.children').before(row);
}

function updateAssigneeTrigger(select){
  const trigger = el(select.id + 'Trigger');
  const value = el(select.id + 'Value');
  value.removeAttribute('data-t');
  value.textContent = select.selectedOptions[0]?.label ?? t('app.dialogs.card.not_assigned');
  trigger.disabled = select.disabled;
}

function bindAssigneePicker(){
  const dialog = el('dlgAssignee'), choices = el('assigneeChoices'), cancel = el('cancelAssignee');
  let picker = null;

  function focusOption(option){
    if(!picker || !option) return;
    for(const row of picker.options) row.tabIndex = row === option ? 0 : -1;
    option.focus();
  }
  function close(){
    const previous = picker;
    picker = null;
    dialog.close();
    if(previous?.trigger.closest('dialog')?.open) previous.trigger.focus({preventScroll:true});
  }
  function addOption(option, holder, kind, current, options){
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'assignee-option';
    row.dataset.value = option.value;
    row.dataset.kind = kind;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(option.value === current));
    row.tabIndex = -1;
    if(option.disabled){
      row.disabled = true;
      row.setAttribute('aria-disabled', 'true');
    } else options.push(row);
    const avatar = document.createElement('bdi');
    avatar.className = 'assignee-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = kind === 'none' ? '–' : kind === 'agent' ? '✦' : Array.from(option.label.trim())[0]?.toUpperCase() || '?';
    const label = document.createElement('bdi');
    label.className = 'assignee-option-name';
    label.textContent = option.label;
    row.append(avatar, label);
    holder.append(row);
  }
  function open(select){
    const trigger = el(select.id + 'Trigger');
    const parent = trigger.closest('dialog');
    if(!parent?.open || dialog.open || select.disabled) return;
    choices.replaceChildren();
    const options = [];
    let groupIndex = 0;
    for(const child of select.children){
      if(child.tagName === 'OPTGROUP' && child.children.length){
        const group = document.createElement('div');
        const heading = document.createElement('p');
        heading.className = 'assignee-group-name';
        heading.id = 'assigneeGroup-' + ++groupIndex;
        heading.textContent = child.label;
        group.className = 'assignee-group';
        group.setAttribute('role','group');
        group.setAttribute('aria-labelledby',heading.id);
        group.append(heading);
        for(const option of child.children){
          addOption(option, group, option.value.startsWith('agent:') ? 'agent' : 'person', select.value, options);
        }
        choices.append(group);
      } else if(child.tagName === 'OPTION'){
        addOption(child, choices, child.value === '0' ? 'none' : child.value.startsWith('agent:') ? 'agent' : 'person', select.value, options);
      }
    }
    picker = {select, trigger, options, query:'', keyAt:0};
    dialog.showModal();
    choices.scrollTop = 0;
    focusOption(options.find(row => row.dataset.value === select.value) || options[0]);
  }

  for(const select of [els.cardAssignee, els.cvAssignee]){
    const trigger = el(select.id + 'Trigger');
    const parent = trigger.closest('dialog');
    trigger.addEventListener('click', () => open(select));
    parent.addEventListener('close', () => {
      if(!parent.open && picker?.select === select && dialog.open) close();
    });
  }
  cancel.addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  choices.addEventListener('click', event => {
    const row = event.target.closest('.assignee-option:not(:disabled)');
    if(!row || !picker?.options.includes(row)) return;
    const {select} = picker;
    const value = row.dataset.value;
    if(!select.disabled && select.value !== value && [...select.options].some(o => o.value === value && !o.disabled)){
      select.value = value;
      select.dispatchEvent(new Event('change', {bubbles:true}));
    }
    close();
  });
  choices.addEventListener('keydown', event => {
    if(!picker || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    const {options} = picker;
    const current = options.indexOf(document.activeElement);
    const next = {
      ArrowDown: () => (current + 1) % options.length,
      ArrowUp: () => (current + options.length - 1) % options.length,
      Home: () => 0,
      End: () => options.length - 1
    }[event.key];
    if(next){ event.preventDefault(); focusOption(options[next()]); return; }
    if(event.key.length !== 1 || event.key === ' ') return;
    const now = performance.now(), key = event.key.toLocaleLowerCase();
    picker.query = now - picker.keyAt > 650 ? key : picker.query + key;
    picker.keyAt = now;
    const order = options.slice(current + 1).concat(options.slice(0, current + 1));
    const matches = (row, query) => row.querySelector('.assignee-option-name').textContent.toLocaleLowerCase().startsWith(query);
    let result = order.find(row => matches(row, picker.query));
    if(!result && picker.query.length > 1){
      picker.query = key;
      result = order.find(row => matches(row, key));
    }
    if(result){ event.preventDefault(); focusOption(result); }
  });
}

async function populateAssigneeSelect(select, c = {}){
  const bid = state.currentBoardId;
  const hint = el(select.id + 'Hint');
  const original = c.assignee_agent_id ? 'agent:' + c.assignee_agent_id : String(c.assignee_id || 0);
  const none = new Option(t('app.dialogs.card.not_assigned'), '0');
  select.replaceChildren(none);
  select.dataset.original = original;
  select.disabled = true;
  if(original !== '0') select.add(new Option(assigneeLabel(c), original, true, true));
  updateAssigneeTrigger(select);
  hint.textContent = t('settings.loading');
  const [members, agents] = await Promise.all([
    api.boardMembers(bid).catch(() => undefined), api.boardAgents(bid).catch(() => undefined)
  ]);
  // A previous request may finish after opening another card on the same board.
  if(select.firstChild !== none || bid !== state.currentBoardId) return;
  select.replaceChildren(none);
  for(const [items, key, prefix] of [[members,'people',''],[agents,'agents','agent:']]){
    if(!items?.length) continue;
    const eligible = new Map();
    for(const item of items){
      if(!item || !Number.isSafeInteger(item.id) || item.id < 1 || item.is_active === false ||
         item.email_verified === false || eligible.has(item.id)) continue;
      eligible.set(item.id, typeof item.name === 'string' && item.name.trim() ? item.name : '#' + item.id);
    }
    const names = new Map();
    for(const name of eligible.values()) names.set(name, (names.get(name) || 0) + 1);
    const group = document.createElement('optgroup');
    group.label = t('app.dialogs.card.' + key);
    for(const [id, name] of eligible){
      const unique = names.get(name) > 1 ? name + ' · #' + id : name;
      const label = prefix ? t('app.dialogs.card.agentName',{name:unique}) : unique;
      group.append(new Option(label, prefix + id));
    }
    if(group.children.length) select.append(group);
  }
  select.value = original;
  if(!select.value){
    // Revoked access (or an unavailable directory) must not unassign a card on save.
    const current = new Option(assigneeLabel(c), original, true, true);
    current.disabled = true;
    select.add(current);
    select.value = original;
  }
  select.disabled = members === undefined && agents === undefined;
  const showHint = () => {
    const notes = [];
    if(members === undefined || agents === undefined) notes.push(t('app.dialogs.card.directoryError'));
    if(select.value !== '0' && select.value !== original) notes.push(t('app.dialogs.card.notify'));
    hint.textContent = notes.join(' ');
    updateAssigneeTrigger(select);
  };
  select.onchange = showHint;
  showHint();
}

function applyMdToggle(c){
  // Create or update a toggle button next to description label
  const wrap = els.cvDescription.closest('label'); if(!wrap) return;
  let btn = document.getElementById('cvMdToggle');
  if(!btn){
    btn = document.createElement('button');
  btn.id = 'cvMdToggle'; btn.type = 'button'; btn.className = 'btn icon';
  const mdLbl = (typeof t==='function'? t('app.dialogs.card.markdown') : 'Markdown');
  btn.title = mdLbl; btn.setAttribute('aria-label', mdLbl);
    btn.innerHTML = '<svg aria-hidden="true"><use href="#i-markdown"></use></svg>';
    wrap.appendChild(btn);
    btn.addEventListener('click', () => {
      const cur = btn.getAttribute('aria-pressed')==='true';
      btn.setAttribute('aria-pressed', String(!cur));
      renderCvDescriptionPreview(state.currentCard || c);
    });
  }
  btn.setAttribute('aria-pressed', String(!!c.description_is_md));
}

function renderCvDescriptionPreview(c){
  // Render markdown preview if toggle is on
  const btn = document.getElementById('cvMdToggle');
  const on = btn && btn.getAttribute('aria-pressed')==='true';
  // Ensure preview container exists
  let prev = document.getElementById('cvDescriptionPreview');
  if(!prev){ prev = document.createElement('div'); prev.id = 'cvDescriptionPreview'; prev.className='md-preview'; els.cvDescription.parentElement.appendChild(prev); }
  prev.hidden = !on;
  prev.style.display = on ? '' : 'none';
  els.cvDescription.style.display = on ? 'none' : '';
  if(on){ prev.innerHTML = renderMarkdownSafe(els.cvDescription.value || ''); }
}

function renderMarkdownSafe(src){
  // Basic Markdown renderer: safe HTML escaping, supports headings, paragraphs, lists, blockquotes,
  // inline code, bold/italic, links, and fenced code blocks. Not full CommonMark but practical.
  const escape = (t) => (t||'').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const inline = (t) => {
    const codeSlots = [];
    let s = (t||'');
    // Extract code spans to placeholders so we don't alter inside
    s = s.replace(/`([^`]+)`/g, (m, g1) => {
      const idx = codeSlots.push(escape(g1)) - 1;
      return `\u0001CODE${idx}\u0002`;
    });
    // Escape the rest
    s = escape(s);
    // Links [text](http...)
    s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, txt, url) => '<a href="'+url+'" target="_blank" rel="noopener noreferrer">'+txt+'</a>');
    // Bold (strong) then italic (em): only * delimiters (not _)
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*]+?)\*(?=[^*]|$)/g, '$1<em>$2</em>');
    // Restore code spans
    s = s.replace(/\u0001CODE(\d+)\u0002/g, (m, n) => `<code>${codeSlots[Number(n)]||''}</code>`);
    return s;
  };

  const lines = (src||'').replace(/\r\n?/g,'\n').split('\n');
  let out = [];
  let i = 0, inCode = false, codeBuf = [], codeLang = '';
  let listType = null, listBuf = [];
  let bqBuf = [];

  const flushList = () => {
    if(!listType) return;
    const tag = listType === 'ol' ? 'ol' : 'ul';
    out.push('<'+tag+'>'+listBuf.join('')+'</'+tag+'>');
    listType = null; listBuf = [];
  };
  const flushBlockquote = () => {
    if(!bqBuf.length) return;
    const html = bqBuf.map(p => '<p>'+inline(escape(p))+'</p>').join('');
    out.push('<blockquote>'+html+'</blockquote>');
    bqBuf = [];
  };
  const flushParagraph = (buf) => {
    if(!buf.length) return;
    out.push('<p>'+inline(escape(buf.join(' ')))+'</p>');
  };

  while(i < lines.length){
    const line = lines[i];
    // Fenced code blocks
    const fence = line.match(/^\s*```\s*([\w-]*)\s*$/);
    if(fence){
      if(!inCode){ inCode = true; codeLang = fence[1]||''; codeBuf = []; i++; continue; }
      // closing fence
      out.push('<pre><code'+(codeLang?(' class="lang-'+codeLang+'"'):'')+'>'+escape(codeBuf.join('\n'))+'</code></pre>');
      inCode = false; codeBuf = []; codeLang=''; i++; continue;
    }
    if(inCode){ codeBuf.push(line); i++; continue; }

    // Horizontal rule
    if(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)){ flushList(); flushBlockquote(); out.push('<hr>'); i++; continue; }

    // Headings
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
  if(h){ flushList(); flushBlockquote(); const lvl = h[1].length; out.push('<h'+lvl+'>'+inline(h[2].trim())+'</h'+lvl+'>'); i++; continue; }

    // Blockquote
    const bq = line.match(/^\s*>\s?(.*)$/);
    if(bq){ flushList(); bqBuf.push(bq[1]); i++; // accumulate
      // lookahead to collapse consecutive > lines
      while(i<lines.length && /^\s*>\s?/.test(lines[i])){ bqBuf.push(lines[i].replace(/^\s*>\s?/,'')); i++; }
      flushBlockquote();
      continue;
    }

    // Lists
    let m;
    if((m = line.match(/^\s*[-*]\s+(.+)$/))){
  if(listType !== 'ul'){ flushList(); listType = 'ul'; }
  listBuf.push('<li>'+inline(m[1])+'</li>'); i++;
      // absorb following list items of same kind
      while(i<lines.length){
        const m2 = lines[i].match(/^\s*[-*]\s+(.+)$/);
        if(!m2) break; listBuf.push('<li>'+inline(escape(m2[1]))+'</li>'); i++;
      }
      continue;
    }
    if((m = line.match(/^\s*\d+[\.)]\s+(.+)$/))){
  if(listType !== 'ol'){ flushList(); listType = 'ol'; }
  listBuf.push('<li>'+inline(m[1])+'</li>'); i++;
      while(i<lines.length){
        const m2 = lines[i].match(/^\s*\d+[\.)]\s+(.+)$/);
        if(!m2) break; listBuf.push('<li>'+inline(escape(m2[1]))+'</li>'); i++;
      }
      continue;
    }

    // Blank line separates paragraphs
    if(/^\s*$/.test(line)){ flushList(); flushBlockquote(); i++; continue; }

    // Paragraph (collect until blank line)
    const pbuf = [line.trim()]; i++;
    while(i<lines.length && !/^\s*$/.test(lines[i])){ pbuf.push(lines[i].trim()); i++; }
  flushList(); flushBlockquote(); flushParagraph(pbuf);
  }
  // flush leftovers
  flushList(); flushBlockquote();
  return out.join('\n');
}

async function loadComments(cardId){
  const comments = await api.getComments(cardId);
  els.cvComments.innerHTML = '';
  for(const cm of comments){
    const li = document.createElement('li');
  const when = new Date(cm.created_at).toLocaleString();
  const author = cm.author || '';
  li.innerHTML = `<span class="muted">${escapeHTML(when)}${author?(' · '+escapeHTML(author)) : ''}</span>: ${escapeHTML(cm.body||'')}`;
    els.cvComments.appendChild(li);
  }
}

function toLocalTextAndISO(iso){
  const d = new Date(iso);
  const pad = (n) => n.toString().padStart(2,'0');
  const text = `${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { text, iso: d.toISOString() };
}

async function openDateTimePicker(initialISO){
  return new Promise((resolve) => {
    const initial = initialISO ? new Date(initialISO) : null;
    const now = initial || new Date();
    const localDay = (year, month, day) => {
      const date = new Date(0);
      date.setHours(0,0,0,0);
      date.setFullYear(year, month, day);
      return date;
    };
    let view = localDay(now.getFullYear(), now.getMonth(), 1);
    let selected = initial ? localDay(now.getFullYear(), now.getMonth(), now.getDate()) : null;
    const dialog = els.dlgDateTime;
    // fill hours/minutes
    els.dtHour.innerHTML = ''; els.dtMinute.innerHTML='';
    for(let h=0; h<24; h++){ const o=document.createElement('option'); o.value=String(h); o.textContent=h.toString().padStart(2,'0'); els.dtHour.appendChild(o); }
    for(let m=0; m<60; m+=1){ const o=document.createElement('option'); o.value=String(m); o.textContent=m.toString().padStart(2,'0'); els.dtMinute.appendChild(o); }
    if(initial){ els.dtHour.value=String(initial.getHours()); els.dtMinute.value=String(initial.getMinutes()); }
    else { els.dtHour.value=String(now.getHours()); els.dtMinute.value=String(Math.floor(now.getMinutes()/5)*5); }

    const dayLabel = new Intl.DateTimeFormat(document.documentElement.lang || 'ru', {dateStyle:'full'});
    const renderMonth = () => {
      const monthNames = (typeof t==='function'? t('app.dialogs.datetime.month_names', null, true) : null) || ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
      els.dtMonth.textContent = `${monthNames[view.getMonth()]} ${view.getFullYear()}`;
      const start = view;
      const end = localDay(view.getFullYear(), view.getMonth()+1, 0);
      els.dtPrev.disabled = view.getFullYear() <= 1 && view.getMonth() === 0;
      els.dtNext.disabled = view.getFullYear() >= 9999 && view.getMonth() === 11;
      const startDay = (start.getDay()+6)%7; // Mon=0
      els.dtGrid.innerHTML = '';
      const dows = (typeof t==='function'? t('app.dialogs.datetime.dow', null, true) : null) || ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
      for(const n of dows){ const s=document.createElement('div'); s.className='dow'; s.textContent=n; els.dtGrid.appendChild(s); }
      for(let i=0;i<startDay;i++){ const sp=document.createElement('div'); els.dtGrid.appendChild(sp); }
      const today = new Date(); today.setHours(0,0,0,0);
      for(let day=1; day<=end.getDate(); day++){
        const btn = document.createElement('button'); btn.type='button'; btn.textContent=String(day);
        const cur = localDay(view.getFullYear(), view.getMonth(), day);
        const active = selected?.getTime() === cur.getTime();
        btn.setAttribute('aria-label', dayLabel.format(cur));
        btn.setAttribute('aria-pressed', String(active));
        btn.classList.toggle('selected', active);
        if(cur.getTime()===today.getTime()){
          btn.classList.add('today');
          btn.setAttribute('aria-current','date');
        }
        btn.addEventListener('click', () => {
          selected = cur;
          const previous = els.dtGrid.querySelector('button.selected');
          if(previous){
            previous.classList.remove('selected');
            previous.setAttribute('aria-pressed','false');
          }
          btn.classList.add('selected');
          btn.setAttribute('aria-pressed','true');
        });
        els.dtGrid.appendChild(btn);
      }
    };
    renderMonth();
    els.dtPrev.onclick = () => { view = localDay(view.getFullYear(), view.getMonth()-1, 1); renderMonth(); };
    els.dtNext.onclick = () => { view = localDay(view.getFullYear(), view.getMonth()+1, 1); renderMonth(); };
    const finish = (result, returnValue) => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClose);
      if(dialog.open) dialog.close(returnValue);
      resolve(result);
    };
    const onCancel = event => { event.preventDefault(); finish(undefined, 'cancel'); };
    const onClose = () => { if(!dialog.open) finish(undefined, 'cancel'); };
    els.btnDtOk.onclick = () => {
      const date = new Date(selected || view);
      const hour = Number(els.dtHour.value), minute = Number(els.dtMinute.value);
      // Applying an unchanged date must preserve the exact instant, including
      // seconds and the offset of an ambiguous hour when DST ends.
      if(initial && date.getFullYear() === initial.getFullYear() &&
         date.getMonth() === initial.getMonth() && date.getDate() === initial.getDate() &&
         hour === initial.getHours() && minute === initial.getMinutes()){
        finish(initialISO, 'ok');
      } else {
        date.setHours(hour, minute, 0, 0);
        finish(date.toISOString(), 'ok');
      }
    };
    els.btnDtCancel.onclick = () => finish(undefined, 'cancel');
    els.btnDtClear.onclick = () => finish('', 'ok');
    // Settle explicit actions before another interaction can open the dialog.
    // The queued close event may belong to an earlier invocation.
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClose);
    dialog.returnValue=''; dialog.showModal();
    const focusDay = els.dtGrid.querySelector('button.selected') || els.dtGrid.querySelector('button.today');
    (focusDay || els.dtGrid.querySelector('button')).focus({preventScroll:true});
  });
}

function getDragAfterElement(container, y){
  const els = [...container.children].filter(x => x.classList && x.classList.contains('card') && !x.classList.contains('dragging'));
  let closest = {offset: Number.NEGATIVE_INFINITY, el: null};
  for(const el of els){
    const box = el.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if(offset < 0 && offset > closest.offset){ closest = {offset, el}; }
  }
  return closest.el;
}

function enableListsDnD(listColumn){
  // Разрешаем перетаскивание только за заголовок или хэндл
  const header = listColumn.querySelector('header');
  const handle = listColumn.querySelector('.drag-handle');
  listColumn.draggable = false;
  if(handle) handle.style.cursor = 'grab';
  // Старт перетаскивания только от иконки-хэндла
  if(handle){
    handle.addEventListener('click', e => e.stopPropagation());
    handle.addEventListener('mousedown', () => { listColumn.draggable = true; listColumn.dataset.dragAllowed = '1'; });
  }
  // Разрешаем dragstart только если инициирован с хэндла (и не карточка)
  listColumn.addEventListener('dragstart', e => {
    if(e.target && e.target.closest && e.target.closest('.card')){
      // это перетаскивание карточки — не трогаем
      return;
    }
    if(listColumn.dataset.dragAllowed !== '1'){ e.preventDefault(); listColumn.draggable = false; return; }
    delete listColumn.dataset.dragAllowed;
    listColumn.classList.add('dragging');
    if(e.dataTransfer){
  // Явный префикс для fallback
  e.dataTransfer.setData('text/plain', `trellolite:list:${listColumn.dataset.id}`);
      try{ e.dataTransfer.setData(DND_MIME, JSON.stringify({ kind:'list', id: Number(listColumn.dataset.id), board_id: state.currentBoardId })); }catch{}
      e.dataTransfer.effectAllowed = 'move';
    }
  });
  listColumn.addEventListener('dragend', async e => {
    if(e.target !== listColumn) return;
    if(state.dragListCrossDrop){
      // already handled by sidebar drop; reset and skip in-board move
      state.dragListCrossDrop = false; listColumn.classList.remove('dragging'); listColumn.draggable = false; return;
    }
    listColumn.classList.remove('dragging');
    // compute new index
    const siblings = [...document.querySelectorAll('.lists .list')];
    const newIndex = siblings.findIndex(x => x.dataset.id == listColumn.dataset.id);
    const id = parseInt(listColumn.dataset.id, 10);
    try { await api.moveList(id, newIndex); } catch(err){ alert(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
    listColumn.draggable = false;
  });
  const container = document.querySelector('.lists');
  if(!container.dataset.dndListsAttached){
    container.addEventListener('dragover', e => {
      const dragging = document.querySelector('.list.dragging');
      const types = (e.dataTransfer && e.dataTransfer.types) || [];
      if(dragging){
        e.preventDefault();
        const after = getDragAfterList(container, e.clientX);
        if(after == null) container.appendChild(dragging); else container.insertBefore(dragging, after);
      } else if(types.includes(DND_MIME) || types.includes('text/plain')){
        // Внешний dnd списка допускаем
        e.preventDefault(); if(e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      }
    });
    container.addEventListener('drop', async e => {
      // Обработка внешнего dnd списка в текущую доску
  const dragging = document.querySelector('.list.dragging'); if(dragging) return; // внутренний обрабатывается на dragend
  // Если тянем карточку — игнорируем drop на область колонок
  if(document.querySelector('.card.dragging')) return;
      let payload = null; try{
        const raw = e.dataTransfer?.getData(DND_MIME) || '';
        if(raw){ try{ payload = JSON.parse(raw); }catch{} }
        if(!payload){
          const tp = e.dataTransfer?.getData('text/plain') || '';
          const m = /^trellolite:list:(\d+)$/.exec(tp);
          if(m){ payload = { kind:'list', id: Number(m[1]) } }
        }
      }catch{}
      if(!(payload && payload.kind==='list')) return;
      e.preventDefault();
      const after = getDragAfterList(container, e.clientX);
      const cols = [...container.querySelectorAll('.list')];
      const newIndex = (after ? cols.indexOf(after) : cols.length);
      try{ await api.moveList(Number(payload.id), newIndex, state.currentBoardId); }catch(err){ alert(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
    });
    container.dataset.dndListsAttached = '1';
  }
}

// HTML drag events only handle desktop columns. The touch grip captures
// one finger on the board, leaving swipes outside the grip to native scrolling.
function ensureTouchColumnDnD(){
  const root = els.lists;
  if(root.dataset.dndTouchColumns) return;
  root.dataset.dndTouchColumns = '1';
  let drag, marker, point, frame = 0, lastFrame = 0, saving = false;
  const columns = () => [...root.children].filter(el => el.classList.contains('list'));
  const stillOnBoard = () => drag?.board === state.currentBoardId && drag.column.parentElement === root;
  const stopScroll = () => {
    cancelAnimationFrame(frame);
    frame = lastFrame = 0;
  };
  function mark(node, atEnd = false){
    if(marker === node && node?.classList.contains('column-drop-after') === atEnd) return;
    marker?.classList.remove('column-drop-before', 'column-drop-after');
    marker = node;
    marker?.classList.add(atEnd ? 'column-drop-after' : 'column-drop-before');
  }
  function finish(){
    const previous = drag;
    drag = point = null;
    stopScroll();
    mark(null);
    previous?.column.classList.remove('touch-column-held');
    root.classList.remove('touch-column-dragging');
    if(previous && root.hasPointerCapture(previous.id)) root.releasePointerCapture(previous.id);
  }
  function destination(){
    if(!point || !stillOnBoard()) return null;
    const box = root.getBoundingClientRect();
    if(point.x < box.left || point.x > box.left + root.clientWidth ||
       point.y < box.top || point.y >= box.top + root.clientHeight) return null;
    const cols = columns(), from = cols.indexOf(drag.column);
    const siblings = cols.filter(col => col !== drag.column);
    const before = siblings.find(col => {
      const rect = col.getBoundingClientRect();
      return point.x < rect.left + rect.width / 2;
    }) || null;
    return {from, index: before ? siblings.indexOf(before) : siblings.length, before, last: siblings.at(-1)};
  }
  function preview(){
    const drop = destination();
    if(!drop || drop.index === drop.from) mark(null);
    else mark(drop.before || drop.last, !drop.before);
  }
  function speed(){
    if(!point || !stillOnBoard() || root.scrollWidth <= root.clientWidth) return 0;
    const box = root.getBoundingClientRect();
    const x = point.x - box.left, edge = Math.min(64, root.clientWidth / 4);
    if(x < 0 || x > root.clientWidth || point.y < box.top || point.y >= box.top + root.clientHeight) return 0;
    if(x < edge && root.scrollLeft > 0) return -(105 + 725 * (1 - x / edge));
    if(x > root.clientWidth - edge && root.scrollLeft < root.scrollWidth - root.clientWidth)
      return 105 + 725 * (1 - (root.clientWidth - x) / edge);
    return 0;
  }
  function autoscroll(now){
    frame = 0;
    if(!stillOnBoard()){ finish(); return; }
    const velocity = speed();
    if(!velocity){ stopScroll(); return; }
    root.scrollLeft += velocity * (lastFrame ? Math.min(32, now - lastFrame) : 16) / 1000;
    lastFrame = now;
    preview();
    frame = requestAnimationFrame(autoscroll);
  }
  root.addEventListener('pointerdown', e => {
    if(saving || drag || !state.currentBoardId || e.pointerType === 'mouse' || !e.isPrimary || e.button !== 0) return;
    if(root.classList.contains('card-dragging') || root.querySelector('.list.dragging')) return;
    const column = e.target.closest('.list > header > .drag-handle')?.closest('.list');
    if(!column || column.parentElement !== root || columns().length < 2) return;
    root.setPointerCapture(e.pointerId);
    drag = {id: e.pointerId, board: state.currentBoardId, column, x: e.clientX, y: e.clientY, active: false};
    e.preventDefault(); // Do not also arm mouse HTML DnD after a touch press.
  });
  root.addEventListener('pointermove', e => {
    if(drag?.id !== e.pointerId) return;
    if(!stillOnBoard()){ finish(); return; }
    if(!drag.active){
      const dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
      if(dy >= 9 && dy > dx){ finish(); return; }
      if(dx < 8) return;
      drag.active = true;
      root.classList.add('touch-column-dragging');
      drag.column.classList.add('touch-column-held');
    }
    point = {x: e.clientX, y: e.clientY};
    preview();
    if(!speed()) stopScroll();
    else if(!frame) frame = requestAnimationFrame(autoscroll);
  });
  root.addEventListener('pointerup', async e => {
    if(drag?.id !== e.pointerId) return;
    const {column, board, active} = drag;
    point = {x: e.clientX, y: e.clientY};
    const drop = active ? destination() : null;
    finish();
    if(!drop || drop.index === drop.from) return;
    const originalNext = column.nextElementSibling;
    root.insertBefore(column, drop.before);
    // Keep the dropped column in view when the board snaps on narrow screens.
    const style = getComputedStyle(root);
    if(style.scrollSnapType !== 'none'){
      const box = root.getBoundingClientRect();
      const pad = parseFloat(style.scrollPaddingLeft) || 0;
      root.scrollTo({left: root.scrollLeft + column.getBoundingClientRect().left - box.left - root.clientLeft - pad, behavior: 'instant'});
    }
    saving = true;
    try { await api.moveList(Number(column.dataset.id), drop.index); }
    catch(err){
      if(board === state.currentBoardId){
        if(column.parentElement === root){
          const before = originalNext?.parentElement === root ? originalNext :
            columns().filter(col => col !== column)[drop.from] || null;
          root.insertBefore(column, before);
        }
        await renderBoard(board, {preserveOnError: true});
        if(board === state.currentBoardId) alert(t('app.errors.cant_move', {msg: err.message}));
      }
    } finally { saving = false; }
  });
  for(const name of ['pointercancel', 'lostpointercapture']){
    root.addEventListener(name, e => { if(drag?.id === e.pointerId) finish(); });
  }
  root.addEventListener('contextmenu', e => { if(drag && e.target.closest('.drag-handle')) e.preventDefault(); });
  document.addEventListener('keydown', e => {
    if(e.key === 'Escape' && drag){ e.preventDefault(); finish(); }
  });
  window.addEventListener('blur', finish);
  document.addEventListener('visibilitychange', () => { if(document.hidden) finish(); });
}

function getDragAfterList(container, x){
  const els = [...container.querySelectorAll('.list:not(.dragging)')];
  let closest = {offset: Number.NEGATIVE_INFINITY, el: null};
  for(const el of els){
    const box = el.getBoundingClientRect();
    const offset = x - box.left - box.width / 2;
    if(offset < 0 && offset > closest.offset){ closest = {offset, el}; }
  }
  return closest.el;
}

function enableBoardsDnD(){
  const container = els.boards;
  [...container.children].forEach(li => {
    li.draggable = false; li.classList.add('board-item');
    const handle = li.querySelector('.drag-handle');
    if(handle){
      handle.style.cursor = 'grab';
      handle.addEventListener('click', e => e.stopPropagation());
      handle.addEventListener('mousedown', () => { li.draggable = true; li.dataset.dragAllowed = '1'; });
    }
    li.addEventListener('dragstart', e => {
      if(li.dataset.dragAllowed !== '1'){ e.preventDefault(); li.draggable = false; return; }
      delete li.dataset.dragAllowed;
      li.classList.add('dragging');
      e.dataTransfer.setData('text/plain', li.dataset.id);
  if(e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    });
    li.addEventListener('dragend', async () => {
      li.classList.remove('dragging');
      const siblings = [...container.querySelectorAll('li')];
      const newIndex = siblings.findIndex(x => x.dataset.id == li.dataset.id);
      const id = parseInt(li.dataset.id, 10);
      try { await api.moveBoard(id, newIndex); } catch(err){ console.warn('Не удалось переместить доску:', err.message); }
      li.draggable = false;
    });
  });
  // The board rows are new after search, their shared parent is not.
  if(container.dataset.dndBoardsAttached) return;
  container.dataset.dndBoardsAttached = '1';
  container.addEventListener('dragover', e => {
    e.preventDefault();
  if(e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const dragging = container.querySelector('li.dragging'); if(!dragging) return;
    const after = getDragAfterBoard(container, e.clientY);
    if(after == null) container.appendChild(dragging); else container.insertBefore(dragging, after);
  });

  // Accept dropping list headers onto boards to move list between boards
  function maybeScheduleOpenOnHover(e){
    // Открывать доску при наведении карточкой на пункт в сайдбаре
    const li = e.target && e.target.closest && e.target.closest('li');
    if(!li){ if(state.boardHoverTimer){ clearTimeout(state.boardHoverTimer); state.boardHoverTimer=null; } return; }
    // Определяем: тянем ли карточку
    let isCardDrag = !!document.querySelector('.card.dragging');
    if(!isCardDrag && e.dataTransfer){
      try{
        const raw = e.dataTransfer.getData(DND_MIME) || '';
        if(raw){ const p = JSON.parse(raw); isCardDrag = (p && p.kind === 'card'); }
      }catch{}
    }
    if(!isCardDrag) return;
    const bid = parseInt(li.dataset.id, 10) || 0;
    if(!bid || bid === state.currentBoardId) return;
    if(state.boardHoverTargetId === bid && state.boardHoverTimer) return;
    if(state.boardHoverTimer){ clearTimeout(state.boardHoverTimer); state.boardHoverTimer=null; }
    state.boardHoverTargetId = bid;
    state.boardHoverTimer = setTimeout(() => { openBoard(bid); state.boardHoverTimer=null; }, 450);
  }
  container.addEventListener('dragenter', maybeScheduleOpenOnHover);
  container.addEventListener('dragover', e => { maybeScheduleOpenOnHover(e); const draggingList = document.querySelector('.lists .list.dragging'); const types=(e.dataTransfer&&e.dataTransfer.types)||[]; if(draggingList){ e.preventDefault(); return; } if(types.includes(DND_MIME) || types.includes('text/plain')){ e.preventDefault(); if(e.dataTransfer) e.dataTransfer.dropEffect='move'; } });
  container.addEventListener('drop', async e => {
    e.preventDefault(); e.stopPropagation();
    if(state.boardHoverTimer){ clearTimeout(state.boardHoverTimer); state.boardHoverTimer=null; state.boardHoverTargetId=0; }
    const li = e.target.closest('li'); if(!li) return;
    const targetBoardId = parseInt(li.dataset.id, 10);
  // Если тянем карточку, игнорируем drop на элемент доски — карточки нужно бросать в списки
  const draggingCard = document.querySelector('.card.dragging');
  if(draggingCard){ return; }
    const draggingList = document.querySelector('.lists .list.dragging');
    if(draggingList){
      const listId = parseInt(draggingList.dataset.id, 10);
      try { await api.moveList(listId, 1<<30, targetBoardId); state.dragListCrossDrop = true; } catch(err){ alert(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
      return;
    }
    // Внешний dnd списка: принимаем только наш кастомный MIME или префиксованный fallback
    let payload=null; try{
      const raw = e.dataTransfer?.getData(DND_MIME) || '';
      if(raw){ try{ payload=JSON.parse(raw); }catch{} }
      if(!payload){
        const tp = e.dataTransfer?.getData('text/plain') || '';
        const m = /^trellolite:list:(\d+)$/.exec(tp);
        if(m){ payload = { kind:'list', id: Number(m[1]) }; }
      }
    }catch{}
    if(payload && payload.kind==='list'){
      try { await api.moveList(Number(payload.id), 1<<30, targetBoardId); } catch(err){ alert(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
    }
  });
}

function getDragAfterBoard(container, y){
  const els = [...container.querySelectorAll('li:not(.dragging)')];
  let closest = {offset: Number.NEGATIVE_INFINITY, el: null};
  for(const el of els){
    const box = el.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if(offset < 0 && offset > closest.offset){ closest = {offset, el}; }
  }
  return closest.el;
}
function escapeHTML(s){ return s.replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }

// Single drag session for mouse (native DnD) and the touch grip. Coordinates
// remain live while the board underneath them scrolls.
function ensureCardDnDInitialized(){
  const root = els.lists;
  if(root.dataset.cardDnd) return;
  root.dataset.cardDnd = '1';
  let active, gesture, point, frame, lastFrame, nestTarget;
  const setNestTarget = card => {
    if(card === nestTarget) return;
    nestTarget?.classList.remove('nest-target');
    nestTarget = card;
    nestTarget?.classList.add('nest-target');
  };
  const stopScroll = () => {
    cancelAnimationFrame(frame);
    frame = lastFrame = 0;
  };
  const finish = (restore = true) => {
    const old = active;
    const pointerId = gesture?.id;
    active = gesture = point = null;
    stopScroll();
    setNestTarget(null);
    root.classList.remove('card-dragging');
    old?.shield?.remove();
    if(pointerId != null && root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
    if(restore && old?.card.isConnected && old.boardId === state.currentBoardId){
      old.card.remove();
      redrawCardList(old.listId);
    }
  };
  const start = card => {
    const id = Number(card.dataset.id);
    if(!root.contains(card) || pendingCardMoves.has(id)) return false;
    const source = findCardInState(id);
    if(!source) return false;
    active = {card, id, listId: source.listId, boardId: state.currentBoardId};
    root.classList.add('card-dragging');
    card.classList.add('dragging');
    return true;
  };
  const isActive = () => active?.card.isConnected && active.boardId === state.currentBoardId;
  const targetAt = (x,y) => {
    const node = active?.shield
      ? document.elementsFromPoint(x,y).find(el => el !== active.shield)
      : document.elementFromPoint(x,y);
    const list = node?.closest('section.list');
    if(!list || !root.contains(list)) return null;
    const listId = Number(list.dataset.id);
    const card = node.closest('.card');
    if(card && !active?.card.contains(card)){
      const box = card.getBoundingClientRect();
      if(y >= box.top + box.height/3 && y <= box.bottom - box.height/3){
        return {listId, parentId: Number(card.dataset.id), beforeId: 0, nest: card};
      }
    }
    const zone = node.closest('.cards, .children') || list.querySelector('.cards');
    if(!zone || active?.card.contains(zone)) return null;
    const before = getDragAfterElement(zone, y);
    return {listId, parentId: Number(zone.dataset.parentId) || 0, beforeId: Number(before?.dataset.id) || 0, zone, before};
  };
  const preview = () => {
    const target = point && targetAt(point.x,point.y);
    setNestTarget(target?.nest || null);
    const card = active?.card;
    if(card && target?.zone && (card.parentElement !== target.zone || card.nextElementSibling !== target.before)){
      target.zone.insertBefore(card, target.before);
    }
  };
  const speed = () => {
    if(!point || !isActive() || root.scrollWidth <= root.clientWidth) return 0;
    const box = root.getBoundingClientRect();
    const left = box.left + root.clientLeft, right = left + root.clientWidth;
    if(point.x < left || point.x > right || point.y < box.top || point.y >= box.bottom) return 0;
    const edge = Math.min(64, root.clientWidth/4);
    const leftDepth = edge - (point.x - left), rightDepth = edge - (right - point.x);
    if(leftDepth > 0 && root.scrollLeft > 0) return -(120 + 720 * leftDepth/edge);
    if(rightDepth > 0 && root.scrollLeft < root.scrollWidth - root.clientWidth) return 120 + 720 * rightDepth/edge;
    return 0;
  };
  const scroll = now => {
    frame = 0;
    const vx = speed();
    if(!vx){ stopScroll(); return; }
    const dt = lastFrame ? Math.min(32, now-lastFrame) : 16;
    lastFrame = now;
    // Native dragover events may arrive only every few hundred milliseconds.
    // Hit-test using the new geometry even when the pointer is stationary.
    root.scrollLeft += vx * dt / 1000;
    preview();
    frame = requestAnimationFrame(scroll);
  };
  const move = (x,y) => {
    point = {x,y};
    preview();
    if(!speed()) stopScroll();
    else if(!frame) frame = requestAnimationFrame(scroll);
  };
  const drop = (id,target) => {
    if(!id || !target || target.parentId === id){ finish(); return; }
    const local = !!active;
    active?.card.remove();
    finish(false);
    // Narrow boards snap to columns. Snap to the actual landing column, not
    // the old scroll anchor, so a drop at the edge stays visible.
    if(local){
      const style = getComputedStyle(root);
      const column = root.querySelector(`section.list[data-id="${target.listId}"]`);
      if(column && style.scrollSnapType !== 'none'){
        const left = root.scrollLeft + column.getBoundingClientRect().left -
          root.getBoundingClientRect().left - root.clientLeft - (parseFloat(style.scrollPaddingLeft) || 0);
        root.scrollTo({left, behavior:'instant'});
      }
    }
    void moveDroppedCard(id, target.listId, target.parentId, target.beforeId);
  };
  const fitShield = () => {
    if(!active?.shield) return;
    const box = root.getBoundingClientRect();
    Object.assign(active.shield.style, {
      left: `${box.left + root.clientLeft}px`, top: `${box.top + root.clientTop}px`,
      width: `${root.clientWidth}px`, height: `${root.clientHeight}px`,
    });
  };
  window.addEventListener('resize', fitShield);
  root.addEventListener('dragstart', e => {
    const card = e.target.closest('.card');
    if(!card) return;
    if(gesture || !start(card)){ e.preventDefault(); return; }
    if(e.dataTransfer){
      e.dataTransfer.setData('text/plain', `trellolite:card:${active.id}`);
      try{ e.dataTransfer.setData(DND_MIME, JSON.stringify({kind:'card', id:active.id, list_id:active.listId, board_id:active.boardId})); }catch{}
      e.dataTransfer.effectAllowed = 'move';
    }
    // Keep the native drop target stable as the lists move under it.
    const shield = document.createElement('div');
    shield.className = 'card-drop-shield';
    shield.setAttribute('aria-hidden','true');
    active.shield = shield;
    root.appendChild(shield);
    fitShield();
    // dragend still needs to stop the loop if reconciliation detached the node.
    card.addEventListener('dragend', () => { if(active?.card === card) finish(); }, {once:true});
  });
  const nativeDragOver = e => {
    const types = e.dataTransfer?.types || [];
    if(isActive()){
      e.preventDefault();
      e.stopPropagation();
      if(e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      move(e.clientX,e.clientY);
    } else if(types.includes(DND_MIME) || types.includes('text/plain')){
      // The same MIME can carry another window's card or a list.
      const target = targetAt(e.clientX,e.clientY);
      if(target && !document.querySelector('.list.dragging, .board-item.dragging')){
        e.preventDefault();
        if(e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        setNestTarget(target.nest || null);
      }
    }
  };
  root.addEventListener('dragenter', nativeDragOver, true);
  root.addEventListener('dragover', nativeDragOver, true);
  root.addEventListener('drop', e => {
    const local = isActive();
    const id = droppedCardId(e,local ? active.card : null);
    if(!id) return;
    e.preventDefault();
    e.stopPropagation();
    if(!local && active) finish();
    drop(id,targetAt(e.clientX,e.clientY));
  }, true);
  document.addEventListener('dragover', e => {
    if(!root.contains(e.target)){ point = null; stopScroll(); setNestTarget(null); }
  }, true);
  root.addEventListener('dragleave', e => {
    const box = root.getBoundingClientRect();
    if(!root.contains(e.relatedTarget) && (e.clientX <= box.left || e.clientX >= box.right ||
       e.clientY <= box.top || e.clientY >= box.bottom)){
      point = null; stopScroll(); setNestTarget(null);
    }
  }, true);
  document.addEventListener('dragend', () => { if(active || nestTarget) finish(); }, true);
  document.addEventListener('drop', e => {
    if(!root.contains(e.target) && (active || nestTarget)) finish();
  }, true);

  root.addEventListener('pointerdown', e => {
    const card = e.target.closest('.card-drag-grip')?.closest('.card');
    if(e.pointerType === 'mouse' || !e.isPrimary || !card || active || gesture) return;
    if(pendingCardMoves.has(Number(card.dataset.id))) return;
    gesture = {id:e.pointerId, x:e.clientX, y:e.clientY, card};
    root.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  root.addEventListener('pointermove', e => {
    if(gesture?.id !== e.pointerId) return;
    if(!active){
      if(Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y) < 7) return;
      if(!start(gesture.card)){ finish(); return; }
    }
    move(e.clientX,e.clientY);
  });
  root.addEventListener('pointerup', e => {
    if(gesture?.id !== e.pointerId) return;
    if(!isActive()){ finish(); return; }
    drop(active.id,targetAt(e.clientX,e.clientY));
  });
  for(const type of ['pointercancel','lostpointercapture']){
    root.addEventListener(type,e => { if(gesture?.id === e.pointerId) finish(); });
  }
  root.addEventListener('contextmenu', e => {
    if(gesture || e.target.closest('.card-drag-grip')){ e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('blur', () => { if(active || gesture || nestTarget) finish(); });
  document.addEventListener('visibilitychange', () => {
    if(document.hidden && (active || gesture || nestTarget)) finish();
  });
}

// Helpers to update local state after DnD so re-render uses fresh parent/list
function findCardInState(cardId){
  for(const [lid, arr] of state.cards.entries()){
    const idx = (arr||[]).findIndex(x => x.id === cardId);
    if(idx >= 0){ return { listId: lid, index: idx, arr, card: arr[idx] }; }
  }
  return null;
}

function droppedCardId(e, dragging){
  if(dragging) return Number(dragging.dataset.id);
  const raw = e.dataTransfer?.getData(DND_MIME);
  if(raw){
    try {
      const payload = JSON.parse(raw);
      if(payload.kind === 'card' && Number.isSafeInteger(payload.id) && payload.id > 0) return payload.id;
    } catch{}
  }
  const id = Number(/^trellolite:card:(\d+)$/.exec(e.dataTransfer?.getData('text/plain'))?.[1]);
  return Number.isSafeInteger(id) ? id : 0;
}

function redrawCardList(id){
  const container = els.lists.querySelector(`.cards[data-list-id="${id}"]`);
  if(container) renderListCardsTree(container, id);
}

function applyLocalCardMove(cardId, listId, parentId, beforeId){
  const loc = findCardInState(cardId);
  const dest = state.cards.get(listId);
  if(loc){
    loc.arr.splice(loc.index, 1);
    if(loc.listId !== listId){
      // The server moves the whole subtree. Descendants retain their pos.
      const children = new Map();
      for(const card of loc.arr){
        if(!children.has(card.parent_id)) children.set(card.parent_id, []);
        children.get(card.parent_id).push(card);
      }
      const moved = new Set([cardId]);
      for(const id of moved){
        for(const child of children.get(id) || []){ moved.add(child.id); child.list_id = listId; dest.push(child); }
      }
      if(moved.size > 1){
        state.cards.set(loc.listId, loc.arr.filter(c => !moved.has(c.id)));
        dest.sort((a,b) => a.pos - b.pos || a.id - b.id);
      }
    }
    loc.card.parent_id = parentId;
    loc.card.list_id = listId;
  }
  // The API indexes all cards in pos,id order, not just visible siblings.
  const before = dest.findIndex(c => c.id === beforeId);
  const index = before < 0 ? dest.length : before;
  if(loc){
    dest.splice(index, 0, loc.card);
    if(loc.listId !== listId) redrawCardList(loc.listId);
    redrawCardList(listId);
  }
  return index;
}

async function moveDroppedCard(cardId, listId, parentId, beforeId){
  if(pendingCardMoves.has(cardId)) return;
  const boardId = state.currentBoardId;
  const source = findCardInState(cardId); // absent for a drop from another board
  const parent = source?.card.parent_id || 0;
  const next = source?.arr[source.index + 1]?.id;
  pendingCardMoves.set(cardId, boardId);
  ++boardRequest; // invalidate even reads started before the drop
  try {
    if(parentId) setCardCollapsed(parentId, false);
    const index = applyLocalCardMove(cardId, listId, parentId, beforeId);
    // Moving across lists already detaches the root in one transaction.
    if(parent !== parentId && (parentId || source?.listId === listId)){
      await api.updateCardFields(cardId, {parent_id: parentId});
    }
    await api.moveCard(cardId, listId, index);
  } catch(err){
    if(boardId === state.currentBoardId && source && state.cards.has(source.listId)){
      applyLocalCardMove(cardId, source.listId, parent, next);
    }
    alert(t('app.errors.cant_move', {msg:err.message}));
  } finally {
    pendingCardMoves.delete(cardId);
    if(boardId === state.currentBoardId) await renderBoard(boardId);
  }
}

// Build and render hierarchical cards tree for a list into the provided container (.cards)
function renderListCardsTree(container, listId){
  if(!container || !listId) return;
  const items = (state.cards.get(listId) || []).slice();
  // Build children map by parent_id keeping original order
  const byParent = new Map();
  for(const c of items){
    const pid = Number(c.parent_id||0);
    if(!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(c);
  }
  // Clear the old tree before rendering the current order.
  container.innerHTML = '';
  const appendChildren = (parentId, parentEl) => {
    const kids = byParent.get(Number(parentId)||0) || [];
    for(const ch of kids){
      const node = renderCard(ch);
      parentEl.appendChild(node);
      const chWrap = node.querySelector('.children');
      if(chWrap) appendChildren(ch.id, chWrap);
    }
  };
  appendChildren(0, container);
}

// Create/get a share link for a card and copy it to clipboard with feedback
async function shareCard(card){
  if(!card || !card.id){ return; }
  const message = window.t?.('app.share.confirm', null, true);
  if(!await confirmDialog(message || 'Любой, у кого есть ссылка, сможет читать карточку и комментарии. Скопировать публичную ссылку?')) return;
  try{
    const res = await api.getOrCreateShare(card.id);
    const url = res && (res.url || (location.origin + '/share/' + (res.token||'')));
    if(!url){ throw new Error('no url'); }
    await copyToClipboard(url);
    // lightweight toast
    const msg = (typeof t==='function'? t('app.share.link_copied') : 'Ссылка скопирована');
    showToast(msg);
  }catch(err){
    const fallback = (typeof t==='function'? t('app.share.copy_failed',{msg: err.message}) : ('Не удалось скопировать ссылку: '+err.message));
    alert(fallback);
  }
}

// Clipboard helper with fallback
async function copyToClipboard(text){
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){
      await navigator.clipboard.writeText(String(text));
      return;
    }
  }catch{}
  // Fallback via hidden textarea
  const ta = document.createElement('textarea');
  ta.value = String(text);
  ta.style.position='fixed'; ta.style.opacity='0'; ta.style.left='-9999px'; ta.setAttribute('readonly','readonly');
  document.body.appendChild(ta); ta.select();
  try{ if(!document.execCommand('copy')) throw new Error(t('app.share.clipboard')); } finally { document.body.removeChild(ta); }
}

function showToast(message){
  const div = document.createElement('div');
  div.className = 'toast';
  div.setAttribute('role', 'status');
  div.textContent = message;
  // minimal styling inline to avoid CSS changes
  div.style.position='fixed'; div.style.bottom='16px'; div.style.left='50%'; div.style.transform='translateX(-50%)';
  div.style.background='rgba(0,0,0,0.8)'; div.style.color='#fff'; div.style.padding='8px 12px'; div.style.borderRadius='8px';
  div.style.fontSize='13px'; div.style.zIndex='10000'; div.style.pointerEvents='none';
  document.body.appendChild(div);
  setTimeout(()=>{ div.style.transition='opacity .3s ease'; div.style.opacity='0'; setTimeout(()=>div.remove(), 350); }, 900);
}
