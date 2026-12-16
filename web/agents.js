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
  let revoking;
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
    return response.json();
  }

  function setBusy(value) {
    busy = value;
    for (const button of document.querySelectorAll('main button')) button.disabled = value;
    $('createKey').disabled = value || unverified;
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
    updateSelection();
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
      heading.append(node('h3', key.name + ' · #' + key.id), revoke);
      const level = key.permissions.includes('write') ? 'editing' : 'reading';
      const permissions = [tr(level)];
      if (key.permissions.includes('create_boards')) permissions.push(tr('creating'));
      const ids = key.board_ids || [];
      const scope = node('p', ids.length ? ids.map(boardName).join(', ') : tr('noAssigned'), 'muted');
      const used = key.last_used_at ? tr('used', {date: date(key.last_used_at)}) : tr('unused');
      const expires = new Date(key.expires_at) <= new Date() ? 'expired' : 'expires';
      row.append(heading, node('strong', permissions.join(' · ')), scope,
        node('p', tr(expires, {date: date(key.expires_at)}) + ' · ' + used, 'muted'));
      list.append(row);
    }
  }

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
    setBusy(true);
    $('status').textContent = t('settings.loading');
    try {
      const [{user}, choices, agents, events] = await Promise.all([
        request('/api/auth/me'), request('/api/boards?scope=all'), request(endpoint),
        request(endpoint + '/audit').catch(() => undefined)
      ]);
      if (!user) { location.replace('/web/login.html'); return; }
      if (user.lang && user.lang !== i18n.lang) await i18n.setLang(user.lang);
      unverified = user.email_verified === false;
      $('verifyHint').hidden = !unverified;
      boards = new Map((choices || []).map(board => [board.id, board.title]));
      keys = agents || [];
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
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || unverified) return;
    const payload = {
      name: $('agentName').value.trim(),
      expires_days: $('expiresDays').valueAsNumber,
      board_ids: selected(),
      write: $('allowWrite').checked,
      create_boards: $('allowCreate').checked
    };
    if (!payload.name) {
      $('error').textContent = tr('nameError');
      $('agentName').focus();
      return;
    }
    if ((!payload.board_ids.length && !payload.create_boards) || payload.board_ids.length > 100) {
      $('error').textContent = tr('scopeError');
      return;
    }
    setBusy(true);
    $('error').textContent = '';
    try {
      const {token, agent} = await request(endpoint, 'POST', payload);
      if (!token || !agent) throw new Error('incomplete response');
      $('tokenValue').textContent = token;
      tokenDialog.showModal();
      form.reset();
      syncWrite();
      updateSelection();
      keys.unshift(agent);
      renderKeys();
    } catch (error) {
      const message = {403: 'forbidden', 409: 'limit', 429: 'slowDown'};
      $('error').textContent = tr(message[error.status] ||
        (error.status >= 400 && error.status < 500 ? 'denied' : 'unknown'));
    } finally {
      setBusy(false);
    }
  });

  function clearToken() {
    $('tokenValue').textContent = '';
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
  $('doneKey').addEventListener('click', () => tokenDialog.close());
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

  $('origin').textContent = location.origin;
  form.addEventListener('input', () => { $('error').textContent = ''; });
  $('allowWrite').addEventListener('change', syncWrite);
  $('boardSearch').addEventListener('input', updateSelection);
  $('boardSearch').addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();
  });
  boardChoices.addEventListener('change', updateSelection);
  $('retry').addEventListener('click', refresh);
  $('refresh').addEventListener('click', refresh);
  i18n.onReady(refresh);
})();
