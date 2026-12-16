/* Edit agent group membership without mixing agent IDs with people or keys. */
(() => {
  'use strict';

  const label = (key, vars) => t('app.group_agents.' + key, vars);
  const limit = 50;
  let ui, current;

  function build() {
    const dialog = document.createElement('dialog');
    dialog.id = 'dlgGroupAgents';
    dialog.className = 'popup-surface group-agents-dialog';
    dialog.setAttribute('aria-labelledby', 'groupAgentsHeading');
    dialog.setAttribute('aria-describedby', 'groupAgentsHint');
    dialog.innerHTML = [
      '<form>',
      '<header><h3 id="groupAgentsHeading" data-t="app.group_agents.title">Агенты группы</h3><p class="ga-name"></p></header>',
      '<p id="groupAgentsHint" data-t="app.group_agents.hint">Добавление в группу не расширяет доступ ключа к доскам.</p>',
      '<p class="ga-status" role="status" aria-live="polite"></p>',
      '<button type="button" class="btn ga-reload" data-t="app.group_agents.reload" hidden>Загрузить заново</button>',
      '<p class="ga-instructions" hidden data-t="app.group_agents.selection">Отметьте, кого оставить или добавить. Снимите отметку, чтобы убрать агента.</p>',
      '<div class="ga-sections" hidden></div>',
      '<p class="ga-summary" role="status" aria-live="polite"></p>',
      '<menu><button type="button" class="btn ga-cancel" data-t="app.dialogs.cancel" autofocus>Отмена</button>',
      '<button type="submit" class="btn primary ga-save" data-t="app.dialogs.groups.save" disabled>Сохранить</button></menu>',
      '</form>',
    ].join('');
    document.body.append(dialog);
    const find = selector => dialog.querySelector(selector);
    const panel = {dialog, name:find('.ga-name'), status:find('.ga-status'), summary:find('.ga-summary'),
      sections:find('.ga-sections'), instructions:find('.ga-instructions'), save:find('.ga-save'), cancel:find('.ga-cancel'), reload:find('.ga-reload')};
    find('form').addEventListener('submit', event => {
      event.preventDefault();
      if (current && !panel.save.disabled) void persist(current);
    });
    panel.cancel.addEventListener('click', () => { if (!current?.saving) dialog.close('cancel'); });
    panel.reload.addEventListener('click', () => { if (current && !current.saving) void load(current); });
    dialog.addEventListener('cancel', event => { if (current?.saving) event.preventDefault(); });
    panel.sections.addEventListener('change', () => { if (current) sync(current); });
    return panel;
  }

  function isCurrent(draft) { return draft === current && ui.dialog.open; }

  async function request(id, method, delta) {
    const response = await fetch('/api/groups/' + id + '/agents', {
      method, credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
      signal:AbortSignal.timeout(12000),
      ...(delta && {headers:{'Content-Type':'application/json'},body:JSON.stringify(delta)}),
    });
    if (!response.ok) {
      const failure = new Error('Group request failed');
      failure.status = response.status;
      throw failure;
    }
    return response.json();
  }

  function setStatus(key, error = false) {
    ui.status.textContent = key ? label(key) : '';
    ui.status.classList.toggle('ga-error', error);
  }

  function profiles(rows, excluded = new Set()) {
    const result = new Map();
    if (!Array.isArray(rows)) throw new Error('Expected a profile list');
    for (const item of rows) {
      const id = item?.id;
      if (!Number.isSafeInteger(id) || id <= 0 || typeof item.name !== 'string') throw new Error('Invalid profile');
      if (!excluded.has(id)) result.set(id, item.name);
    }
    return result;
  }

  function section(heading, empty, entries, member, duplicates) {
    const fieldset = document.createElement('fieldset');
    const title = document.createElement('legend');
    title.textContent = label(heading);
    fieldset.append(title);
    if (!entries.size) {
      const message = document.createElement('p');
      message.textContent = label(empty);
      fieldset.append(message);
    }
    for (const [id, name] of entries) {
      const row = document.createElement('label');
      row.className = 'ga-option';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = member;
      input.dataset.profile = String(id);
      input.dataset.member = member ? '1' : '0';
      const identity = document.createElement('span');
      identity.textContent = (name || label('profile')) + (duplicates.has(name) || !name ? ' (#' + id + ')' : '');
      row.append(input,identity);
      fieldset.append(row);
    }
    return fieldset;
  }

  function changes() {
    const add = [], remove = [];
    for (const box of ui.sections.querySelectorAll('input[data-profile]')) {
      const member = box.dataset.member === '1';
      if (member === box.checked) continue;
      (member ? remove : add).push(Number(box.dataset.profile));
    }
    return {add,remove};
  }

  function sync(draft) {
    const {add,remove} = changes();
    const total = add.length + remove.length;
    ui.save.disabled = !draft.ready || draft.saving || total === 0 || total > limit;
    ui.cancel.disabled = draft.saving;
    ui.sections.setAttribute('aria-busy', draft.saving || draft.loading ? 'true' : 'false');
    for (const set of ui.sections.querySelectorAll('fieldset')) set.disabled = draft.saving || !draft.ready;
    ui.summary.textContent = !total ? '' : total > limit ? label('limit',{limit}) :
      label('pending',{add:add.length,remove:remove.length});
  }

  async function load(draft) {
    const nonce = ++draft.load;
    draft.ready = false;
    draft.loading = true;
    ui.sections.replaceChildren();
    ui.sections.hidden = true;
    ui.instructions.hidden = true;
    if (document.activeElement === ui.reload) ui.cancel.focus();
    ui.reload.hidden = true;
    setStatus('loading');
    sync(draft);
    try {
      const value = await request(draft.id,'GET');
      if (!isCurrent(draft) || draft.load !== nonce) return;
      const members = profiles(value.agents);
      const available = profiles(value.available, new Set(members.keys()));
      const allNames = new Set(), duplicateNames = new Set();
      for (const name of [...members.values(), ...available.values()]) {
        if (allNames.has(name)) duplicateNames.add(name);
        allNames.add(name);
      }
      ui.sections.append(section('members','members_empty',members,true,duplicateNames),
        section('available','available_empty',available,false,duplicateNames));
      ui.sections.hidden = false;
      ui.instructions.hidden = false;
      draft.ready = true;
      setStatus('');
    } catch (error) {
      if (!isCurrent(draft) || draft.load !== nonce) return;
      const denied = [401,403].includes(error.status);
      setStatus(denied ? 'denied' : 'load_error', true);
      ui.reload.hidden = denied;
    } finally {
      if (isCurrent(draft) && draft.load === nonce) { draft.loading = false; sync(draft); }
    }
  }

  async function persist(draft) {
    const delta = changes();
    draft.saving = true;
    setStatus('saving');
    sync(draft);
    try {
      const result = await request(draft.id,'PATCH',delta);
      if (result.ok !== true) throw new Error('Group change not confirmed');
      if (isCurrent(draft)) {
        draft.saving = false;
        ui.cancel.disabled = false;
        ui.dialog.close('saved');
        window.popupUI?.notice(label('saved'));
      }
    } catch (error) {
      if (!isCurrent(draft)) return;
      if ([401,403].includes(error.status)) {
        draft.ready = false;
        setStatus('denied', true);
      } else {
        const stale = error.status === 400 || error.status === 409;
        if (stale) draft.ready = false;
        setStatus(stale ? 'stale' : 'save_error', true);
        ui.reload.hidden = false;
      }
    } finally {
      draft.saving = false;
      if (isCurrent(draft)) sync(draft);
    }
  }

  window.groupAgents = {
    open(id, name) {
      if (!Number.isSafeInteger(id) || id <= 0) return;
      ui ??= build();
      if (ui.dialog.open) return;
      const draft = {id, load:0, ready:false, loading:false, saving:false};
      current = draft;
      window.i18n?.apply(ui.dialog);
      ui.name.textContent = name || '#' + id;
      ui.dialog.returnValue = '';
      ui.dialog.showModal();
      void load(draft);
    },
  };
})();
