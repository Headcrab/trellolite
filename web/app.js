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
  async setBoardIcon(id, payload){ return fetchJSON(`/api/boards/${id}`, {method:'PATCH', body:payload}) },
  async setBoardColor(id, color){ return fetchJSON(`/api/boards/${id}`, {method:'PATCH', body:{color}}) },
  async deleteBoard(id){ return fetchJSON(`/api/boards/${id}`, {method:'DELETE'}) },
  async getLists(bid){ return fetchJSON(`/api/boards/${bid}/lists`) },
  async createList(bid, title){ return fetchJSON(`/api/boards/${bid}/lists`, {method:'POST', body:{title}}) },
  async getCards(lid){ return fetchJSON(`/api/lists/${lid}/cards`) },
  async createCard(lid, title, description){ return fetchJSON(`/api/lists/${lid}/cards`, {method:'POST', body:{title, description}}) },
  async createCardAdvanced(lid, payload){ return fetchJSON(`/api/lists/${lid}/cards`, {method:'POST', body: payload}) },
  async moveCard(id, targetListId, newIndex, expected){ return fetchJSON(`/api/cards/${id}/move`, {method:'POST', body:{target_list_id: targetListId, new_index: newIndex, ...expected}}) },
  async updateList(id, payload){ return fetchJSON(`/api/lists/${id}`, {method:'PATCH', body:payload}) },
  async moveList(id, newIndex, targetBoardId){ return fetchJSON(`/api/lists/${id}/move`, {method:'POST', body:{new_index: newIndex, target_board_id: targetBoardId||0}}) },
  async deleteList(id){ return fetchJSON(`/api/lists/${id}`, {method:'DELETE'}) },
  async getComments(cardId){ return fetchJSON(`/api/cards/${cardId}/comments`) },
  async editComment(cardId, id, body){ return fetchJSON(`/api/cards/${cardId}/comments/${id}`, {method:'PATCH', body:{body}}) },
  async addComment(cardId, body){ return fetchJSON(`/api/cards/${cardId}/comments`, {method:'POST', body:{body}}) },
  async updateCardFields(id, payload){ return fetchJSON(`/api/cards/${id}`, {method:'PATCH', body:payload}) },
  async deleteCard(id){ return fetchJSON(`/api/cards/${id}`, {method:'DELETE'}) },
  async moveBoard(id, anchorId, after){ return fetchJSON('/api/boards/'+id+'/move', {method:'POST', body:{anchor_id:anchorId, after}}) },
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
      if(j?.code === 'stale_move') msg = t('app.ctx.move_stale');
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
    const error=new Error(msg);error.status=res.status;throw error;
  }
  if(res.status === 204) return null;
  // some backends may send empty body with 200; guard json parse
  const text = await res.text();
  if(!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

const state = { boards: [], currentBoardId: null, boardMembers: new Map(), lists: [], cards: new Map(), currentCard: null, groupCards: false, user: null, searchQuery: '', duplicationInProgress: false };
const DND_MIME = 'application/x-trellolite';
const el = (id) => document.getElementById(id);
const els = { boards: el('boards'), boardTitle: el('boardTitle'), lists: el('lists'),
  dlgBoard: el('dlgBoard'), formBoard: el('formBoard'), dlgList: el('dlgList'),
  formList: el('formList'), dlgCard: el('dlgCard'), formCard: el('formCard'),
  cardTitle: el('cardTitle'), cardDescription: el('cardDescription'), cardDueAt: el('cardDueAt'),
  btnNewBoard: el('btnNewBoard'), btnNewList: el('btnNewList'),
  btnDeleteBoard: el('btnDeleteBoard'),
  dlgCardView: el('dlgCardView'), cvTitle: el('cvTitle'), cvDescription: el('cvDescription'),
  cardAssignee: el('cardAssignee'), cardPriority: el('cardPriority'), cvPriority: el('cvPriority'),
  cvAssignee: el('cvAssignee'), cvDueAt: el('cvDueAt'), cvComments: el('cvComments'), cvCommentText: el('cvCommentText'),
  btnAddComment: el('btnAddComment'), btnCloseCardView: el('btnCloseCardView'), btnSaveCardView: el('btnSaveCardView'),
  dlgConfirm: el('dlgConfirm'), formConfirm: el('formConfirm'), confirmMessage: el('confirmMessage'),
  dlgColor: el('dlgColor'), formColor: el('formColor'), colorCustom: el('colorCustom'),
  dlgInput: el('dlgInput'), formInput: el('formInput'), inputTitle: el('inputTitle'), inputLabel: el('inputLabel'), inputValue: el('inputValue'),
  dlgSelect: el('dlgSelect'), formSelect: el('formSelect'), selectTitle: el('selectTitle'), selectLabel: el('selectLabel'), selectControl: el('selectControl'),
  dlgDateTime: el('dlgDateTime'), dtMonth: el('dtMonth'), dtGrid: el('dtGrid'), dtPrev: el('dtPrev'), dtNext: el('dtNext'), dtHour: el('dtHour'), dtMinute: el('dtMinute'), btnDtOk: el('btnDtOk'), btnDtCancel: el('btnDtCancel'), btnDtClear: el('btnDtClear'), cardDueAt: el('cardDueAt') };

// On narrow screens the board picker replaces the canvas. Keep its state
// independent from the user's desktop preference, including on rotation.
const narrow = window.matchMedia('(max-width: 760px)');
const mobileSidebarActions = el('mobileSidebarActions');

function bindSidebarLayout(){
  // Move existing controls rather than cloning state, listeners, IDs or links.
  // Placeholders return each control to its exact desktop position on rotation.
  const controls = [
    [el('scopeMine').parentElement, el('mobileSidebarTools')],
    ...['btnBoardFolders','btnAllAnalytics','btnNewBoard'].map(id=>[el(id), el('mobileSidebarTools')]),
    ...['miSettings','btnLogout'].map(id=>[el(id), el('mobileSidebarAccount')])
  ].map(([node, area])=>({node, area, home:document.createComment('desktop sidebar control'), role:node.getAttribute('role')}));
  function arrange(){
    const sidebarToggle = el('btnSidebarToggle');
    const active = document.activeElement;
    const wasInNavigation = el('boardNav').contains(active) || el('userMenu').contains(active);
    for(const {node, area, home, role} of controls){
      if(narrow.matches && !home.parentNode){
        node.before(home);
        area.append(node);
        if(role === 'menuitem') node.removeAttribute('role');
      }else if(!narrow.matches && home.parentNode){
        home.replaceWith(node);
        if(role === 'menuitem') node.setAttribute('role', role);
      }
    }
    el('userMenu').open = false;
    mobileSidebarActions.open = false;
    restoreSidebar();
    if(wasInNavigation) sidebarToggle.focus();
  }
  arrange();
  narrow.addEventListener('change', arrange);
}
function applySidebarState(collapsed){
  el('app').classList.toggle('sidebar-collapsed', collapsed);
  if(narrow.matches && collapsed) mobileSidebarActions.open = false;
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
  let saved;
  try{ saved = localStorage.getItem('theme'); }catch{}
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

const existingDescription = bindDescriptionEditor(els.cvDescription, 'cvMdToggle');
const newDescription = bindDescriptionEditor(els.cardDescription, 'cardMdToggle');
bindListScrollCues();
init();


function bindListScrollCues(){
  const root = els.lists;
  const left = el('listScrollLeft');
  const right = el('listScrollRight');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const slack = 1; // Ignore subpixel clipping at fractional zoom levels.
  let frame = 0;
  function viewport(){
    const box = root.getBoundingClientRect();
    if(!root.clientWidth || !root.offsetWidth) return null;
    const scale = box.width / root.offsetWidth;
    const start = box.left + root.clientLeft * scale;
    return {start, end:start + root.clientWidth * scale, scale};
  }
  function visibleColumnRects(){
    return [...root.querySelectorAll(':scope > section.list[data-id]')]
      .map(column => column.getBoundingClientRect()).filter(rect => rect.width > 0);
  }
  function sync(){
    frame = 0;
    let showLeft = false, showRight = false;
    const clip = viewport();
    if(clip){
      // Scrollable padding (or an overflowing child) is not another column.
      for(const rect of visibleColumnRects()){
        if(rect.left < clip.start - slack) showLeft = true;
        if(rect.right > clip.end + slack) showRight = true;
        if(showLeft && showRight) break;
      }
    }
    // Keep keyboard users on the board if their focused arrow reaches the edge.
    if((!showLeft && document.activeElement === left) || (!showRight && document.activeElement === right)){
      root.focus({preventScroll:true});
    }
    left.hidden = !showLeft;
    right.hidden = !showRight;
  }
  function schedule(){ if(!frame) frame = requestAnimationFrame(sync); }
  function step(direction){
    const clip = viewport();
    if(!clip) return;
    const align = clip.start + parseFloat(getComputedStyle(root).paddingLeft) * clip.scale;
    const columns = visibleColumnRects();
    if(direction < 0) columns.reverse();
    // Advance one column, retaining context when several columns fit.
    const column = columns.find(rect => direction * (rect.left - align) > slack);
    const delta = column ? (column.left - align) / clip.scale : 0;
    root.scrollBy({left: delta || direction * root.clientWidth, behavior: reducedMotion.matches ? 'instant' : 'smooth'});
    schedule();
  }
  left.addEventListener('click', () => step(-1));
  right.addEventListener('click', () => step(1));
  root.addEventListener('scroll', schedule, {passive:true});
  new ResizeObserver(schedule).observe(root);
  new MutationObserver(schedule).observe(root, {childList:true});
  schedule();
}

const settingsBoardView = 'trellolite.settings.board-view';
function rememberBoardView(){
  const {currentBoardId, user} = state;
  if(!user || els.lists.dataset.renderedBoard !== String(currentBoardId)) return;
  try{
    const columns = [...els.lists.querySelectorAll('.list > .cards')].slice(0,100)
      .map(node=>[node.dataset.listId,node.scrollTop]);
    sessionStorage.setItem(settingsBoardView, JSON.stringify({
      board:currentBoardId, user:user.id, left:els.lists.scrollLeft, columns
    }));
  }catch{}
}
function restoreBoardView(requested){
  try{
    const saved = sessionStorage.getItem(settingsBoardView);
    sessionStorage.removeItem(settingsBoardView);
    if(!saved || !requested || requested !== state.currentBoardId) return;
    const view = JSON.parse(saved);
    if(view.user !== state.user.id || view.board !== requested) return;
    const offsets = new Map(view.columns);
    for(const node of els.lists.querySelectorAll('.list > .cards')){
      const top = offsets.get(node.dataset.listId);
      if(Number.isFinite(top)) node.scrollTop = top;
    }
    if(Number.isFinite(view.left)) els.lists.scrollLeft = view.left;
  }catch{}
}

async function init(){
  function applyPreferences(){
    setTheme(getPreferredTheme());
    const groupCards = cardGrouping.enabled(state.user?.id);
    if (state.groupCards !== groupCards) {
      state.groupCards = groupCards;
      for (const list of state.lists) redrawCardList(list.id);
    }
    try{
      for(const pref of ['size','font']){
        document.documentElement.style.setProperty('--card-title-' + pref, localStorage.getItem('pref_card_title_' + pref) || '');
      }
    }catch{}
  }
  applyPreferences();
  window.addEventListener('pageshow', e => { if(e.persisted) applyPreferences(); });
  window.addEventListener('storage', applyPreferences);
  bindSidebarLayout();
  const btnSidebar = el('btnSidebarToggle');
  btnSidebar.addEventListener('click', () => {
    const collapsed = btnSidebar.getAttribute('aria-expanded') === 'true';
    applySidebarState(collapsed);
    if(narrow.matches){
      if(!collapsed) el('sidebarBoardsLabel').focus({preventScroll:true});
    }else{
      try{ localStorage.setItem('sidebarCollapsed', JSON.stringify(collapsed)); }catch{}
    }
  });
  el('boardNav').addEventListener('keydown', e => {
    if(e.key === 'Escape' && !e.defaultPrevented) closeBoardPicker();
  });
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
  // Keep the board filter local; card previews are scoped by the server.
  cardSearch.bind(el('q'), {
    filter(value){
      state.searchQuery = value.trim().toLowerCase();
      el('openByCode').hidden = !cardRefs.normalize(value);
      renderBoardsList();
    },
    showBoards: () => applySidebarState(false),
    focusBoard(){ const row = els.boards.querySelector('.t'); row?.focus(); return !!row; },
    closeBoards: closeBoardPicker,
  });

  // Try to fetch current user; if not authorized, redirect to login (no anonymous access)
  try {
    const me = await api.me();
    state.user = me && me.user ? me.user : null;
    state.groupCards = cardGrouping.enabled(state.user?.id);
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
  let targetBoard = Number(settingsNav.board(params.get('board'))), ref;
  const unavailable = () => cardSearch.notice(t('app.refs.unavailable'));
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
  await refreshBoards(targetBoard);
  restoreBoardView(requestedCode || params.has('card') ? 0 : targetBoard);
  bindUI(); setupContextMenu();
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
  connectBoardCatalog();
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)resumeWorkspace()});
  window.addEventListener('pageshow',e=>{if(e.persisted)resumeWorkspace()});
}

