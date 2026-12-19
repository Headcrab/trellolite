(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const tr = (key, args) => t('agents.' + key, args);
  const endpoint = '/api/me/agents';
  const form = $('agentForm');
  const boardChoices = $('boardChoices');
  const tokenDialog = $('tokenDialog');
  const revokeDialog = $('revokeDialog');
  let boards = new Map();
  let keys = [];
  let profiles = [];
  const profileEndpoint = '/api/me/agent-profiles';
  const profileDialog = $('profileDialog');
  let editingProfile;
  let profileLoadFailed = false;
  let revoking;
  let editingGrant, creationDraft;
  let busy = false;
  let unverified = false;

  try {
    const theme = localStorage.getItem('theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  } catch {}

  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }

  async function request(path, method = 'GET', body) {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: body ? {'Content-Type': 'application/json'} : {},
      body: body ? JSON.stringify(body) : undefined
    });
    if (response.status === 401) location.replace('/web/login.html');
    if (!response.ok) {
      const error = new Error('request failed');
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  function setBusy(value) {
    busy = value;
    for (const button of document.querySelectorAll('main button')) button.disabled = value;
    $('createKey').disabled = value || unverified;
    for (const button of document.querySelectorAll('[data-grant-edit]')) button.disabled = value || unverified || !!editingGrant;
    $('newProfile').disabled = value || unverified || profileLoadFailed;
    $('saveProfile').disabled = $('cancelProfile').disabled = value;
    $('importApply').disabled = value || unverified;
    $('assignmentImport').readOnly = value;
    $('allowOwnerComments').disabled = value || unverified || !$('allowWrite').checked;
    $('allowCommentEdits').disabled = value || unverified || !$('allowWrite').checked;
    $('confirmRevoke').disabled = value;
    $('cancelRevoke').disabled = value;
  }

  function boardName(id) {
    return boards.has(id) ? boards.get(id) + ' · #' + id : '#' + id;
  }

  function date(value) {
    return new Date(value).toLocaleString(document.documentElement.lang, {
      dateStyle: 'medium', timeStyle: 'short'
    });
  }

  function selected() {
    return [...boardChoices.querySelectorAll('input:checked')].map(input => Number(input.value));
  }

  function updateSelection() {
    const query = $('boardSearch').value.trim().toLowerCase();
    let shown = 0;
    for (const label of boardChoices.querySelectorAll('label')) {
      // Keep selected boards visible, even if they do not match the filter.
      label.hidden = !label.querySelector('input').checked && !label.textContent.toLowerCase().includes(query);
      if (!label.hidden) shown++;
    }
    $('selection').textContent = !boards.size ? '' : shown
      ? tr('selected', {count: selected().length}) : tr('noMatches');
  }

  function syncScope() {
    const all = $('allBoards').checked;
    $('boardPicker').hidden = all;
    $('boardSearch').disabled = all;
    for (const input of boardChoices.querySelectorAll('input')) input.disabled = all;
    if (!all) updateSelection();
  }

  function syncLifetime() {
    const never = $('lifetimeNever').checked;
    const keep = !!editingGrant && $('lifetimeKeep').checked;
    $('expiresDays').disabled = never || keep;
    $('durationField').hidden = never || keep;
    $('lifetimeHint').hidden = !never;
  }

  function scopeLabel(key) {
    if (key.all_boards === true) return tr('allBoardsLabel');
    return (key.board_ids || []).map(boardName).join(', ') || tr('noAssigned');
  }

  function expiryLabel(key) {
    if (key.never_expires === true) return tr('permanent');
    const when = Date.parse(key.expires_at);
    if (!Number.isFinite(when)) return tr('expiryUnknown');
    return tr(when <= Date.now() ? 'expired' : 'expires', {date: date(key.expires_at)});
  }

  function renderBoards() {
    const previous = new Set(selected());
    boardChoices.replaceChildren();
    $('boardSearch').hidden = boards.size <= 5;
    $('boardSearch').value = '';
    for (const id of boards.keys()) {
      const label = node('label', null, 'choice');
      const input = node('input');
      input.type = 'checkbox';
      input.value = id;
      input.checked = previous.has(id);
      label.append(input, node('bdi', boardName(id)));
      boardChoices.append(label);
    }
    if (!boards.size) boardChoices.append(node('p', tr('noBoards'), 'muted'));
    syncScope();
  }

  function renderKeys() {
    const list = $('agentKeys');
    list.replaceChildren();
    if (!keys.length) list.append(node('li', tr('noKeys'), 'muted'));
    for (const key of keys) {
      const row = node('li');
      const heading = node('div', null, 'key-heading');
      const revoke = node('button', tr('revoke'), 'btn revoke');
      revoke.type = 'button';
      revoke.disabled = busy;
      revoke.setAttribute('aria-label', tr('revokeKey', {name: key.name, id: key.id}));
      revoke.addEventListener('click', () => {
        revoking = key.id;
        $('revokeError').textContent = '';
        $('revokeHint').textContent = tr('confirmHint', {name: key.name, id: key.id});
        revokeDialog.showModal();
      });
      heading.append(node('h3', key.name + ' · #' + key.id));
      if (Number.isSafeInteger(key.grant_revision) && key.grant_revision > 0) {
        const edit = node('button', tr('editGrant'), 'btn');
        edit.type = 'button';
        edit.dataset.grantEdit = key.id;
        edit.disabled = busy || unverified || !!editingGrant;
        edit.setAttribute('aria-label', tr('editGrantFor', {name: key.name, id: key.id}));
        edit.addEventListener('click', () => beginGrantEdit(key));
        heading.append(edit);
      }
      heading.append(revoke);
      const level = key.permissions.includes('write') ? 'editing' : 'reading';
      const permissions = [tr(level)];
      if (key.permissions.includes('create_boards')) permissions.push(tr('creating'));
      if (key.allow_owner_comments === true) permissions.push(tr('ownerCommentsEnabled'));
      if (key.allow_comment_edits === true) permissions.push(tr('commentEditsEnabled'));
      const used = key.last_used_at ? tr('used', {date: date(key.last_used_at)}) : tr('unused');
      row.append(heading, node('strong', permissions.join(' · ')), node('p', scopeLabel(key), 'muted'),
        node('p', expiryLabel(key) + ' · ' + used, 'muted'));
      list.append(row);
    }
  }

  const activeKeys = () => keys.filter(k => k.never_expires === true || Date.parse(k.expires_at) > Date.now());
  function renderProfiles(){
    const list = $('agentProfiles');
    list.replaceChildren();
    if(profileLoadFailed || !profiles.length){
      list.append(node('li',tr(profileLoadFailed ? 'profileLoadError' : 'noProfiles'),'muted'));
      return;
    }
    for(const profile of profiles){
      const row = node('li',null,'key-heading');
      const body = node('div');
      const linked = activeKeys().filter(key => profile.key_ids?.includes(key.id));
      const title = profile.name + ' · #' + profile.id;
      body.append(node('h3',title), node('bdi',profile.email,'muted'),
        node('p',linked.length ? tr('keys') + ': ' + linked.map(k => '#' + k.id).join(', ') : tr('inactive'),'muted'));
      const edit = node('button',tr('editProfile'),'btn edit-profile');
      edit.type = 'button';
      edit.setAttribute('aria-label',tr('editProfile') + ': ' + title);
      edit.addEventListener('click',() => openProfile(profile));
      row.append(body,edit);
      list.append(row);
    }
  }

  function openProfile(profile){
    if(busy || profileLoadFailed) return;
    editingProfile = profile?.id;
    $('profileTitle').textContent = tr(profile ? 'profileTitle' : 'addProfile');
    $('profileName').value = profile?.name || '';
    $('profileEmail').value = profile?.email || '';
    $('profileError').textContent = $('profileStatus').textContent = '';
    const options = $('profileKeys');
    options.replaceChildren();
    const used = new Set(profiles.filter(p => p.id !== editingProfile).flatMap(p => p.key_ids || []));
    for(const key of activeKeys()){
      if(used.has(key.id)) continue;
      const label = node('label',null,'choice');
      const input = node('input');
      input.type = 'checkbox';
      input.value = key.id;
      input.checked = !!profile?.key_ids?.includes(key.id);
      const detail = node('span',key.name + ' · #' + key.id);
      detail.append(node('span',scopeLabel(key) + ' · ' + expiryLabel(key),'muted'));
      label.append(input,detail);
      options.append(label);
    }
    if(!options.children.length) options.append(node('p',tr('noFreeKeys'),'muted'));
    profileDialog.showModal();
    $('profileName').focus();
  }

  $('newProfile').addEventListener('click',() => openProfile());
  $('cancelProfile').addEventListener('click',() => profileDialog.close());
  profileDialog.addEventListener('cancel',event => { if(busy) event.preventDefault(); });
  $('profileForm').addEventListener('submit',async event => {
    event.preventDefault();
    if(busy || unverified || profileLoadFailed) return;
    const payload = {
      name: $('profileName').value.trim(),
      email: $('profileEmail').value.trim(),
      key_ids: [...$('profileKeys').querySelectorAll('input:checked')].map(el => Number(el.value))
    };
    if(!payload.name || !payload.email || payload.key_ids.length > 30){
      $('profileError').textContent = tr('profileInvalid');
      return;
    }
    setBusy(true);
    $('profileError').textContent = '';
    try {
      const saved = await request(profileEndpoint + (editingProfile ? '/' + editingProfile : ''),
        editingProfile ? 'PATCH' : 'POST', payload);
      if(!saved?.id) throw new Error('missing profile');
      profiles = [saved, ...profiles.filter(p => p.id !== saved.id)];
      renderProfiles();
      profileDialog.close();
      $('profileStatus').textContent = tr('profileSaved',{name:saved.name});
    } catch(error){
      const messages = {400:'profileInvalid',403:'forbidden',409:'profileConflict',429:'slowDown'};
      $('profileError').textContent = tr(messages[error.status] || 'profileUnknown');
    } finally {
      setBusy(false);
    }
  });

  function validImport(payload){
    if(!Array.isArray(payload?.cards) || Object.keys(payload).length !== 1 ||
        !payload.cards.length || payload.cards.length > 100) return false;
    const seen = new Set();
    return payload.cards.every(card => {
      if(typeof card?.code !== 'string' || !/^[a-z0-9]{1,4}-[1-9][0-9]{0,18}$/i.test(card.code)) return false;
      const code = card.code.toUpperCase();
      if(seen.has(code)) return false;
      seen.add(code);
      const fields = ['code','requested_at','assignee_id','assignee_agent_id'];
      if(Object.keys(card).some(key => !fields.includes(key))) return false;
      if(('assignee_id' in card) === ('assignee_agent_id' in card)) return false;
      const id = card.assignee_id ?? card.assignee_agent_id;
      if(!Number.isSafeInteger(id) || id <= 0) return false;
      return !('requested_at' in card) || (typeof card.requested_at === 'string' &&
        /T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(card.requested_at) &&
        Number.isFinite(Date.parse(card.requested_at)));
    });
  }

  $('assignmentImport').addEventListener('input',() => { $('importStatus').textContent = ''; });
  $('importForm').addEventListener('submit',async event => {
    event.preventDefault();
    if(busy || unverified) return;
    const status = $('importStatus');
    let body;
    try { body = JSON.parse($('assignmentImport').value); } catch {}
    if(!validImport(body)){ status.textContent = tr('importInvalid'); return; }
    setBusy(true);
    status.textContent = t('settings.loading');
    try {
      const result = await request('/api/me/assignment-import','POST',body);
      if(!Number.isInteger(result?.updated)) throw new Error('missing result');
      $('assignmentImport').value = '';
      status.textContent = tr('importSuccess',{count:result.updated});
    } catch(error){
      const errors = {400:'importInvalid',403:'importDenied',404:'importDenied',409:'importConflict',429:'slowDown'};
      status.textContent = tr(errors[error.status] || 'importUnknown');
    } finally { setBusy(false); }
  });

  function renderAudit(events) {
    const list = $('audit');
    list.replaceChildren();
    if (!events.length) list.append(node('li', tr('noActivity'), 'muted'));
    for (const event of events) {
      const row = node('li');
      const action = t('agents.actions.' + event.action.replace('.', '_'), null, true) || event.action;
      row.append(node('strong', event.name + ' · #' + event.agent_id),
        node('span', ': ' + action + ' #' + event.resource_id),
        node('p', boardName(event.board_id) + ' · ' + date(event.created_at), 'muted'));
      list.append(row);
    }
  }

  async function refresh() {
    if (busy) return;
    if (editingGrant) finishGrantEdit(false);
    setBusy(true);
    $('status').textContent = t('settings.loading');
    try {
      const [{user}, choices, agents, events, people] = await Promise.all([
        request('/api/auth/me'), request('/api/boards?scope=all'), request(endpoint),
        request(endpoint + '/audit').catch(() => undefined),
        request(profileEndpoint).catch(() => undefined)
      ]);
      if (!user) { location.replace('/web/login.html'); return; }
      if (user.lang && user.lang !== i18n.lang) await i18n.setLang(user.lang);
      unverified = user.email_verified === false;
      $('verifyHint').hidden = !unverified;
      boards = new Map((choices || []).map(board => [board.id, board.title]));
      keys = agents || [];
      profileLoadFailed = people === undefined;
      profiles = people || [];
      renderProfiles();
      renderBoards();
      renderKeys();
      if (events === undefined) $('audit').replaceChildren(node('li', tr('auditError'), 'muted'));
      else renderAudit(events || []);
      $('workspace').hidden = false;
      $('retry').hidden = true;
      $('status').textContent = '';
    } catch {
      $('status').textContent = tr('loadError');
      $('retry').hidden = false;
    } finally {
      setBusy(false);
    }
  }

  function syncWrite() {
    $('allowCreate').disabled = !$('allowWrite').checked;
    if ($('allowCreate').disabled) $('allowCreate').checked = false;
    $('allowOwnerComments').disabled = busy || unverified || !$('allowWrite').checked;
    $('allowCommentEdits').disabled = busy || unverified || !$('allowWrite').checked;
    if (!$('allowWrite').checked) $('allowOwnerComments').checked = false;
    if (!$('allowWrite').checked) $('allowCommentEdits').checked = false;
  }

  const setBoardChecks = chosen => {
    const set = new Set(chosen);
    for (const field of boardChoices.querySelectorAll('input')) field.checked = set.has(Number(field.value));
  };

  function beginGrantEdit(key) {
    if (busy || unverified || editingGrant) return;
    creationDraft = {
      name: $('agentName').value, days: $('expiresDays').value,
      never: $('lifetimeNever').checked, all: $('allBoards').checked,
      write: $('allowWrite').checked, create: $('allowCreate').checked,
      ownerComments: $('allowOwnerComments').checked,
      commentEdits: $('allowCommentEdits').checked,
      boards: selected(), search: $('boardSearch').value
    };
    editingGrant = key;
    $('newKey').removeAttribute('data-t');
    $('createKey').removeAttribute('data-t');
    $('newKey').textContent = tr('editGrantFor', {name: key.name, id: key.id});
    $('createKey').textContent = tr('saveGrant');
    $('editGrantHint').hidden = $('cancelGrantEdit').hidden = $('keepExpiryField').hidden = false;
    $('lifetimeKeep').disabled = false;
    $('lifetimeKeep').checked = true;
    $('keepExpiryLabel').textContent = tr('keepExpiry', {date: expiryLabel(key)});
    $('agentName').value = key.name;
    $('agentName').readOnly = true;
    $('expiresDays').value = 30;
    $('allBoards').checked = key.all_boards;
    $('allowWrite').checked = key.permissions.includes('write');
    $('allowCreate').checked = key.permissions.includes('create_boards');
    $('allowOwnerComments').checked = key.allow_owner_comments === true;
    $('allowCommentEdits').checked = key.allow_comment_edits === true;
    $('boardSearch').value = '';
    setBoardChecks(key.board_ids);
    $('error').textContent = '';
    syncWrite(); syncLifetime(); syncScope();
    renderKeys();
    $('lifetimeKeep').focus();
  }

  function finishGrantEdit(restoreFocus = true) {
    if (!editingGrant) return;
    const id = editingGrant.id;
    const draft = creationDraft;
    editingGrant = creationDraft = null;
    $('newKey').dataset.t = 'agents.newKey';
    $('createKey').dataset.t = 'agents.issue';
    $('newKey').textContent = tr('newKey');
    $('createKey').textContent = tr('issue');
    $('editGrantHint').hidden = $('cancelGrantEdit').hidden = $('keepExpiryField').hidden = true;
    $('lifetimeKeep').disabled = true;
    $('agentName').readOnly = false;
    $('agentName').value = draft.name;
    $('expiresDays').value = draft.days;
    (draft.never ? $('lifetimeNever') : $('lifetimeTimed')).checked = true;
    $('allBoards').checked = draft.all;
    $('allowWrite').checked = draft.write;
    $('allowCreate').checked = draft.create;
    $('allowOwnerComments').checked = draft.ownerComments;
    $('allowCommentEdits').checked = draft.commentEdits;
    $('boardSearch').value = draft.search;
    setBoardChecks(draft.boards);
    $('error').textContent = '';
    syncWrite(); syncLifetime(); syncScope();
    renderKeys();
    if (restoreFocus) document.querySelector('[data-grant-edit="' + id + '"]')?.focus();
  }

  $('cancelGrantEdit').addEventListener('click', () => finishGrantEdit());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || unverified) return;
    const all = $('allBoards').checked;
    const never = $('lifetimeNever').checked;
    const keep = !!editingGrant && $('lifetimeKeep').checked;
    const payload = {
      name: $('agentName').value.trim(),
      ...(never ? {never_expires: true} : {expires_days: $('expiresDays').valueAsNumber}),
      ...(all ? {all_boards: true} : {board_ids: selected()}),
      write: $('allowWrite').checked,
      create_boards: $('allowCreate').checked,
      allow_owner_comments: $('allowWrite').checked && $('allowOwnerComments').checked,
      allow_comment_edits: $('allowWrite').checked && $('allowCommentEdits').checked
    };
    if (!payload.name) {
      $('error').textContent = tr('nameError');
      $('agentName').focus();
      return;
    }
    if (!never && !keep && (!Number.isInteger(payload.expires_days) || payload.expires_days < 1 || payload.expires_days > 365)) {
      $('error').textContent = tr('durationError');
      $('expiresDays').focus();
      return;
    }
    if (!all && ((!payload.board_ids.length && !payload.create_boards) || payload.board_ids.length > 100)) {
      $('error').textContent = tr('scopeError');
      $('allBoards').focus();
      return;
    }
    setBusy(true);
    $('error').textContent = '';
    const grant = editingGrant;
    try {
      if (grant) {
        const settings = {
          grant_revision: grant.grant_revision,
          all_boards: all,
          ...(all ? {} : {board_ids: payload.board_ids}),
          expiry: keep ? 'keep' : never ? 'never' : 'days',
          ...(!keep && !never ? {expires_days: payload.expires_days} : {}),
          write: payload.write,
          create_boards: payload.create_boards,
          allow_owner_comments: payload.allow_owner_comments,
          allow_comment_edits: payload.allow_comment_edits
        };
        const updated = await request(endpoint + '/' + grant.id, 'PATCH', settings);
        if (updated?.id !== grant.id || updated.grant_revision !== grant.grant_revision + 1 ||
            updated.allow_owner_comments !== settings.allow_owner_comments ||
            updated.allow_comment_edits !== settings.allow_comment_edits)
          throw new Error('incomplete grant response');
        keys = keys.map(key => key.id === updated.id ? updated : key);
        finishGrantEdit(false);
        renderProfiles();
        $('status').textContent = tr('grantSaved');
        const events = await request(endpoint + '/audit').catch(() => undefined);
        if (events !== undefined) renderAudit(events || []);
        return;
      }
      const {token, agent} = await request(endpoint, 'POST', payload);
      if (!token || !agent || agent.allow_owner_comments !== payload.allow_owner_comments ||
                              agent.allow_comment_edits !== payload.allow_comment_edits)
        throw new Error('incomplete response');
      $('tokenValue').textContent = token;
      $('tokenSummary').textContent = scopeLabel(agent) + ' · ' + expiryLabel(agent);
      tokenDialog.showModal();
      form.reset();
      syncWrite();
      syncLifetime();
      syncScope();
      keys.unshift(agent);
      renderKeys();
    } catch (error) {
      const message = grant ? {403: 'forbidden', 404: 'grantStale', 409: 'grantStale', 429: 'slowDown'}
        : {403: 'forbidden', 409: 'limit', 429: 'slowDown'};
      $('error').textContent = tr(message[error.status] ||
        (error.status >= 400 && error.status < 500 ? 'denied' : 'unknown'));
    } finally {
      setBusy(false);
      if (grant && !editingGrant) document.querySelector('[data-grant-edit="' + grant.id + '"]')?.focus();
    }
  });

  function clearToken() {
    $('tokenValue').textContent = '';
    $('tokenSummary').textContent = '';
    $('copyStatus').textContent = '';
  }

  $('copyKey').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('tokenValue').textContent);
      if (tokenDialog.open) $('copyStatus').textContent = tr('copied');
    } catch {
      if (tokenDialog.open) $('copyStatus').textContent = tr('copyHint');
    }
  });
  function closeToken(){
    clearToken();
    tokenDialog.close();
  }
  $('doneKey').addEventListener('click', closeToken);
  tokenDialog.addEventListener('cancel', event => { event.preventDefault(); closeToken(); });
  tokenDialog.addEventListener('close', clearToken);
  window.addEventListener('pagehide', () => {
    clearToken();
    if (tokenDialog.open) tokenDialog.close();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });

  $('cancelRevoke').addEventListener('click', () => revokeDialog.close());
  revokeDialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('confirmRevoke').addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    try {
      await request(endpoint + '/' + revoking, 'DELETE');
      keys = keys.filter(key => key.id !== revoking);
      if (editingGrant?.id === revoking) finishGrantEdit(false);
      renderProfiles();
      renderKeys();
      revokeDialog.close();
      $('status').textContent = tr('revoked');
    } catch {
      $('revokeError').textContent = tr('revokeError');
    } finally {
      setBusy(false);
    }
    if (!revokeDialog.open) $('refresh').focus();
  });

  // A restored page is still a new visit to the settings screen.
  window.addEventListener('pageshow', event => {
    if (event.persisted) $('auditPanel').open = false;
  });
  $('origin').textContent = location.origin;
  form.addEventListener('input', () => { $('error').textContent = ''; });
  $('allowWrite').addEventListener('change', syncWrite);
  syncWrite();
  $('lifetimeKeep').addEventListener('change', syncLifetime);
  $('lifetimeTimed').addEventListener('change', syncLifetime);
  $('lifetimeNever').addEventListener('change', syncLifetime);
  $('allBoards').addEventListener('change', syncScope);
  syncLifetime();
  $('boardSearch').addEventListener('input', updateSelection);
  $('boardSearch').addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();
  });
  boardChoices.addEventListener('change', updateSelection);
  $('retry').addEventListener('click', refresh);
  $('refresh').addEventListener('click', refresh);
  i18n.onReady(refresh);
})();