function bindUI(){
  setupActionHints();
  el('miSettings').addEventListener('click', () => {
    // The canvas is display:none while the narrow picker is shown. Restore it
    // before reading offsets so the existing settings return can keep the view.
    if(narrow.matches) closeBoardPicker();
    rememberBoardView();
  });
  const btnLogout = document.getElementById('btnLogout');
  if(btnLogout){ btnLogout.addEventListener('click', async () => { try { await api.logout(); location.href = '/web/login.html'; } catch(e){ popupUI.error((typeof t==='function'? t('app.errors.cant_save',{msg:e.message}) : ('Не удалось выйти: '+e.message))); } }); }
  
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
  catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось создать проект: ' + err.message)); }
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
  } catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось создать список: ' + err.message)); }
    } else { els.formList.reset(); }
  });
  els.dlgList.querySelector('button[value="cancel"][type="button"]').addEventListener('click', () => { els.formList.reset(); els.dlgList.close('cancel'); });

  // A failed response may not mean the create was rolled back. Keep the
  // original request and retry with the same key, never with a second card.
  const cardForm=els.formCard, createStatus=el('cardFormStatus');
  const createButton=cardForm.querySelector('button[type="submit"]');
  const closeButtons=[el('btnCloseCardDialog'),el('btnCancelCardDialog')];
  let createAttempt, creating=false, uncertain=false;
  function updateCreateState(){
    for(const child of cardForm.children){
      if(!child.matches('.form-actions,[role="status"]'))child.inert=creating||uncertain;
    }
    for(const control of closeButtons)control.disabled=creating;
    createButton.disabled=creating;
    createButton.textContent=uncertain?t('attachments.createRetry'):t('app.dialogs.card.create');
  }
  async function cancelCreate(event){
    event?.preventDefault();
    if(creating)return;
    if(uncertain && !await confirmDialog(t('attachments.createCloseUnknown')))return;
    els.dlgCard.close();
  }
  for(const control of closeButtons)control.addEventListener('click',cancelCreate);
  els.dlgCard.addEventListener('cancel',cancelCreate);
  els.dlgCard.addEventListener('close',()=>{
    cardForm.reset();
    delete cardForm.dataset.listId;
    createAttempt=undefined;uncertain=false;
    createStatus.textContent='';
    updateCreateState();
  });
  cardForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if(creating||!els.dlgCard.open)return;
    if(!createAttempt){
      const fd=new FormData(cardForm), title=fd.get('title').trim();
      const listId=Number(cardForm.dataset.listId);
      const selected=cardFiles.newFileSelection();
      if(!title||!listId||selected.invalid)return;
      const fields={...assignmentChanges(els.cardAssignee),...dueDateChange(els.cardDueAt)};
      if(+els.cardPriority.value) fields.priority = +els.cardPriority.value;
      createAttempt={listId,file:selected.file,key:selected.file?crypto.randomUUID():null,
        payload:{title,description:fd.get('description')||'',description_is_md:true,...fields}};
    }
    const attempt=createAttempt, board=state.currentBoardId;
    creating=true;createStatus.textContent='';updateCreateState();
    try{
      if(attempt.file)await cardFiles.createWithFile(attempt);
      else await api.createCardAdvanced(attempt.listId,attempt.payload);
    }catch(err){
      if(attempt.file && (uncertain||!err.rejected)){
        uncertain=true;createStatus.textContent=t('attachments.createUnknown');
      }else{
        createAttempt=undefined;
        createStatus.textContent=err.message;
      }
      creating=false;updateCreateState();return;
    }
    creating=false;
    els.dlgCard.close();
    if(state.currentBoardId===board)await renderBoard(board);
  });

  bindTitle(els.boardTitle, () => {
    const board = state.boards.find(b => b.id === state.currentBoardId);
    renameBoard(board, els.boardTitle);
  });
  els.btnDeleteBoard.addEventListener('click', async () => {
    if(!state.currentBoardId) return;
    const ok = await confirmDialog('Удалить текущую доску безвозвратно?');
    if(!ok) return;
    try { await api.deleteBoard(state.currentBoardId); await refreshBoards(); }
  catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить доску: ' + err.message)); }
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
  popupUI.error(typeof t==='function'? t('app.errors.failed') : 'Только владелец доски может управлять доступом.');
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
  cardFiles.bind();
  els.dlgCardView.addEventListener('close', () => {
    cardFiles.close();
    if(new URLSearchParams(location.search).has('card')){
      history.replaceState(null,'',state.currentBoardId?'/?board='+state.currentBoardId:'/');
    }
  });
  els.btnCloseCardView.addEventListener('click', () => els.dlgCardView.close());
  for(const field of [els.cvTitle, els.cvDescription]) field.addEventListener('input', syncCardEditActions);
  els.cvAssignee.addEventListener('change', syncCardEditActions);
  els.cvPriority.addEventListener('change', syncCardEditActions);
  el('cvCardBody').addEventListener('focusin', () => requestAnimationFrame(keepCardFieldVisible));
  if(window.visualViewport){
    for(const event of ['resize','scroll']) window.visualViewport.addEventListener(event, syncCardViewport);
  }else{
    window.addEventListener('resize', syncCardViewport);
  }
  els.btnSaveCardView.addEventListener('click', async () => {
    const c = state.currentCard; if(!c) return;
    const payload = {};
    const title = els.cvTitle.value.trim(); if(title && title !== c.title) payload.title = title;
    // Preview/edit is transient UI state. Do not rewrite legacy flags or
    // whitespace when someone just opens the card or changes another field.
    const description = els.cvDescription.value;
    if(description !== (c.description || '').replace(/\r\n?/g, '\n')){
      payload.description = description;
      payload.description_is_md = true;
    }
    if(els.btnSaveCardView.disabled) return;
    Object.assign(payload, assignmentChanges(els.cvAssignee), dueDateChange(els.cvDueAt));
    if(+els.cvPriority.value !== (c.priority || 0)) payload.priority = +els.cvPriority.value;
    if(Object.keys(payload).length===0){ els.dlgCardView.close(); return; }
    els.btnSaveCardView.disabled = true;
    try {
      await api.updateCardFields(c.id, payload);
      if(state.currentCard === c) els.dlgCardView.close();
      renderBoard(state.currentBoardId);
    } catch(err){ popupUI.error(t('app.errors.cant_save',{msg: err.message})); }
    finally { els.btnSaveCardView.disabled = false; }
  });
  els.btnAddComment.addEventListener('click', async () => {
    const c = state.currentCard, composer = cardFiles.composer();
    if(!c || !composer || !els.dlgCardView.open || els.btnAddComment.disabled) return;
    const body = els.cvCommentText.value.trim();
    if(!body){
      if(composer.draft){cardFiles.commentError(t('attachments.caption'));els.cvCommentText.focus();}
      return;
    }
    cardFiles.sending(composer, true);
    try {
      if(composer.draft) await cardFiles.commit(composer,body);
      else await api.addComment(c.id,body);
      if(cardFiles.composer()===composer && els.dlgCardView.open){
        els.cvCommentText.value='';
        cardFiles.committed(composer);
        await loadComments(c.id);
      }
    } catch(err){
      if(cardFiles.composer()===composer) cardFiles.commentError(err.message);
      else cardFiles.discard(composer.draft);
    } finally {cardFiles.sending(composer,false);}
  });

  // Swatches, custom input and "No color" edit the same draft. Only OK commits it.
  const colorNone = el('colorNone'), colorCancel = el('colorCancel');
  const colorError = el('colorCustomError'), colorPreview = el('colorCustomPreview');
  const swatches = Array.from(els.formColor.querySelectorAll('.swatch'));
  function syncColorDraft(){
    const color = normalizeColorDraft(els.colorCustom.value);
    colorPreview.style.setProperty('--preview-color', color || 'transparent');
    for(const swatch of swatches){
      swatch.setAttribute('aria-pressed', String(color?.toLowerCase() === swatch.dataset.color));
    }
    colorNone.setAttribute('aria-pressed', String(color === ''));
    colorError.textContent = '';
    els.colorCustom.removeAttribute('aria-invalid');
  }
  const chooseColor = value => {
    els.colorCustom.value = value;
    syncColorDraft();
  };
  for(const swatch of swatches) swatch.addEventListener('click', () => chooseColor(swatch.dataset.color));
  colorNone.addEventListener('click', () => chooseColor(''));
  colorCancel.addEventListener('click', () => finishColorDraft());
  els.dlgColor.addEventListener('cancel', event => {
    event.preventDefault();
    finishColorDraft();
  });
  els.colorCustom.addEventListener('input', syncColorDraft);
  els.formColor.addEventListener('submit', event => {
    event.preventDefault();
    const color = normalizeColorDraft(els.colorCustom.value);
    if(color === undefined){
      colorError.textContent = t('app.dialogs.color.invalid');
      els.colorCustom.setAttribute('aria-invalid','true');
      els.colorCustom.focus();
    }else{
      finishColorDraft(color);
    }
  });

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
      if(iso !== undefined){
        setCardDate(inputEl, iso);
        if(inputEl === els.cvDueAt) syncCardEditActions();
      }
      if(inputEl.closest('dialog')?.open) inputEl.focus({preventScroll:true});
    });
  };
  el('btnEditCardIcon').addEventListener('click',()=>editObjectIcon('card',state.currentCard));
  el('btnBoardIcon').addEventListener('click',()=>editObjectIcon('board',state.boards.find(b=>b.id===state.currentBoardId)));
  el('btnEditCardTitle').addEventListener('click', () => setCardTitleEditing(els.cvTitle.hidden));
  bindActivation(el('dlgCardViewHeading'), () => setCardTitleEditing(true));
  els.cvTitle.addEventListener('keydown', e => {
    if(e.key === 'Enter' && !e.isComposing && !e.repeat){
      e.preventDefault();
      els.btnSaveCardView.click();
    }
  });
  els.cvTitle.addEventListener('input', () => {
    objectIcons.text(el('dlgCardViewHeading'),els.cvTitle.value.trim() || state.currentCard?.title || t('app.dialogs.card.edit'),state.currentCard);
  });
  [els.cardDueAt, els.cvDueAt].forEach(bindDtInput);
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
      list.replaceChildren();
      const tr = key => t('app.groups_panel.' + key);
      const section = (key, title) => {
        const section = document.createElement('section');
        const heading = document.createElement('h4');
        heading.id = 'group-panel-' + key;
        heading.textContent = tr(title);
        section.className = 'group-panel-section';
        section.setAttribute('aria-labelledby', heading.id);
        section.append(heading);
        list.append(section);
        return section;
      };
      const muted = message => {
        const node = document.createElement('p');
        node.className = 'muted';
        node.textContent = tr(message);
        return node;
      };

      const creation = section('new','new_title');
      const tools = document.createElement('div');
      tools.className = 'group-panel-tools';
      const input = document.createElement('input');
      input.id = 'gpNewGroupNameUser';
      input.placeholder = tr('name_placeholder');
      input.setAttribute('aria-label', input.placeholder);
      input.setAttribute('aria-describedby', 'group-panel-create-hint');
      const create = document.createElement('button');
      create.type = 'button';
      create.id = 'gpBtnCreateGroupUser';
      create.className = 'btn primary';
      create.textContent = tr('create');
      const hint = muted('hint');
      hint.id = 'group-panel-create-hint';
      tools.append(input,create);
      creation.append(tools,hint);

      const groups = mine || [];
      const renderSection = (key, title, empty, items, manager) => {
        const panel = section(key, title);
        if(!items.length){
          panel.append(muted(empty));
          return;
        }
        const itemsList = document.createElement('ul');
        itemsList.className = 'group-panel-items';
        itemsList.setAttribute('role','list');
        itemsList.setAttribute('aria-labelledby','group-panel-' + key);
        for(const group of items){
          const row = document.createElement('li');
          row.className = 'group-row' + (manager ? ' group-manager-row' : '');
          const label = document.createElement('span');
          label.dataset.groupName = '';
          label.innerHTML = `<svg aria-hidden="true"><use href="#i-${manager ? 'users' : 'user'}"></use></svg>`;
          label.append(group.name);
          const actions = document.createElement('div');
          actions.className = 'group-manager-actions';
          const addAction = (action,label) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn';
            button.dataset.act = action;
            button.dataset.id = group.id;
            button.textContent = label;
            actions.append(button);
          };
          if(manager){
            addAction('users',tr('users_btn'));
            if(state.user?.email_verified !== false) addAction('agents',t('app.group_agents.manage'));
            addAction('del',tr('delete_btn'));
          }else{
            addAction('leave',tr('leave_btn'));
          }
          row.append(label,actions);
          itemsList.append(row);
        }
        panel.append(itemsList);
      };
      renderSection('managed','admin_title','admin_empty',groups.filter(g => (g.role||0) >= 2),true);
      renderSection('member','member_title','member_empty',groups.filter(g => (g.role||0) < 2),false);
    } catch(err){ list.textContent = (typeof t==='function'? t('app.dialogs.members.status.error',{msg: err.message}) : ('Ошибка: ' + err.message)); }
  };


  const wireUserCreate = () => {
    const userNameEl = document.getElementById('gpNewGroupNameUser');
    const userBtn = document.getElementById('gpBtnCreateGroupUser');
    if(userBtn){
      userBtn.onclick = async () => {
        const name = (userNameEl.value||'').trim(); if(!name) return;
        try {
          await api.createMyGroup(name);
          await rerender();
          if(dlg.open) el('gpNewGroupNameUser')?.focus();
        }
  catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось создать группу: ' + err.message)); }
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
  }catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить: '+err.message)); }
    }
    if(btn.dataset.act==='agents'){
      const name = btn.closest('.group-manager-row')?.querySelector('[data-group-name]')?.textContent;
      window.groupAgents.open(id, name);
    }
    if(btn.dataset.act==='users'){
      // Открыть диалог управления участниками; если не админ системы — используем self-эндпоинты в обёртке
      openMembersDialogSelf(id);
    }
    if(btn.dataset.act==='leave'){
  const ok = await confirmDialog(typeof t==='function'? t('app.groups_panel.confirm_leave') : 'Покинуть эту группу?'); if(!ok) return;
      try { await api.myLeaveGroup(id); await rerender(); }
  catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось выйти из группы: ' + err.message)); }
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
  if(btn.dataset.act==='add'){ try{ await api.myAddUserToGroup(groupId, uid); await searchAndRender(); }catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось добавить: '+err.message)); } }
  if(btn.dataset.act==='rm'){ try{ await api.myRemoveUserFromGroup(groupId, uid); await searchAndRender(); }catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось убрать: '+err.message)); } }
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
  if(btn.dataset.act==='add'){ try{ await api.adminAddUserToGroup(groupId, uid); await searchAndRender(); }catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось добавить: '+err.message)); } }
  if(btn.dataset.act==='rm'){ try{ await api.adminRemoveUserFromGroup(groupId, uid); await searchAndRender(); }catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось убрать: '+err.message)); } }
  };
  // Debounced search
  let t; inp.oninput = () => { clearTimeout(t); t = setTimeout(searchAndRender, 250); };
  dlg.returnValue=''; dlg.showModal();
  renderMembers();
}

function updateUserBar(){
  // Update avatar letter in topbar
  const avEl = document.querySelector('.topbar .avatar');
  if(avEl){
    const src = (state.user && (state.user.name || state.user.email)) || '';
    const letter = (src.trim().charAt(0).toUpperCase() || 'U');
    avEl.textContent = letter;
  }
}

// One viewport-bound hint for both static toolbar and dynamically rendered actions.
function setupActionHints(){
  const selector = '.boards-header .icon, #boardHeader .icon, .list > header .icon, .btn-card-menu, button.color-trigger';
  const hint = document.createElement('div');
  hint.className = 'action-hint';
  hint.setAttribute('role','tooltip');
  hint.hidden = true;
  document.body.appendChild(hint);
  let timer;
  function hide(){ clearTimeout(timer); hint.hidden = true; }
  function show(button, source='mouse'){
    hide();
    hint.textContent = button.getAttribute('aria-label');
    if(button.classList.contains('color-trigger') && source !== 'keyboard'){
      hint.textContent += ' · ' + t(source === 'touch' ? 'app.ctx.double_tap' : 'app.ctx.double_click');
    }
    hint.hidden = false;
    const rect = button.getBoundingClientRect();
    const left = rect.left + (rect.width - hint.offsetWidth) / 2;
    hint.style.left = Math.max(8, Math.min(left, innerWidth - hint.offsetWidth - 8)) + 'px';
    hint.style.top = (rect.bottom + hint.offsetHeight + 12 < innerHeight ? rect.bottom + 6 : rect.top - hint.offsetHeight - 6) + 'px';
    if(source === 'touch') timer = setTimeout(hide, 1800);
  }
  document.addEventListener('pointerover', e => {
    const button = e.target.closest(selector);
    if(button && e.pointerType !== 'touch' && !e.buttons && !button.contains(e.relatedTarget)) show(button);
  });
  document.addEventListener('pointerout', e => {
    const button = e.target.closest(selector);
    if(button && !button.contains(e.relatedTarget)) hide();
  });
  document.addEventListener('focusin', e => {
    if(e.target.matches(selector) && e.target.matches(':focus-visible')) show(e.target,'keyboard');
  });
  document.addEventListener('click', e => {
    const button = e.target.closest('button.color-trigger');
    if(button && e.pointerType === 'touch' && !els.dlgColor.open) show(button,'touch');
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', e => { if(e.key === 'Escape') hide(); });
  window.addEventListener('resize', hide);
  window.addEventListener('scroll', hide, true);
}

// A drag must not count as a tap (including the first of two taps). Some
// mobile browsers dispatch click rather than dblclick even on a quick pair.
let pendingBoardClick, lastTap, blockedPointer = false;
function cancelActivation(){
  clearTimeout(pendingBoardClick);
  lastTap = null;
}
function blockDragClick(){
  cancelActivation();
  blockedPointer = true;
}
document.addEventListener('pointerdown', e => {
  blockedPointer = false;
  clearTimeout(pendingBoardClick);
  if(!lastTap?.node.contains(e.target)) lastTap = null;
}, true);
document.addEventListener('dragstart', blockDragClick, true);
document.addEventListener('pointercancel', cancelActivation, true);
document.addEventListener('keydown', cancelActivation, true);
for(const name of ['click','dblclick']){
  document.addEventListener(name, e => {
    if(blockedPointer && e.detail && e.target.closest('#app')){
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}

function bindActivation(node, double, single, accepts = () => true){
  let tappedAt = -Infinity;
  node.addEventListener('click', e => {
    if(!accepts(e)) return;
    if(!e.detail){ (single || double)(); return; } // keyboard / accessibility
    const touch = e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents;
    if(touch && lastTap?.node === node && e.timeStamp - lastTap.time < 420){
      cancelActivation();
      tappedAt = e.timeStamp;
      double();
      return;
    }
    if(touch) lastTap = {node, time:e.timeStamp};
    if(single) pendingBoardClick = setTimeout(() => {
      if(node.isConnected) single();
    }, touch ? 425 : 340);
  });
  node.addEventListener('dblclick', e => {
    if(!accepts(e)) return;
    cancelActivation();
    // Chromium can synthesize a dblclick just after the second touch click.
    if(e.timeStamp - tappedAt > 100) double();
  });
}

function bindColorTrigger(button, edit){
  bindActivation(button, () => { if(!els.dlgColor.open) edit(); });
}
function bindTitle(node, edit, select){
  bindActivation(node, edit, select);
  node.addEventListener('keydown', e => {
    if(e.key === 'F2' || (!select && ['Enter', ' '].includes(e.key))){
      e.preventDefault();
      edit();
    }
  });
}

// Use plain text throughout. A transient sibling input preserves the clickable
// control's semantics and the original title when the edit is cancelled.
function editTitle(node, label, value, save){
  if(!node.isConnected || node.hidden) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'title-editor';
  input.setAttribute('aria-label', label);
  input.value = value;
  node.hidden = true;
  node.after(input);
  let cancel = false;
  input.addEventListener('keydown', e => {
    if(e.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
    e.stopPropagation();
    e.preventDefault();
    cancel = e.key === 'Escape';
    input.blur();
    node.focus({preventScroll:true});
  });
  input.addEventListener('blur', async () => {
    const name = input.value.trim();
    input.remove();
    node.hidden = false;
    if(cancel || !name || name === value) return;
    try { await save(name); }
    catch(err){ popupUI.error(t('app.errors.cant_save', {msg:err.message})); }
  }, {once:true});
  input.focus();
  input.select();
}
function renameBoard(board, node){
  if(!board?.created_by || board.created_by !== state.user?.id) return;
  editTitle(node, t('app.ctx.rename_board'), board.title, async name => {
    await api.updateBoard(board.id, name);
    const current = state.boards.find(b => b.id === board.id);
    if(current) current.title = name;
    const row = els.boards.querySelector('[data-id="' + board.id + '"] .t');
    if(row)row.title=row.textContent=name;
    if(board.id === state.currentBoardId){els.boardTitle.title=name;objectIcons.text(els.boardTitle,name,current||board)}
    if(state.searchQuery) renderBoardsList();
  });
}

function renameList(list, node){
  if(!list || !node) return;
  editTitle(node, t('app.ctx.rename_list'), list.title, async name => {
    await api.updateList(list.id, {title:name});
    list.title=node.textContent=name;
  });
}

async function editCardColor(card){
  const color = await pickColor(card.color || '');
  if(color === undefined) return;
  try {
    await api.updateCardFields(card.id, {color});
    // An SSE refresh can replace both the original node and its card during a save.
    const current = findCardInState(card.id)?.card;
    if(!current) return;
    current.color = color;
    const node = els.lists.querySelector(`.card[data-id="${card.id}"]`);
    if(color) node?.style.setProperty('--clr', color);
    else node?.style.removeProperty('--clr');
  } catch(err){ popupUI.error(t('app.errors.cant_save',{msg:err.message})); }
}

async function editListColor(l, col){
  const color = await pickColor(l.color || '');
  if(color === undefined) return;
  try {
    await api.updateList(l.id, {color});
    l.color = color;
    if(color) col.style.setProperty('--clr', color);
    else col.style.removeProperty('--clr');
  } catch(err){ popupUI.error(t('app.errors.cant_save',{msg:err.message})); }
}

async function editBoardColor(b, li){
  if(!b?.created_by || b.created_by !== state.user?.id) return;
  const color = await pickColor(b.color || '');
  if(color === undefined) return;
  try {
    await api.setBoardColor(b.id, color);
    b.color = color;
    if(color) li.style.setProperty('--clr', color);
    else li.style.removeProperty('--clr');
  } catch(err){ popupUI.error(t('app.errors.cant_save',{msg:err.message})); }
}

// Metadata is committed independently of the legacy color marker and card drafts.
async function editObjectIcon(kind,item){
  if(!item || (kind==='board'&&item.created_by!==state.user?.id))return;
  const boardTitle=kind==='list'?state.boards.find(b=>b.id===state.currentBoardId)?.title:'';
  const change=await objectIcons.choose(item,kind,boardTitle);
  if(!change)return;
  try{
    if(kind==='board'){
      await api.setBoardIcon(item.id,change);
      const current=state.boards.find(b=>b.id===item.id);if(current)Object.assign(current,change);
      renderBoardsList();
      if(state.currentBoardId===item.id)objectIcons.decorate(els.boardTitle,change);
    }else if(kind==='list'){
      await api.updateList(item.id,change);
      const current=state.lists.find(l=>l.id===item.id);if(current)Object.assign(current,change);
      objectIcons.decorate(els.lists.querySelector(`.list[data-id="${item.id}"] > header .list-dot`),change);
    }else{
      await api.updateCardFields(item.id,change);
      const current=findCardInState(item.id)?.card;if(current)Object.assign(current,change);
      objectIcons.decorate(els.lists.querySelector(`.card[data-id="${item.id}"] > .card-dot`),change);
      if(state.currentCard?.id===item.id){Object.assign(state.currentCard,change);objectIcons.decorate(el('dlgCardViewHeading'),change)}
    }
  }catch(err){popupUI.error(t('app.errors.cant_save',{msg:err.message}))}
}

// ---- Context menu ----
let ctxMenuEl, menuTrigger;
function closeContextMenu(restoreFocus=false){
  ctxMenuEl.style.display = 'none';
  ctxMenuEl.replaceChildren();
  menuTrigger?.setAttribute('aria-expanded','false');
  if(restoreFocus) menuTrigger?.focus({preventScroll:true});
  menuTrigger = null;
}
function setupContextMenu(){
  // Create menu element once
  ctxMenuEl = document.createElement('div');
  ctxMenuEl.className = 'ctx-menu';
  ctxMenuEl.style.display = 'none';
  document.body.appendChild(ctxMenuEl);

  document.addEventListener('click', e => {
    if(ctxMenuEl.contains(e.target)) return;
    const button = e.target.closest('.btn-list-menu, .btn-card-menu');
    const wasOpen = button && button === menuTrigger;
    closeContextMenu();
    if(!button || wasOpen) return;
    const rect = button.getBoundingClientRect();
    const items = buildContextMenuItems(e);
    if(items.length) renderContextMenu(items, rect.right, rect.bottom+4, button);
  });
  window.addEventListener('resize', () => closeContextMenu());
  window.addEventListener('scroll', e => {
    if(!ctxMenuEl.firstChild || (e.target instanceof Node && ctxMenuEl.contains(e.target))) return;
    // A queued scroll from a closed dialog cannot move this menu's anchor.
    const dialog = e.target instanceof Element ? e.target.closest('dialog') : null;
    if(dialog && !dialog.open) return;
    closeContextMenu();
  }, true);
  document.addEventListener('keydown', e => { if(e.key === 'Escape') closeContextMenu(true); });
  // Keyboard navigation inside menu
  ctxMenuEl.addEventListener('keydown', (e) => {
    const items = [...ctxMenuEl.querySelectorAll('li[role^=menuitem]:not(.disabled)')];
    if(items.length === 0) return;
    const active = document.activeElement && document.activeElement.closest('.ctx-menu li');
    let idx = items.indexOf(active);
    if(e.key === 'Tab'){ closeContextMenu(true); return; }
    if(active?.dataset.sortMode && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')){
      const modes = items.filter(el => el.dataset.sortMode);
      const step = e.key === 'ArrowRight' ? 1 : -1;
      e.preventDefault(); modes[(modes.indexOf(active)+step+modes.length)%modes.length].focus();
    } else if(e.key === 'ArrowDown'){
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

  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // Build items based on target
    closeContextMenu();
    const items = buildContextMenuItems(e);
    if(!items || !items.length) return;
    renderContextMenu(items, e.clientX, e.clientY);
  });
}

function renderContextMenu(items, x, y, trigger){
  menuTrigger = trigger;
  trigger?.setAttribute('aria-expanded','true');
  const ul = document.createElement('ul');
  ul.setAttribute('role', 'menu');
  for(const it of items){
    if(it.type === 'separator' || it.label === '---'){
      const hr = document.createElement('li'); hr.className = 'sep'; ul.appendChild(hr); continue;
    }
    const li = document.createElement('li');
    if(it.sortMode){
      if(!ul.classList.contains('has-sort')){
        ul.classList.add('has-sort');
        const caption = document.createElement('li');
        caption.className = 'sort-caption'; caption.setAttribute('role','presentation');
        caption.textContent = t('app.ctx.sort_heading'); ul.append(caption);
      }
      li.dataset.sortMode = it.sortMode;
      li.title = it.label; li.setAttribute('aria-label',it.label);
      // sortMode comes only from the fixed modes below.
      li.innerHTML = `<svg aria-hidden="true"><use href="#i-sort-${it.sortMode}"></use></svg>`;
      li.append(document.createTextNode(t('app.ctx.sort_short_'+it.sortMode)));
    } else li.textContent = it.label;
    li.setAttribute('role', it.checked === undefined ? 'menuitem' : 'menuitemradio');
    if(it.checked !== undefined) li.setAttribute('aria-checked', String(it.checked));
    if(it.danger) li.classList.add('danger');
    if(it.disabled){ li.classList.add('disabled'); }
    else if(typeof it.action === 'function'){
      li.addEventListener('click', () => { closeContextMenu(true); it.action(); });
    }
    if(!it.disabled){ li.tabIndex = 0; }
    ul.appendChild(li);
  }
  ctxMenuEl.appendChild(ul);
  ctxMenuEl.style.display = 'block';
  // position with viewport bounds consideration
  const rect = ctxMenuEl.getBoundingClientRect();
  let left = trigger ? Math.max(4, x - rect.width) : x, top = y;
  if(left + rect.width > window.innerWidth) left = Math.max(4, window.innerWidth - rect.width - 4);
  if(top + rect.height > window.innerHeight) top = Math.max(4, window.innerHeight - rect.height - 4);
  ctxMenuEl.style.left = left + 'px';
  ctxMenuEl.style.top = top + 'px';
  popupUI.enter(ctxMenuEl,x,y);
  // focus first actionable item
  const first = ctxMenuEl.querySelector('li[role="menuitem"]:not(.disabled):not(.sep)');
  if(first) first.focus();
}

// Display preference only; never change shared card positions. Store one enum per
// authenticated user, board and list. Memory fallback keeps controls usable when
// the browser blocks storage. Never read a previous user's key on account switch.
const sortModes = ['manual','title','newest','priority'];
const listSortCache = new Map();
function listSortKey(id){
  const parts = [state.user?.id, state.currentBoardId, id];
  return parts.every(n=>Number.isSafeInteger(n) && n>0) ? 'trellolite.list-sort.v1:'+parts.join(':') : null;
}
function listSortMode(id){
  const key = listSortKey(id);
  if(!key) return null;
  if(!listSortCache.has(key)){
    let mode;
    try{ mode = localStorage.getItem(key); }catch{}
    listSortCache.set(key, sortModes.includes(mode) && mode !== 'manual' ? mode : null);
  }
  return listSortCache.get(key);
}
function setListSortMode(id, mode){
  const key = listSortKey(id);
  if(!key || !sortModes.includes(mode)) return;
  listSortCache.set(key, mode === 'manual' ? null : mode);
  try{ if(mode === 'manual') localStorage.removeItem(key); else localStorage.setItem(key,mode); }catch{}
  redrawCardList(id);
}
function listSortItems(id){
  const active = listSortMode(id) || 'manual';
  return sortModes.map(mode => ({
    sortMode:mode,
    label:t('app.ctx.sort_'+mode), checked:active === mode,
    action(){ setListSortMode(id,mode); }
  }));
}

function buildContextMenuItems(e){
  const targetCard = e.target.closest('.card');
  if(targetCard){
    const id = parseInt(targetCard.dataset.id, 10);
    const listId = parseInt(targetCard.closest('.cards')?.dataset.listId || '0', 10);
    const c = (state.cards.get(listId) || []).find(x => x.id === id);
    if(!c) return [];
    return [
      { label: t('app.ctx.open_card'), action: () => openCard(c) },
      { label: t('app.dialogs.card.rename'), action: () => openCard(c, {editTitle:true}) },
      { label: (typeof t==='function'? t('app.ctx.duplicate_card') : 'Дубликат карточки'), action: async () => { await duplicateCard(id, listId); } },
      { label: (typeof t==='function'? t('app.ctx.move') : 'Переместить…'), action: async () => { await moveCardPrompt(id, listId); } },
      { label: t('app.ctx.share'), action: () => shareCard(c) },
      { label: t('app.ctx.color'), action: () => editCardColor(c) },
      { label: t('objectIcons.edit'), action: () => editObjectIcon('card',c) },
      { label: '---' },
      { label: (typeof t==='function'? t('app.ctx.delete_card') : 'Удалить карточку'), danger: true, action: async () => {
          const ok = await confirmDialog('Удалить карточку безвозвратно?'); if(!ok) return;
          try { await api.deleteCard(id); const el = document.querySelector(`.card[data-id="${id}"]`); if(el) el.remove(); const arr = state.cards.get(listId) || []; state.cards.set(listId, arr.filter(x=>x.id!==id)); }
          catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить карточку: ' + err.message)); }
        } },
    ];
  }

  const targetList = e.target.closest('section.list');
  if(targetList){
    const listId = parseInt(targetList.dataset.id, 10);
    const l = state.lists.find(x => x.id === listId);
    return [
      { label: (typeof t==='function'? t('app.ctx.add_card') : 'Добавить карточку'), action: () => { openNewCard(listId); } },
      { label: t('app.ctx.rename_list'), action: () => renameList(l, targetList.querySelector(':scope > header h3')) },
  { label: (typeof t==='function'? t('app.ctx.duplicate_list') : 'Дубликат списка'), action: async () => { await duplicateList(listId); } },
  { label: (typeof t==='function'? t('app.ctx.move') : 'Переместить…'), action: async () => { await moveListPrompt(listId); } },
      { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), action: () => editListColor(l, targetList) },
      { label:t('objectIcons.edit'), action:()=>editObjectIcon('list',l) },
      {label:'---'}, ...listSortItems(listId),
      { label: '---' },
      { label: (typeof t==='function'? t('app.ctx.delete_list') : 'Удалить список'), danger: true, action: async () => {
          const ok = await confirmDialog(t('app.ctx.confirm_delete_list')); if(!ok) return;
          try { await api.deleteList(listId); state.lists = state.lists.filter(x => x.id !== listId); state.cards.delete(listId); targetList.remove(); }
          catch(err){ popupUI.error(typeof t==='function'? t('app.errors.cant_save',{msg: err.message}) : ('Не удалось удалить список: ' + err.message)); }
        } },
    ];
  }

  const targetBoardLi = e.target.closest('#boards li.board-item');
  if(targetBoardLi){
    const boardId = parseInt(targetBoardLi.dataset.id, 10);
    const b = state.boards.find(x => x.id === boardId);
    const isOwner = !!(state.user && b && b.created_by && state.user.id === b.created_by);
    return [
      { label: (typeof t==='function'? t('app.ctx.open_board') : 'Открыть доску'), action: () => openBoard(boardId) },
      { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), disabled: !isOwner, action: () => editBoardColor(b, targetBoardLi) },
      { label:t('objectIcons.edit'),disabled:!isOwner,action:()=>editObjectIcon('board',b) },
      { label: '---' },
      { label: (typeof t==='function'? t('app.ctx.delete_board') : 'Удалить доску'), danger: true, disabled: !isOwner, action: async () => {
          const ok = await confirmDialog('Удалить доску безвозвратно?'); if(!ok) return;
          try { await api.deleteBoard(boardId); await refreshBoards(); if(state.currentBoardId === boardId){ state.currentBoardId = null; els.boardTitle.textContent=''; els.lists.innerHTML=''; }
          } catch(err){ popupUI.error('Не удалось удалить доску: ' + err.message); }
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
        { label: (typeof t==='function'? t('app.ctx.color') : 'Цвет…'), disabled: !isOwner, action: async () => {
            const color = await pickColor(b?.color || ''); if(color === undefined) return;
            try { await api.setBoardColor(boardId, color || ''); if(b){ b.color = color || ''; } await refreshBoards(); }
            catch(err){ popupUI.error('Не удалось сохранить цвет доски: ' + err.message); }
          } },
        { label: '---' },
        { label: (typeof t==='function'? t('app.ctx.delete_board') : 'Удалить доску'), danger: true, disabled: !isOwner, action: async () => {
            const ok = await confirmDialog('Удалить текущую доску безвозвратно?'); if(!ok) return;
            try { await api.deleteBoard(boardId); await refreshBoards(); }
            catch(err){ popupUI.error('Не удалось удалить доску: ' + err.message); }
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
      description_is_md: !!src.description_is_md,
      ...(src.priority ? {priority:src.priority} : {})
    });
    const payload = {};
    if(src.due_at) payload.due_at = src.due_at;
    if(src.color) payload.color = src.color;
    if(src.icon) payload.icon=src.icon;
    if(src.icon_color) payload.icon_color=src.icon_color;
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
  } catch(err){ popupUI.error('Не удалось дублировать карточку: ' + err.message); }
}

// Duplicate a list (title, color) and copy its cards
async function duplicateList(listId){
  const l = state.lists.find(x => x.id === listId); if(!l) return;
  const title = (l.title || '') + ' (копия)';
  try {
    state.duplicationInProgress = true;
    const nl = await api.createList(state.currentBoardId, title);
    const marker={};if(l.color)marker.color=l.color;if(l.icon)marker.icon=l.icon;if(l.icon_color)marker.icon_color=l.icon_color;
    if(Object.keys(marker).length){try{await api.updateList(nl.id,marker);Object.assign(nl,marker)}catch{}}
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
  } catch(err){ popupUI.error('Не удалось дублировать список: ' + err.message); }
  finally { state.duplicationInProgress = false; }
}

// The source stays on screen until the server commits the real move. A sidebar
// drop preselects the board; the card menu offers the same flow on touch/keyboard.
let choosingCardMove = false;
async function moveCardPrompt(cardId, sourceList, boardId){
  if(choosingCardMove || pendingCardMoves.has(cardId)) return;
  const sourceBoard = state.currentBoardId;
  const title = t('app.ctx.move_card');
  choosingCardMove = true;
  try {
    if(!boardId){
      const boards = [state.boards.find(b => b.id === sourceBoard), ...state.boards.filter(b => b.id !== sourceBoard)].filter(Boolean);
      if(!boards.length) return;
      boardId = boards.length === 1 ? boards[0].id : Number(await selectDialog({title,label:t('app.ctx.move_board'),
        options:boards.map(b => ({value:b.id,label:b.title}))}));
    }
    if(!boardId || state.currentBoardId !== sourceBoard) return;
    const board = state.boards.find(b => b.id === boardId);
    const lists = boardId === sourceBoard ? state.lists : await api.getLists(boardId);
    if(state.currentBoardId !== sourceBoard) return;
    if(!lists?.length){ popupUI.notice(t('app.ctx.move_empty')); return; }
    const listId = Number(await selectDialog({title,label:t('app.ctx.move_column',{board:board.title}),
      options:lists.map(l => ({value:l.id,label:l.title}))}));
    if(!listId || state.currentBoardId !== sourceBoard) return;
    if(boardId === sourceBoard){
      await moveDroppedCard(cardId, listId, 0, null);
      return;
    }
    await api.moveCard(cardId, listId, 2147483647, {expected_list_id:sourceList,target_board_id:boardId});
    if(state.currentBoardId === sourceBoard){
      closeBoardPicker();
      history.replaceState(null,'','/?board='+boardId);
      await openBoard(boardId);
      if(state.currentBoardId === boardId) els.lists.querySelector(`.card[data-id="${cardId}"]`)?.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  } catch(err){ popupUI.error(t('app.errors.cant_move',{msg:err.message})); }
  finally { choosingCardMove = false; }
}

// Prompt-driven list move to another board (to end)
async function moveListPrompt(listId){
  const boards = state.boards || []; if(!boards.length) return;
  const idx = await selectDialog({ title:'Переместить список', label:'Доска назначения', options: boards.map((b,i)=>({value: String(i), label: b.title + (b.id===state.currentBoardId?' (текущая)':'' )})) });
  if(idx === undefined || idx === null) return;
  const target = boards[parseInt(idx,10)]; if(!target) return;
  try { await api.moveList(listId, 1<<30, target.id); renderBoard(state.currentBoardId); }
  catch(err){ popupUI.error('Не удалось переместить список: ' + err.message); }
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
    setTimeout(()=>{ popupUI.focus(els.selectControl); }, 0);
  });
}

function normalizeColorDraft(value){
  const hex = String(value ?? '').trim();
  if(!hex) return '';
  if(/^#?[0-9a-f]{6}$/i.test(hex)) return '#' + hex.replace(/^#/, '');
  return undefined;
}

let pendingColorDraft;
function finishColorDraft(color){
  const draft = pendingColorDraft;
  if(!draft) return;
  // Settle before the next open: the native close event is queued asynchronously.
  pendingColorDraft = null;
  els.dlgColor.close(color === undefined ? 'cancel' : 'ok');
  draft.resolve(color?.toLowerCase() === draft.original.toLowerCase() ? undefined : color);
}

// Return a color or the empty string for "No color". A cancel or unchanged color returns undefined.
function pickColor(current){
  if(pendingColorDraft || !els.dlgColor || els.dlgColor.open) return Promise.resolve(undefined);
  const original = normalizeColorDraft(current) ?? '';
  els.colorCustom.value = original;
  els.colorCustom.dispatchEvent(new Event('input',{bubbles:true}));
  return new Promise(resolve => {
    pendingColorDraft = {original, resolve};
    els.dlgColor.returnValue = '';
    els.dlgColor.showModal();
  });
}

function updateBoardHeaderActions(){
  el('miSettings').setAttribute('href', settingsNav.link('/web/settings.html', state.currentBoardId));
  const enabled = !!state.currentBoardId;
  el('emptyBoard').hidden = enabled;
  el('boardHeader').hidden = !enabled;
  for(const [id,route] of [['btnAnalytics','analytics'],['btnArchive','archive'],['btnWorkJournal','work-journal']]){
    if(enabled) el(id).href = '/web/' + route + '.html?board=' + state.currentBoardId;
    else el(id).removeAttribute('href');
  }
  const btns = [document.getElementById('btnBoardGroups'), els.btnDeleteBoard, els.btnNewList];
  const board = state.boards.find(b => b.id === state.currentBoardId) || null;
  const isOwner = !!(state.user && board && board.created_by && state.user.id === board.created_by);
  el('btnBoardIcon').hidden=!enabled||!isOwner;
  els.boardTitle.tabIndex = isOwner ? 0 : -1;
  if(isOwner) els.boardTitle.setAttribute('aria-keyshortcuts', 'F2 Enter');
  else els.boardTitle.removeAttribute('aria-keyshortcuts');
  for(const b of btns){ if(!b) continue; b.disabled = !enabled || (!isOwner && (b.id==='btnBoardGroups' || b===els.btnDeleteBoard)); }
}

function renderBoardsList(){
  const focused = document.activeElement.closest('#boards .t')?.parentElement.dataset.id;
  els.boards.innerHTML = '';
  const q = (state.searchQuery||'').toLowerCase();
  const list = sidebarBoardOrder(state.boards||[]).filter(b => !q || (b.title||'').toLowerCase().includes(q));
  const notice = el('boardNotice');
  notice.hidden = list.length > 0;
  notice.textContent = list.length ? '' : window.t ? t(q ? 'app.sidebar.no_match' : 'app.sidebar.empty') : 'Доски не найдены';
  for(const b of list){
    const li = document.createElement('li');
    li.dataset.id = b.id;
    const isOwner = !!(state.user && b.created_by && state.user.id === b.created_by);
    li.classList.add('board-item');
    li.classList.toggle('can-reorder', !boardFolders.visible());
    li.innerHTML = (isOwner
      ? '<button type="button" class="ico color-trigger" aria-haspopup="dialog" data-t-aria-label="app.ctx.board_color"></button>'
      : '<span class="ico" aria-hidden="true"></span>') +
      '<button type="button" class="t"></button>';
    i18n.apply(li);
    const title = li.querySelector('.t');
    title.title=title.textContent=b.title;objectIcons.decorate(li.querySelector('.ico'),b);
    const select = () => { closeBoardPicker(); openBoard(b.id); };
    if(isOwner){
      if(!boardFolders.visible()) title.setAttribute('aria-description', t('app.sidebar.board_shortcuts'));
      title.setAttribute('aria-keyshortcuts','F2');
      bindTitle(title, () => renameBoard(b, title), select);
    } else title.addEventListener('click', select);
    if(!boardFolders.visible()){
      title.setAttribute('aria-keyshortcuts',(isOwner?'F2 ':'')+'Alt+ArrowUp Alt+ArrowDown');
      bindReorderKeys(li, title, 'ArrowUp', 'ArrowDown', saveBoardOrder);
    }
    li.addEventListener('click', e => {
      if(e.target === li || e.target.matches('span.ico')) select();
    });
    if(b.color) li.style.setProperty('--clr', b.color);
    if(isOwner) bindColorTrigger(li.querySelector('.ico'), () => editBoardColor(b, li));
    if(b.id === state.currentBoardId){
      li.classList.add('active');
      li.querySelector('.t').setAttribute('aria-current', 'true');
    }
    els.boards.appendChild(li);
    if(li.dataset.id === focused) title.focus({preventScroll:true});
  }
  enableBoardsDnD();
  boardFolders.draw();
  updateBoardHeaderActions();
}

let catalogSSE;
let boardListRequest = 0;
let boardCatalogRevision = 0;
let catalogPending = false;
let catalogRefreshing = false;

function connectBoardCatalog(){
  if(catalogSSE) return;
  catalogSSE = new EventSource('/api/boards/events');
  // On the initial connection and after every reconnect, fetch the latest
  // snapshot, covering a rename while the client was offline/connecting.
  catalogSSE.onopen = refreshBoardCatalog;
  catalogSSE.onmessage = e => {
    if(e.data === 'boards.changed') refreshBoardCatalog();
  };
}

async function refreshBoardCatalog(){
  catalogPending = true;
  if(catalogRefreshing) return;
  catalogRefreshing = true;
  try {
    while(catalogPending){
      catalogPending = false;
      await refreshBoards(undefined, true);
    }
  } finally { catalogRefreshing = false; }
}

async function refreshBoards(preferredBoard, catalogOnly = false){
  const request = ++boardListRequest;
  // Определяем область на основе переключателей
  const mineOn = (document.getElementById('scopeMine')?.getAttribute('aria-pressed')==='true');
  const groupsOn = (document.getElementById('scopeGroups')?.getAttribute('aria-pressed')==='true');
  const scope = mineOn && groupsOn ? 'all' : mineOn ? 'mine' : groupsOn ? 'groups' : 'mine';
  let data;
  try { data = await api.getBoards(scope); }
  catch(err){
    if(request !== boardListRequest) return;
    if(err.status===401||err.status===403){
      clearSelectedBoard();
      state.boards=[];renderBoardsList();
      if(err.status===401)location.href='/web/login.html';
      return;
    }
    console.warn('getBoards failed:', err.message);
    el('boardNotice').hidden = false;
    el('boardNotice').textContent = t('app.board.load_error');
    if(!state.currentBoardId) applySidebarState(false);
    return;
  }
  if(request !== boardListRequest) return;
  const boards = Array.isArray(data) ? data : (data && Array.isArray(data.boards) ? data.boards : []);
  const unchanged = catalogOnly && JSON.stringify(boards) === JSON.stringify(state.boards);
  state.boards = boards;
  boardCatalogRevision++;
  if(!unchanged) renderBoardsList();
  // The board-list SSE refresh does not reload the selected board's cards.
  // Sync its heading too when an agent or another client renames it.
  const active = state.boards.find(board => board.id === state.currentBoardId);
  if(active){els.boardTitle.title=active.title;objectIcons.text(els.boardTitle,active.title,active)}
  // Ensure selection exists
  const ids = new Set((state.boards||[]).map(b=>b.id));
  if(!state.currentBoardId || !ids.has(state.currentBoardId)){
    // If access was removed, discard the selected snapshot and any open
    // card dialog before switching to another accessible board.
    clearSelectedBoard();
    if(state.boards && state.boards.length){ await openBoard(ids.has(preferredBoard) ? preferredBoard : state.boards[0].id); }
  }
}

async function openBoard(id){
  if(state.currentBoardId !== id){
    closeBoardEvents();
    els.lists.replaceChildren();
    els.boardTitle.removeAttribute('title');
  }
  state.currentBoardId = id;
  updateBoardHeaderActions();
  for(const li of els.boards.querySelectorAll(':scope > .board-item')){
    const active = Number(li.dataset.id) === id;
    li.classList.toggle('active', active);
    li.querySelector('.t').setAttribute('aria-current', String(active));
  }
  await renderBoard(id);
}

let sse,sseBoard;
let boardRequest = 0;
let resumingWorkspace=false;

function closeBoardEvents(){
  if(sse)sse.close();
  sse=null;sseBoard=null;
}
function clearSelectedBoard(){
  ++boardRequest;
  closeBoardEvents();
  if(els.dlgCardView.open)els.dlgCardView.close();
  if(state.currentBoardId)state.boardMembers.delete(state.currentBoardId);
  state.currentCard=null;state.currentBoardId=null;state.lists=[];state.cards.clear();
  els.boardTitle.title=els.boardTitle.textContent='';els.lists.replaceChildren();
  updateBoardHeaderActions();
}
async function resumeWorkspace(){
  if(resumingWorkspace)return;
  resumingWorkspace=true;
  try{
    await refreshBoards(undefined,true);
    if(state.currentBoardId&&!state.duplicationInProgress)await renderBoard(state.currentBoardId,{preserveOnError:true});
  }finally{resumingWorkspace=false}
}
function ensureBoardEvents(id){
  // Keep the selected board's stream alive across normal re-renders. Closing
  // it during every update lost subsequent events while resubscribing.
  if(sse&&sseBoard===id&&sse.readyState!==2)return;
  closeBoardEvents();
  const source=new EventSource(`/api/boards/${id}/events`);
  sse=source;sseBoard=id;
  let failed=false;
  source.onmessage=e=>{if(sse===source){try{onEvent(JSON.parse(e.data))}catch{}}};
  source.onopen=()=>{
    failed=false;
    // A first connection or reconnect may have missed writes during the gap.
    if(sse===source&&state.currentBoardId===id&&!state.duplicationInProgress)renderBoard(id,{preserveOnError:true});
  };
  source.onerror=()=>{
    // Refresh permissions when a stream breaks/terminates. EventSource
    // manages reconnect itself; never create a reconnect loop in onerror.
    if(sse===source&&(!failed||source.readyState===2)){failed=true;refreshBoardCatalog()}
  };
}
const pendingCardMoves = new Map(); // card ID -> board ID
async function renderBoard(id, { preserveOnError = false } = {}){
  // A PATCH or an unrelated SSE can request a snapshot before /move commits.
  // Keep the optimistic order until the last write settles, then read once.
  if(!els.lists.childElementCount) els.boardTitle.textContent = typeof t === 'function' ? t('app.board.loading') : 'Загрузка...';
  if([...pendingCardMoves.values()].includes(id)) return;
  const request = ++boardRequest;
  const catalogRevision = boardCatalogRevision;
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
    const latestBoard = catalogRevision === boardCatalogRevision ? null : state.boards.find(board => board.id === id);
    const activeMetadata=latestBoard||full.board;els.boardTitle.title=activeMetadata.title;objectIcons.text(els.boardTitle,activeMetadata.title,activeMetadata);
    state.lists = full.lists || []; state.cards.clear();
    for(const l of state.lists){ state.cards.set(l.id, (full.cards && full.cards[l.id]) || []); }
    renderLists();
    if(els.dlgCardView.open && state.currentCard){
      const fresh=findCardInState(state.currentCard.id)?.card;
      if(fresh){state.currentCard.icon=fresh.icon;state.currentCard.icon_color=fresh.icon_color;objectIcons.decorate(el('dlgCardViewHeading'),fresh)}
      else {els.dlgCardView.close();state.currentCard=null;}
    }
    ensureBoardEvents(id);
  } catch(err){
    if(stale())return;
    if(err.status===401||err.status===403){
      clearSelectedBoard();
      if(err.status===401)location.href='/web/login.html';
      else refreshBoardCatalog();
      return;
    }
    if(preserveOnError)return;
    els.boardTitle.textContent=(typeof t==='function'?t('app.board.load_error'):'Ошибка загрузки');
    popupUI.error((typeof t==='function'?(t('app.errors.failed')+': '):'Ошибка: ')+err.message);
  }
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
    case 'board.moved':
      // Older deployments or a disconnected catalog still use scoped SSE.
      if(catalogSSE?.readyState !== 1) refreshBoardCatalog();
      break;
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
    case 'attachment.created':
      if(els.dlgCardView.open && state.currentCard?.id===ev.payload?.card_id) cardFiles.refresh(ev.payload.card_id);
      break;
    case 'comment.updated':
    case 'comment.created': {
      if(els.dlgCardView.open && state.currentCard?.id === ev.payload?.card_id){
        loadComments(ev.payload.card_id).catch(err => console.warn(err));
      }
      if(ev.type === 'comment.updated') break;
      if(!state.duplicationInProgress){ renderBoard(state.currentBoardId); }
      break;
    }
    case 'board.updated': {
      if(catalogSSE?.readyState !== 1) refreshBoardCatalog();
      break;
    }
  }
}

function buildListColumn(l){
  const col = document.createElement('section'); col.className='list'; col.dataset.id = l.id;
  col.innerHTML = `
    <header>
      <button type="button" class="list-dot color-trigger" data-t-aria-label="app.ctx.list_color"></button>
      <h3 id="column-title-${l.id}" tabindex="0" aria-keyshortcuts="F2 Enter Alt+ArrowLeft Alt+ArrowRight">${escapeHTML(l.title)}</h3>
      <button type="button" class="btn icon btn-list-menu" aria-haspopup="menu" aria-expanded="false" data-t-aria-label="app.ctx.list_menu">
        <svg aria-hidden="true"><use href="#i-more"></use></svg>
      </button>
      <button type="button" class="btn icon add-action btn-add-card" data-t-aria-label="app.ctx.add_card">
        <svg aria-hidden="true"><use href="#i-plus"></use></svg>
      </button>
    </header>
    <button type="button" class="list-sort-reset" hidden></button>
    <div class="cards" role="region" aria-labelledby="column-title-${l.id}" tabindex="0" data-list-id="${l.id}" data-parent-id="0"></div>`;
  i18n.apply(col);

  const titleEl = col.querySelector('h3');
  objectIcons.decorate(col.querySelector('.list-dot'),l);
  titleEl.setAttribute('aria-description', t('app.sidebar.column_shortcuts'));
  bindTitle(titleEl, () => renameList(l, titleEl));
  bindReorderKeys(col, titleEl, 'ArrowLeft', 'ArrowRight', saveColumnOrder);

  col.querySelector('.btn-add-card').addEventListener('click', () => openNewCard(l.id));
  if(l.color) col.style.setProperty('--clr', l.color);
  bindColorTrigger(col.querySelector('.list-dot'), () => editListColor(l, col));

  col.querySelector('.list-sort-reset').addEventListener('click', () => {
    setListSortMode(l.id,'manual');
    col.querySelector('.btn-list-menu').focus({preventScroll:true});
  });
  const cardsEl = col.querySelector('.cards');
  // Render nested cards tree for this list
  renderListCardsTree(cardsEl, l.id);
  enableListsDnD(col);
  return col;
}

function renderLists(){
  // SSE replaces columns. Restore independent offsets by ID, not display index.
  const offsets = new Map([...els.lists.querySelectorAll('.list > .cards')].map(n=>[Number(n.dataset.listId),n.scrollTop]));
  const left = els.lists.scrollLeft;
  const same = els.lists.dataset.renderedBoard === String(state.currentBoardId);
  els.lists.dataset.renderedBoard = state.currentBoardId;
  els.lists.innerHTML = '';
  for(const l of state.lists){
    const column = buildListColumn(l);
    els.lists.appendChild(column);
    if(same && offsets.get(l.id)) column.querySelector('.cards').scrollTop = offsets.get(l.id);
  }
  els.lists.scrollLeft = same ? left : 0;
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
  const collapsed = state.groupCards && isCardCollapsed(c.id);
  el.innerHTML = `
    <button type="button" class="card-dot color-trigger" aria-haspopup="dialog" data-t-aria-label="app.ctx.card_color"></button>
    <button type="button" class="title" title="${escapeHTML(c.title)}"><span>${escapeHTML(c.title)}</span></button>
    ${state.groupCards ? `<button type="button" class="btn icon btn-collapse" data-t-title="app.card.toggle_children" data-t-aria-label="app.card.toggle_children" aria-expanded="${!collapsed}">${collapsed?'▸':'▾'}</button>` : ''}
    <button type="button" class="btn icon btn-card-menu" aria-haspopup="menu" aria-expanded="false" data-t-aria-label="app.ctx.card_menu">
      <svg aria-hidden="true"><use href="#i-more"></use></svg>
    </button>
    ${state.groupCards ? `<div class="children" data-parent-id="${c.id}"></div>` : ''}`;
  i18n.apply(el);
  const code = cardRefs.normalize(c.code);
  if(code) el.querySelector('.btn-card-menu').before(cardRefs.button(code));
  objectIcons.decorate(el.querySelector('.card-dot'),c);
  renderTaskMeta(el, c);
  el.querySelector('.title').setAttribute('aria-description',t('app.sidebar.card_open'));
  // Only the nearest card owns this gesture. Dot, menu, code and subtask
  // controls keep their own actions; Enter / Space opens the focused title.
  bindActivation(el, () => { if(!els.dlgCardView.open) openCard(c); }, null, e =>
    e.target.closest('.card') === el && !e.target.closest('button:not(.title), a, input'));
  if(c.color){ el.style.setProperty('--clr', c.color); }
  bindColorTrigger(el.querySelector('.card-dot'), () => editCardColor(c));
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

function setCompactCardDialog(compact){
  const dialog = els.dlgCardView;
  if(dialog.hasAttribute('data-compact-editor') === compact) return;
  dialog.toggleAttribute('data-compact-editor', compact);
  // Keep title and edit actions pinned; keep secondary actions reachable in the body.
  const body = el('cvCardBody'), refs = el('cvRefs'), archive = el('archiveCard');
  const focused = document.activeElement;
  if(compact){
    body.prepend(refs);
    body.append(archive);
  }else{
    dialog.querySelector('.ref-heading').append(refs);
    els.btnCloseCardView.parentElement.prepend(archive);
  }
  if(dialog.open && (refs.contains(focused) || focused === archive)) focused.focus({preventScroll:true});
}

function syncCardViewport(){
  const dialog = els.dlgCardView;
  if(!dialog.open) return;
  const viewport = window.visualViewport;
  // A soft keyboard can resize only the visual viewport; pinch zoom can also
  // change its width or origin. Match physical viewport coordinates at any scale.
  const width = viewport?.width || window.innerWidth;
  const height = viewport?.height || window.innerHeight;
  dialog.style.setProperty('--card-viewport-width', width + 'px');
  dialog.style.setProperty('--card-viewport-height', height + 'px');
  dialog.style.setProperty('--card-viewport-left', Math.max(0, viewport?.offsetLeft || 0) + 'px');
  dialog.style.setProperty('--card-viewport-top', Math.max(0, viewport?.offsetTop || 0) + 'px');
  setCompactCardDialog(height < 250 || width < 320);
  keepCardFieldVisible();
}

function keepCardFieldVisible(){
  const dialog = els.dlgCardView, body = el('cvCardBody'), field = document.activeElement;
  if(!dialog.open || !body.contains(field) || !field.matches('textarea,input:not([readonly])')) return;
  const bounds = body.getBoundingClientRect(), rect = field.getBoundingClientRect();
  const gap = 4;
  if(rect.top < bounds.top || (rect.bottom > bounds.bottom && rect.height > bounds.height - 2 * gap)){
    body.scrollTop += rect.top - bounds.top - gap;
  }else if(rect.bottom > bounds.bottom){
    body.scrollTop += rect.bottom - bounds.bottom + gap;
  }
}

function setCardEditActions(editing){
  const key = editing ? 'app.dialogs.cancel' : 'app.dialogs.close';
  if(els.btnCloseCardView.dataset.t !== key){
    els.btnCloseCardView.dataset.t = key;
    els.btnCloseCardView.textContent = t(key);
  }
}

function syncCardEditActions(){
  const card = state.currentCard;
  if(!els.dlgCardView.open || !card) return;
  setCardEditActions(!els.cvTitle.hidden || !els.cvDescription.hidden ||
    els.cvTitle.value.trim() !== (card.title || '').trim() ||
    els.cvDescription.value !== (card.description || '').replace(/\r\n?/g, '\n') ||
    els.cvDueAt.dataset.iso !== els.cvDueAt.dataset.original ||
    +els.cvPriority.value !== (card.priority || 0) ||
    (!els.cvAssignee.disabled && els.cvAssignee.value !== els.cvAssignee.dataset.original));
}

function setCardTitleEditing(active){
  els.cvTitle.hidden = !active;
  el('btnEditCardTitle').setAttribute('aria-expanded', String(active));
  syncCardEditActions();
  if(active){
    els.cvTitle.focus();
    els.cvTitle.select();
  }
}

async function openCard(c, {editTitle=false} = {}){
  if(els.dlgCardView.open) return;
  state.currentCard = c;
  cardFiles.open(c.id);
  el('activeCardHistory').open = false;
  window.cardHistory.clear(el('historyActive'));
  populateAssigneeSelect(els.cvAssignee, c);
  els.cvPriority.value = String(c.priority || 0);
  setCardStamp('cvCreatedAt', c.created_at);
  setCardStamp('cvRequestedTime', c.requested_at);
  objectIcons.text(el('dlgCardViewHeading'),c.title || t('app.dialogs.card.edit'),c);
  setCardTitleEditing(false);
  setCardDate(els.cvDueAt, c.due_at, true);
  els.cvTitle.value = c.title || '';
  existingDescription(c.description || '', true);
  // Открываем диалог сразу, чтобы сбой загрузки комментариев не блокировал редактирование
  els.cvComments.innerHTML = '';
  cardRefs.controls(el('cvRefs'), c, 'cv');
  el('cardRefError').hidden = true;
  setCardEditActions(false);
  els.dlgCardView.showModal();
  syncCardViewport();
  el('cvCardBody').scrollTop = 0;
  if(editTitle) setCardTitleEditing(true);
  cardReview.open(c.id, () => renderBoard(state.currentBoardId, {preserveOnError:true}));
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
  newDescription('', false);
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

function dueDateChange(input){
  return input.dataset.iso === input.dataset.original ? {} : {due_at:input.dataset.iso};
}

// Server creation time and the historical date the work was requested are distinct.
function setCardStamp(id, value){
  const node = el(id);
  const valid = typeof value === 'string' && Number.isFinite(Date.parse(value));
  node.parentElement.hidden = !valid;
  node.removeAttribute('datetime');
  node.removeAttribute('title');
  node.textContent = '';
  if(valid){
    const date = new Date(value), lang = document.documentElement.lang;
    node.dateTime = value;
    node.textContent = date.toLocaleString(lang, {dateStyle:'medium', timeStyle:'short'});
    node.title = date.toLocaleString(lang, {dateStyle:'full', timeStyle:'long'});
  }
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
  if(!c.priority && !c.reviewer && !c.assignee_id && !c.assignee_agent_id && !c.requested_at && !c.is_completed) return;
  const row = document.createElement('div');
  row.className = 'task-meta';
  if(c.priority >= 1 && c.priority <= 4){
    const badge = document.createElement('span');
    badge.className = 'priority-badge';
    badge.dataset.priority = String(c.priority);
    badge.textContent = t('app.dialogs.card.priority_'+c.priority);
    badge.title = t('app.dialogs.card.priority') + ': ' + badge.textContent;
    row.append(badge);
  }
  if(c.reviewer){
    const badge = document.createElement('span');
    badge.textContent = t('cardReview.pending',{name:c.reviewer});
    row.append(badge);
  }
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
  if(c.is_completed){
    const known = c.completed_at && Number.isFinite(Date.parse(c.completed_at));
    const badge = document.createElement(known ? 'time' : 'span');
    const label = t('app.dialogs.card.completed');
    if(known){
      const date = new Date(c.completed_at);
      const lang = document.documentElement.lang;
      badge.dateTime = c.completed_at;
      badge.textContent = label + ': ' + date.toLocaleDateString(lang,{day:'numeric',month:'short'});
      badge.title = label + ': ' + date.toLocaleString(lang);
    } else {
      badge.textContent = label;
    }
    row.append(badge);
  }
  card.insertBefore(row, card.querySelector('.children'));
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

// Both dialogs use one toolbar above the field. The textarea is always
// the source of truth, even while hidden and when submitting a preview.
function bindDescriptionEditor(input, toggleId){
  const dialog = input.closest('dialog');
  const field = input.closest('.md-field');
  const bar = field.querySelector('.md-bar');
  const preview = field.querySelector('.md-preview');
  bar.append(el('mdTools').content.cloneNode(true));
  const toggle = bar.querySelector('.md-toggle');
  toggle.id = toggleId;
  toggle.setAttribute('aria-controls', input.id + ' ' + preview.id);
  setupMarkdownGuide(bar, dialog, input.id + 'Help');
  i18n.apply(bar);

  function setMode(viewing){
    const key = 'app.dialogs.card.' + (viewing ? 'mdEdit' : 'mdPreview');
    toggle.dataset.tTitle = toggle.dataset.tAriaLabel = key;
    toggle.querySelector('use').setAttribute('href', viewing ? '#i-md-edit' : '#i-markdown');
    i18n.apply(bar);
    input.hidden = viewing;
    preview.hidden = !viewing;
    if(viewing){
      if(input.value.trim()) preview.innerHTML = renderMarkdownSafe(input.value);
      else preview.textContent = t('app.dialogs.card.mdEmpty');
      preview.classList.toggle('is-empty', !input.value.trim());
      preview.scrollTop = preview.scrollLeft = 0;
    }
  }
  toggle.addEventListener('click', () => {
    // Keep a user-resized field the same height on either side of the toggle.
    const [current, next] = input.hidden ? [preview, input] : [input, preview];
    next.style.height = current.style.height;
    setMode(!input.hidden);
    if(input === els.cvDescription) syncCardEditActions();
    if(!input.hidden) input.focus({preventScroll: input !== els.cvDescription});
  });
  return (text, viewing) => {
    input.value = text;
    input.style.height = preview.style.height = '';
    input.setSelectionRange(0, 0);
    input.scrollTop = input.scrollLeft = 0;
    preview.replaceChildren();
    setMode(viewing);
  };
}

function setupMarkdownGuide(bar, dialog, id){
  const guide = bar.querySelector('.md-guide');
  const info = guide.querySelector('.md-info');
  const tip = guide.querySelector('.md-tip');
  tip.id = id;
  info.setAttribute('aria-describedby', id);
  const hide = () => { tip.hidden = true; };
  const show = () => {
    // The card details use an inner scrollport; the create dialog still scrolls itself.
    const scrollport = bar.closest('.card-view-scroll') || dialog;
    const bounds = scrollport.getBoundingClientRect(), anchor = bar.getBoundingClientRect();
    const above = anchor.top - bounds.top, below = bounds.bottom - anchor.bottom;
    const flip = below < 240 && above > below;
    tip.classList.toggle('above', flip);
    tip.style.maxHeight = Math.max(48, (flip ? above : below) - 8) + 'px';
    tip.hidden = false;
  };
  guide.addEventListener('pointerenter', e => { if(e.pointerType !== 'touch') show(); });
  guide.addEventListener('pointerleave', e => { if(e.pointerType !== 'touch') hide(); });
  info.addEventListener('focus', () => { if(info.matches(':focus-visible')) show(); });
  info.addEventListener('blur', hide);
  info.addEventListener('click', () => tip.hidden ? show() : hide());
  info.addEventListener('keydown', e => {
    if(e.key === 'Enter' || e.key === ' '){
      e.preventDefault();
      tip.hidden ? show() : hide();
    }
  });
  dialog.addEventListener('keydown', e => {
    if(!tip.hidden && e.key === 'Escape'){
      e.preventDefault();
      hide();
    }
  });
  dialog.addEventListener('pointerdown', e => { if(!guide.contains(e.target)) hide(); });
  dialog.addEventListener('close', hide);
}

function showComment(li, cm){
  const when = new Date(cm.created_at).toLocaleString();
  li.querySelector('.muted').textContent = [when, commentAuthorLabel(cm)].filter(Boolean).join(' · ');
  const text = li.querySelector('.comment-body');
  text.dataset.source = cm.body;
  text.innerHTML = renderMarkdownSafe(cm.body);
}

function editComment(li, cm){
  const edit = li.querySelector('.comment-edit');
  const text = li.querySelector('.comment-body');
  const form = document.createElement('form');
  form.innerHTML = `<textarea rows="3" required data-t-aria-label="app.dialogs.card.editComment"></textarea>
    <button type="button" class="btn" data-t="app.dialogs.cancel"></button>
    <button type="submit" class="btn primary" data-t="app.dialogs.save"></button>`;
  i18n.apply(form);
  const input = form.querySelector('textarea');
  const [cancel, save] = form.querySelectorAll('button');
  input.value = text.dataset.source;
  const initial = input.value;
  function validate(){
    save.disabled = !input.value.trim() || input.value === initial;
  }
  function finish(){
    form.remove();
    text.hidden = edit.hidden = false;
    edit.focus({preventScroll:true});
  }
  cancel.addEventListener('click', finish);
  form.addEventListener('keydown', e => {
    if(e.isComposing) return;
    if(e.key === 'Escape'){
      e.preventDefault();
      if(!cancel.disabled) finish();
    } else if(e.key === 'Enter' && (e.ctrlKey || e.metaKey)){
      e.preventDefault();
      if(!save.disabled) form.requestSubmit();
    }
  });
  input.addEventListener('input', validate);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if(save.disabled) return;
    input.readOnly = cancel.disabled = save.disabled = true;
    try {
      const change = await api.editComment(cm.card_id, cm.id, input.value);
      showComment(li, {...cm, ...change});
      finish();
    } catch(err){
      input.readOnly = cancel.disabled = false;
      validate();
      popupUI.error(t('app.errors.cant_save', {msg:err.message}));
    }
  });
  text.hidden = edit.hidden = true;
  li.append(form);
  validate();
  input.focus();
}

let commentsRequest = 0;
async function loadComments(cardId){
  if(state.currentCard?.id !== cardId) return;
  const request = ++commentsRequest;
  const comments = (await api.getComments(cardId)) ?? [];
  if(request !== commentsRequest || state.currentCard?.id !== cardId) return;
  // Keep the open editor and its draft when other comments change.
  const existing = new Map([...els.cvComments.children].map(li => [Number(li.dataset.id), li]));
  for(const cm of comments){
    let li = existing.get(cm.id);
    if(!li){
      li = document.createElement('li');
      li.dataset.id = cm.id;
      li.innerHTML = '<div class="comment-meta"><small class="muted"></small></div><div class="comment-body md-preview"></div>';
      if(cm.can_edit){
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'btn comment-edit';
        edit.textContent = t('app.dialogs.card.editComment');
        edit.addEventListener('click', () => editComment(li, cm));
        li.firstChild.append(edit);
      }
      els.cvComments.appendChild(li);
    }
    showComment(li, cm);
  }
  await cardFiles.refresh(cardId);
}

function toLocalTextAndISO(iso){
  const d = new Date(iso);
  const pad = (n) => n.toString().padStart(2,'0');
  const text = `${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { text, iso: d.toISOString() };
}

const openDateTimePicker = initialISO => popupCalendar.choose(initialISO);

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

// Use the same drop operation for a keyboard move and both pointer paths.
function bindReorderKeys(row, title, previous, next, save){
  title.addEventListener('keydown', e => {
    if(!e.altKey || ![previous,next].includes(e.key) || e.isComposing) return;
    e.preventDefault();
    if(e.repeat) return;
    const sibling = e.key === previous ? row.previousElementSibling : row.nextElementSibling;
    if(!sibling || !sibling.matches('.board-item, .list')) return;
    const original = row.nextElementSibling;
    row.parentNode.insertBefore(row, e.key === previous ? sibling : sibling.nextSibling);
    title.focus();
    title.scrollIntoView({block:'nearest',inline:'nearest'});
    save(row, original);
  });
}

// Only move owned boards through the global owner-only endpoint. Shared boards
// may be arranged personally, never by changing another owner's board position.
function sidebarOrderKey(){return 'tl.sidebar.order.'+state.user?.id+(boardFolders.visible()?'.folders':'.flat');}
function personalBoardOrder(){
  try{const ids=JSON.parse(localStorage.getItem(sidebarOrderKey()));return Array.isArray(ids)?ids.filter(Number.isSafeInteger):[];}
  catch{return [];}
}
function sidebarBoardOrder(boards){
  const ids=personalBoardOrder();
  if(!ids.length)return boards;
  const rank=new Map(ids.map((id,i)=>[id,i]));
  return [...boards].sort((a,b)=>(rank.get(a.id)??ids.length)-(rank.get(b.id)??ids.length));
}
function storeBoardMove(id,anchor,after){
  // Retain hidden entries when dragging under a scope or a text filter.
  const ids=[...new Set([...personalBoardOrder(),...state.boards.map(b=>b.id)])].filter(v=>v!==id);
  const at=ids.indexOf(anchor);if(at<0)return;
  ids.splice(at+Number(after),0,id);
  localStorage.setItem(sidebarOrderKey(),JSON.stringify(ids));
}

async function saveBoardOrder(row, original){
  if(row.nextElementSibling === original || row.parentNode !== els.boards) return;
  const anchor = row.nextElementSibling || row.previousElementSibling;
  if(!anchor) return;
  try{
    const id=Number(row.dataset.id), neighbor=Number(anchor.dataset.id), after=!row.nextElementSibling;
    if(state.boards.find(b=>b.id===id)?.created_by===state.user.id){
      const custom=personalBoardOrder().length>0;
      await api.moveBoard(id,neighbor,after);
      if(custom)storeBoardMove(id,neighbor,after);
      await refreshBoards();
    }else{
      storeBoardMove(id,neighbor,after);
    }
  }catch(err){
    if(row.parentNode === els.boards) els.boards.insertBefore(row, original?.parentNode === els.boards ? original : null);
    popupUI.error(t('app.errors.cant_move', {msg:err.message}));
  }
}

async function saveColumnOrder(row, original){
  if(row.parentNode !== els.lists || row.nextElementSibling === original) return;
  const columns = [...els.lists.querySelectorAll(':scope > .list')];
  try{ await api.moveList(Number(row.dataset.id), columns.indexOf(row)); }
  catch(err){
    if(row.parentNode === els.lists) els.lists.insertBefore(row, original?.parentNode === els.lists ? original : null);
    popupUI.error(t('app.errors.cant_move',{msg:err.message}));
  }
}

function columnHeader(target){
  if(target.closest('input, button:not(.list-dot)')) return null;
  return target.closest('.list > header')?.parentElement;
}

function enableListsDnD(listColumn){
  let original;
  listColumn.addEventListener('mousedown', e => {
    listColumn.draggable = e.button === 0 && columnHeader(e.target) === listColumn;
  });
  listColumn.addEventListener('mouseup', () => { listColumn.draggable = false; });
  listColumn.addEventListener('dragstart', e => {
    if(e.target && e.target.closest && e.target.closest('.card')){
      // это перетаскивание карточки — не трогаем
      return;
    }
    if(e.target !== listColumn || !listColumn.draggable){ e.preventDefault(); return; }
    original = listColumn.nextElementSibling;
    listColumn.classList.add('dragging');
    if(e.dataTransfer){
  // Явный префикс для fallback
  e.dataTransfer.setData('text/plain', `trellolite:list:${listColumn.dataset.id}`);
      try{ e.dataTransfer.setData(DND_MIME, JSON.stringify({ kind:'list', id: Number(listColumn.dataset.id), board_id: state.currentBoardId })); }catch{}
      e.dataTransfer.effectAllowed = 'move';
    }
  });
  listColumn.addEventListener('dragend', e => {
    if(e.target !== listColumn) return;
    listColumn.classList.remove('dragging');
    listColumn.draggable = false;
    // Escape and drops outside the board roll back the visual preview.
    if(!listColumn.dataset.dropped && listColumn.parentElement === els.lists){
      els.lists.insertBefore(listColumn, original?.parentNode === els.lists ? original : null);
    }else if(listColumn.dataset.dropped === 'local'){
      saveColumnOrder(listColumn, original);
    }
    delete listColumn.dataset.dropped;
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
      const dragging = container.querySelector('.list.dragging');
      if(dragging){ e.preventDefault(); dragging.dataset.dropped = 'local'; return; }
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
      try{ await api.moveList(Number(payload.id), newIndex, state.currentBoardId); }catch(err){ popupUI.error(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
    });
    container.dataset.dndListsAttached = '1';
  }
}

// Only capture an active horizontal drag; taps still target the dot and title.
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
    const column = columnHeader(e.target);
    if(!column || column.parentElement !== root || columns().length < 2) return;
    drag = {id: e.pointerId, board: state.currentBoardId, column, x: e.clientX, y: e.clientY, active: false};
  });
  root.addEventListener('pointermove', e => {
    if(drag?.id !== e.pointerId) return;
    if(!stillOnBoard()){ finish(); return; }
    if(!drag.active){
      const dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
      if(dy >= 9 && dy > dx){ finish(); return; }
      if(dx < 8) return;
      root.setPointerCapture(e.pointerId);
      blockDragClick();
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
        if(board === state.currentBoardId) popupUI.error(t('app.errors.cant_move', {msg: err.message}));
      }
    } finally { saving = false; }
  });
  for(const name of ['pointercancel', 'lostpointercapture']){
    root.addEventListener(name, e => { if(drag?.id === e.pointerId && (name === 'pointercancel' || e.target === root)) finish(); });
  }
  root.addEventListener('contextmenu', e => { if(drag && columnHeader(e.target)) e.preventDefault(); });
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

// Board titles allow an immediate drag. In a scrollable sidebar a quick
// swipe scrolls instead; hold briefly or use the dot for an immediate move.
function boardPointerReorder(container){
  let drag;
  const pane = el('boardNav');
  const direct = () => drag && (drag.active || drag.mouse || drag.dot || pane.scrollHeight <= pane.clientHeight ||
    performance.now() - drag.at >= 210);
  container.addEventListener('touchmove', e => {
    if(direct() && e.cancelable) e.preventDefault();
  }, {passive:false});
  function finish(commit = false){
    if(!drag) return;
    const {row, original, active, id} = drag;
    drag = null;
    if(container.hasPointerCapture(id)) container.releasePointerCapture(id);
    if(!active) return;
    row.classList.remove('dragging');
    if(commit) saveBoardOrder(row, original);
    else if(row.parentNode === container) container.insertBefore(row, original?.parentNode === container ? original : null);
  }
  container.addEventListener('pointerdown', e => {
    const row = e.target.closest('.board-item.can-reorder');
    if(!row || e.button !== 0 || !e.isPrimary || e.target.closest('input')) return;
    drag = {row, id:e.pointerId, mouse:e.pointerType==='mouse', dot:!!e.target.closest('.ico'), at:performance.now(),
      y:e.clientY, original:row.nextElementSibling};
  });
  container.addEventListener('pointermove', e => {
    if(!drag || e.pointerId !== drag.id) return;
    if(!drag.row.isConnected) return finish();
    if(!drag.active){
      if(Math.abs(e.clientY - drag.y) < 8) return;
      if(!direct()) return finish();
      blockDragClick();
      container.setPointerCapture(e.pointerId);
      drag.active = true;
      drag.row.classList.add('dragging');
    }
    const rect = pane.getBoundingClientRect();
    if(e.clientY < rect.top + 44) pane.scrollTop -= 16;
    if(e.clientY > rect.bottom - 44) pane.scrollTop += 16;
    const after = getDragAfterBoard(container, e.clientY);
    if(drag.row.nextElementSibling !== after) container.insertBefore(drag.row, after);
  });
  container.addEventListener('pointerup', e => {
    if(e.pointerId !== drag?.id) return;
    const r = pane.getBoundingClientRect();
    finish(e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
  });
  container.addEventListener('lostpointercapture', e => { if(e.target === container && e.pointerId === drag?.id) finish(); });
  container.addEventListener('pointercancel', () => finish());
  container.addEventListener('contextmenu', e => { if(drag?.active) e.preventDefault(); });
  document.addEventListener('keydown', e => { if(e.key === 'Escape') finish(); });
  window.addEventListener('blur', () => finish());
}

function enableBoardsDnD(){
  const container = els.boards;
  // The board rows are new after search, their shared parent is not.
  if(container.dataset.dndBoardsAttached) return;
  container.dataset.dndBoardsAttached = '1';
  boardPointerReorder(container);
  container.addEventListener('dragover', e => {
    e.preventDefault();
    if(e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  });
  container.addEventListener('drop', async e => {
    e.preventDefault(); e.stopPropagation();
    const li = e.target.closest('li.board-item'); if(!li) return;
    const targetBoardId = parseInt(li.dataset.id, 10);
    const draggingList = document.querySelector('.lists .list.dragging');
    if(draggingList){
      const listId = parseInt(draggingList.dataset.id, 10);
      draggingList.dataset.dropped = 'cross';
      try { await api.moveList(listId, 1<<30, targetBoardId); await renderBoard(state.currentBoardId); } catch(err){ popupUI.error(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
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
      try { await api.moveList(Number(payload.id), 1<<30, targetBoardId); } catch(err){ popupUI.error(t('app.errors.cant_move',{msg:err.message})); renderBoard(state.currentBoardId); }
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

// Single drag session for mouse (native DnD) and the card dot. Coordinates
// remain live while the board underneath them scrolls.
function ensureCardDnDInitialized(){
  const root = els.lists;
  if(root.dataset.cardDnd) return;
  root.dataset.cardDnd = '1';
  let active, gesture, point, frame, lastFrame, nestTarget, boardTarget;
  const setNestTarget = card => {
    if(card === nestTarget) return;
    nestTarget?.classList.remove('nest-target');
    nestTarget = card;
    nestTarget?.classList.add('nest-target');
  };
  const boardRow = node => node?.closest?.('#boards .board-item');
  const setBoardTarget = node => {
    const row = boardRow(node);
    const target = row && isActive() && Number(row.dataset.id) !== active.boardId ? row : null;
    if(target === boardTarget) return;
    boardTarget?.classList.remove('card-drop-target');
    boardTarget = target;
    boardTarget?.classList.add('card-drop-target');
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
    setBoardTarget(null);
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
    active = {card, id, listId: source.listId, boardId: state.currentBoardId, model:source.card, views:new Map()};
    root.classList.add('card-dragging');
    card.classList.add('dragging');
    return true;
  };
  const isActive = () => active?.card.isConnected && active.boardId === state.currentBoardId;
  const hitNode = (x,y) => active?.shield
      ? document.elementsFromPoint(x,y).find(el => el !== active.shield)
      : document.elementFromPoint(x,y);
  const targetAt = (x,y) => {
    const node = hitNode(x,y);
    const list = node?.closest('section.list');
    if(!list || !root.contains(list)) return null;
    const listId = Number(list.dataset.id);
    const sorted = listSortMode(listId);
    const card = node.closest('.card');
    if(state.groupCards && card && !active?.card.contains(card)){
      const box = card.getBoundingClientRect();
      if(y >= box.top + box.height/3 && y <= box.bottom - box.height/3){
        return {listId, parentId: Number(card.dataset.id), beforeId: 0, nest: card};
      }
    }
    const zone = node.closest('.cards, .children') || list.querySelector('.cards');
    if(!zone || active?.card.contains(zone)) return null;
    const parentId = Number(zone.dataset.parentId) || 0;
    if(sorted){
      // Never turn a position in a private sort into a shared manual index.
      // Use the sorted position only for the preview; transfer appends in manual order.
      let before = null;
      if(active){
        if(!active.views.has(listId)){
          active.views.set(listId, {compare:viewOrder(sorted), models:new Map((state.cards.get(listId)||[]).map(c=>[c.id,c]))});
        }
        const {compare,models} = active.views.get(listId);
        // Transfers append in shared order: preview after equal-priority peers,
        // not at the unrelated manual position from the source list.
        const previewCard = sorted === 'priority' && active.listId !== listId
          ? {...active.model,pos:Number.MAX_SAFE_INTEGER} : active.model;
        before = [...zone.children].find(el => {
          if(el === active.card) return false;
          const other = models.get(Number(el.dataset.id));
          return other && compare(previewCard,other) < 0;
        }) || null;
      }
      return {listId, parentId, beforeId:0, zone, before};
    }
    const before = getDragAfterElement(zone, y);
    return {listId, parentId, beforeId: Number(before?.dataset.id) || 0, zone, before};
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
  const verticalEdge = () => {
    if(!point || !isActive()) return null;
    const zone = hitNode(point.x,point.y)?.closest('.cards');
    if(!zone || !root.contains(zone) || zone.scrollHeight <= zone.clientHeight) return null;
    const box = zone.getBoundingClientRect(), edge = Math.min(56, zone.clientHeight/4);
    const top = point.y - box.top, bottom = box.bottom - point.y;
    if(top >= 0 && top < edge && zone.scrollTop > 0)
      return {zone, vy: -(120 + 720 * (1-top/edge))};
    if(bottom >= 0 && bottom < edge && zone.scrollTop + zone.clientHeight < zone.scrollHeight - 1)
      return {zone, vy: 120 + 720 * (1-bottom/edge)};
    return null;
  };
  const scroll = now => {
    frame = 0;
    const vx = speed(), vertical = verticalEdge();
    if(!vx && !vertical){ stopScroll(); return; }
    const dt = lastFrame ? Math.min(32, now-lastFrame) : 16;
    lastFrame = now;
    // Native dragover events may arrive only every few hundred milliseconds.
    // Hit-test using the new geometry even when the pointer is stationary.
    if(vx) root.scrollLeft += vx * dt / 1000;
    if(vertical) vertical.zone.scrollTop += vertical.vy * dt / 1000;
    preview();
    frame = requestAnimationFrame(scroll);
  };
  const move = (x,y) => {
    point = {x,y};
    preview();
    if(!speed() && !verticalEdge()) stopScroll();
    else if(!frame) frame = requestAnimationFrame(scroll);
  };
  const drop = (id,target) => {
    if(!id || !target || target.parentId === id){ finish(); return; }
    const source = findCardInState(id);
    if(listSortMode(target.listId) && source?.listId === target.listId &&
       (!state.groupCards || (source.card.parent_id || 0) === target.parentId)){ finish(); return; }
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
  document.addEventListener('dragenter', e => setBoardTarget(e.target), true);
  document.addEventListener('dragover', e => {
    setBoardTarget(e.target);
    if(!root.contains(e.target)){ point = null; stopScroll(); setNestTarget(null); }
  }, true);
  els.boards.addEventListener('dragleave', e => {
    if(boardTarget?.contains(e.target) && !boardTarget.contains(e.relatedTarget)) setBoardTarget(null);
  }, true);
  root.addEventListener('dragleave', e => {
    const box = root.getBoundingClientRect();
    if(!root.contains(e.relatedTarget) && (e.clientX <= box.left || e.clientX >= box.right ||
       e.clientY <= box.top || e.clientY >= box.bottom)){
      point = null; stopScroll(); setNestTarget(null);
    }
  }, true);
  document.addEventListener('dragend', () => { if(active || nestTarget) finish(); }, true);
  const dropOnBoard = row => {
    if(!active || !row || !els.boards.contains(row)) return false;
    const {id,listId,boardId} = active, destination = Number(row.dataset.id);
    finish(); // capture the source before dragend (or a render) detaches the node
    if(destination !== boardId) void moveCardPrompt(id, listId, destination);
    return true;
  };
  document.addEventListener('drop', e => {
    if(root.contains(e.target)) return;
    if(dropOnBoard(boardRow(e.target))){
      e.preventDefault(); e.stopPropagation();
    }else if(active || nestTarget) finish();
  }, true);

  root.addEventListener('pointerdown', e => {
    const card = e.target.closest('.card > .card-dot')?.closest('.card');
    if(e.pointerType === 'mouse' || !e.isPrimary || !card || active || gesture) return;
    if(pendingCardMoves.has(Number(card.dataset.id))) return;
    gesture = {id:e.pointerId, x:e.clientX, y:e.clientY, card};
  });
  root.addEventListener('pointermove', e => {
    if(gesture?.id !== e.pointerId) return;
    if(!active){
      if(Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y) < 7) return;
      root.setPointerCapture(e.pointerId);
      blockDragClick();
      if(!start(gesture.card)){ finish(); return; }
    }
    setBoardTarget(hitNode(e.clientX,e.clientY));
    move(e.clientX,e.clientY);
  });
  root.addEventListener('pointerup', e => {
    if(gesture?.id !== e.pointerId) return;
    if(!isActive()){ finish(); return; }
    if(!dropOnBoard(boardRow(hitNode(e.clientX,e.clientY))))
      drop(active.id,targetAt(e.clientX,e.clientY));
  });
  for(const type of ['pointercancel','lostpointercapture']){
    root.addEventListener(type,e => { if(gesture?.id === e.pointerId && (type === 'pointercancel' || e.target === root)) finish(); });
  }
  root.addEventListener('contextmenu', e => {
    if(gesture || active){ e.preventDefault(); e.stopPropagation(); }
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
  // Flat reordering changes position only. Never detach a child from a hidden
  // parent. A cross-column move still uses the server's normal subtree rules.
  if (!state.groupCards) parentId = source?.listId === listId ? parent : 0;
  const next = source?.arr[source.index + 1]?.id;
  pendingCardMoves.set(cardId, boardId);
  ++boardRequest; // invalidate even reads started before the drop
  try {
    if(state.groupCards && parentId) setCardCollapsed(parentId, false);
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
    popupUI.error(t('app.errors.cant_move', {msg:err.message}));
  } finally {
    pendingCardMoves.delete(cardId);
    if(boardId === state.currentBoardId) await renderBoard(boardId);
  }
}

function viewOrder(mode){
  if(mode === 'title'){
    const collator = new Intl.Collator(document.documentElement.lang || undefined, {numeric:true,sensitivity:'base'});
    return (a,b) => collator.compare(a.title,b.title);
  }
  if(mode === 'priority') return (a,b) => (b.priority || 0)-(a.priority || 0) || (a.pos || 0)-(b.pos || 0) || a.id-b.id;
  if(mode === 'newest') return (a,b) => (Date.parse(b.created_at)||0)-(Date.parse(a.created_at)||0) || b.id-a.id;
  return null;
}

// Build and render hierarchical cards tree for a list into the provided container (.cards)
function renderListCardsTree(container, listId){
  if(!container || !listId) return;
  const items = (state.cards.get(listId) || []).slice();
  const mode = listSortMode(listId);
  // Keep shared/manual order intact and sort within the existing parent tree.
  const compare = viewOrder(mode);
  if(compare) items.sort(compare);
  const list = container.closest('.list');
  if(list){
    list.classList.toggle('view-sorted',!!mode);
    const reset = list.querySelector('.list-sort-reset');
    const caption = mode ? t('app.ctx.sort_hint',{order:t('app.ctx.sort_'+mode)}) : t('app.ctx.list_menu');
    reset.hidden = !mode;
    if(mode){
      reset.textContent = t('app.ctx.sort_'+mode) + ' ×';
      reset.setAttribute('aria-label',t('app.ctx.sort_reset',{order:t('app.ctx.sort_'+mode)}));
      reset.title = caption;
    }
    const button = list.querySelector('.btn-list-menu');
    button.title = caption;
    button.setAttribute('aria-label',caption);
  }
  const offset = container.scrollTop;
  if (!state.groupCards) {
    container.replaceChildren(...items.map(renderCard));
    if (offset) container.scrollTop = offset;
    return;
  }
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
  if(offset) container.scrollTop = offset;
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
    if(!await copyToClipboard(url)) return;
    // lightweight toast
    const msg = (typeof t==='function'? t('app.share.link_copied') : 'Ссылка скопирована');
    showToast(msg);
  }catch(err){
    const fallback = (typeof t==='function'? t('app.share.copy_failed',{msg: err.message}) : ('Не удалось скопировать ссылку: '+err.message));
    popupUI.error(fallback);
  }
}

// Clipboard helper with fallback
async function copyToClipboard(text){
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){
      await navigator.clipboard.writeText(String(text));
      return true;
    }
  }catch{}
  // Fallback via hidden textarea
  const ta = document.createElement('textarea');
  ta.value = String(text);
  ta.style.position='fixed'; ta.style.opacity='0'; ta.style.left='-9999px'; ta.setAttribute('readonly','readonly');
  document.body.appendChild(ta); ta.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch {} finally { ta.remove(); }
  if(!copied) await popupUI.copy(t('app.refs.manual'), text);
  return copied;
}

function showToast(message){ popupUI.notice(message); }
