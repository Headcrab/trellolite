// Admin Panel JavaScript
const adminApi = {
  // Users
  async listUsers(q, limit, sort, direction) {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (sort) { p.set('sort',sort); p.set('direction',direction); }
    if (limit) p.set('limit', String(limit));
    return fetchJSON(`/api/admin/users${p.toString() ? ('?' + p.toString()) : ''}`);
  },
  async createUser(payload) {
    return fetchJSON('/api/admin/users', { method: 'POST', body: payload });
  },
  async updateUser(id, payload) {
    return fetchJSON(`/api/admin/users/${id}`, { method: 'PATCH', body: payload });
  },
  async deleteUser(id) {
    return fetchJSON(`/api/admin/users/${id}`, { method: 'DELETE' });
  },

  // Groups
  async listGroups() {
    return fetchJSON('/api/admin/groups');
  },
  async createGroup(name) {
    return fetchJSON('/api/admin/groups', { method: 'POST', body: { name } });
  },
  async deleteGroup(id) {
    return fetchJSON(`/api/admin/groups/${id}`, { method: 'DELETE' });
  },
  async getGroupUsers(id) {
    return fetchJSON(`/api/admin/groups/${id}/users`);
  },
  async addUserToGroup(groupId, userId) {
    return fetchJSON(`/api/admin/groups/${groupId}/users`, { method: 'POST', body: { user_id: userId } });
  },
  async removeUserFromGroup(groupId, userId) {
    return fetchJSON(`/api/admin/groups/${groupId}/users/${userId}`, { method: 'DELETE' });
  },

  // Auth & Providers
  async me() {
    return fetchJSON('/api/auth/me');
  },
  async logout() {
    return fetchJSON('/api/auth/logout', { method: 'POST' });
  },
  async getProviders() {
    return fetchJSON('/api/auth/providers');
  }
};

// Shared fetch function
async function fetchJSON(url, opts = {}) {
  const init = { headers: { 'Content-Type': 'application/json' } };
  if (opts.method) init.method = opts.method;
  if (opts.body) init.body = JSON.stringify(opts.body);
  
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      if (j && j.error) msg = j.error;
    } catch {}
    if (res.status === 401) {
      location.href = '/web/login.html';
      return Promise.reject(new Error('unauthorized'));
    }
    throw new Error(msg);
  }
  
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Global state
const adminState = {
  user: null,
  sort: 'id', direction: 'desc', usersRequest: 0,
  users: [],
  groups: [],
  managedGroups: new Set(),
  currentTab: 'users'
};

// DOM helpers
const $ = (id) => document.getElementById(id);
const $$ = (selector) => document.querySelectorAll(selector);

// Utility functions
function formatDate(dateStr) {
  if (!dateStr) return '—';
  try {
    // Use current locale from i18n if available
    const lang = (window.i18n && i18n.lang) ? i18n.lang : undefined;
    return new Date(dateStr).toLocaleDateString(lang || undefined);
  } catch {
    return new Date(dateStr).toLocaleDateString();
  }
}

function showStatus(elementId, message, type = 'info') {
  const el = $(elementId);
  if (!el) return;
  el.textContent = message;
  el.className = `form-status ${type}`;
  setTimeout(() => {
    el.textContent = '';
    el.className = 'form-status';
  }, 3000);
}

function confirmDialog(message) {
  const dialog = $('dlgConfirm');
  if(dialog.open || dialog.dataset.pending) return Promise.resolve(false);
  dialog.dataset.pending = '1';
  const ok = $('btnConfirmOk'), cancel = $('btnCancelConfirm');
  $('confirmMessage').textContent = message || (window.t ? t('app.dialogs.are_you_sure') : 'Вы уверены?');
  return new Promise(resolve => {
    const accept = () => dialog.close('ok');
    const dismiss = () => dialog.close('cancel');
    const closed = () => {
      delete dialog.dataset.pending;
      ok.removeEventListener('click', accept);
      cancel.removeEventListener('click', dismiss);
      resolve(dialog.returnValue === 'ok');
    };
    dialog.addEventListener('close', closed, {once:true});
    ok.addEventListener('click', accept);
    cancel.addEventListener('click', dismiss);
    dialog.returnValue = '';
    dialog.showModal();
    cancel.focus();
  });
}

// Tab management
function switchTab(tabName) {
  // Update tab buttons
  $$('.tab-btn').forEach(btn => btn.classList.remove('active'));
  $(`tab${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`).classList.add('active');
  
  // Update tab content
  $$('.tab-content').forEach(content => content.classList.remove('active'));
  $(`${tabName}Tab`).classList.add('active');
  
  adminState.currentTab = tabName;
  $('adminUserName').href = settingsNav.link('/web/profile.html?from=admin&tab=' + tabName);
  
  // Load data for the tab
  switch (tabName) {
    case 'users':
      loadUsers();
      break;
    case 'groups':
      loadGroups();
      break;
    case 'settings':
      loadSettings();
      break;
  }
}

// Users management
async function loadUsers() {
  const request = ++adminState.usersRequest;
  try {
    const users = await adminApi.listUsers($('userSearch').value.trim(), 100, adminState.sort, adminState.direction);
    if (request !== adminState.usersRequest) return;
    adminState.users = Array.isArray(users) ? users : [];
    renderUsers();
  } catch (err) {
    if (request !== adminState.usersRequest) return;
    adminState.users = [];
    const txt = (window.t ? t('app.board.load_error') : 'Ошибка загрузки') + ': ' + err.message;
    $('usersTableBody').innerHTML = `<tr><td colspan="8" class="loading">${escapeHtml(txt)}</td></tr>`;
  }
}

function formatLogin(value) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return t('admin.users.unknown_login');
  return date.toLocaleString(i18n.lang, {dateStyle:'medium', timeStyle:'medium'});
}

function renderUsers() {
  const tbody = $('usersTableBody');
  if (!adminState.users.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="loading">${window.t ? t('admin.users.not_found') : 'Пользователи не найдены'}</td></tr>`;
    return;
  }
  
  tbody.innerHTML = adminState.users.map(user => `
    <tr>
      <td>${user.id}</td>
      <td>${escapeHtml(user.name)}</td>
      <td>${escapeHtml(user.email)}</td>
      <td>${formatDate(user.created_at)}</td>
      <td>${formatLogin(user.last_login_at)}</td>
  <td><span class="status ${user.is_admin ? 'active' : 'inactive'}">${user.is_admin ? (window.t ? t('admin.users.yes') : 'Да') : (window.t ? t('admin.users.no') : 'Нет')}</span></td>
  <td><span class="status ${user.email_verified ? 'active' : 'inactive'}">${user.email_verified ? (window.t ? t('admin.users.verified') : 'Подтв.') : (window.t ? t('admin.users.not_verified') : 'Не подтв.')}</span></td>
      <td>
        <div class="table-actions">
          <button class="btn btn-sm btn-edit" data-action="edit" data-id="${user.id}">${window.t ? t('admin.users.edit') : 'Изменить'}</button>
          <button class="btn btn-sm btn-delete" data-action="delete" data-id="${user.id}">${window.t ? t('admin.users.delete') : 'Удалить'}</button>
        </div>
      </td>
    </tr>
  `).join('');

  // Bind row actions
  tbody.querySelectorAll('button[data-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.currentTarget.getAttribute('data-id'));
      const act = e.currentTarget.getAttribute('data-action');
      if (act === 'edit') editUser(id);
      if (act === 'delete') deleteUser(id);
    });
  });
}

function openUserDialog(user = null) {
  const isEdit = !!user;
  if (window.t) {
    $('userDialogTitle').textContent = isEdit ? t('admin.users.dlg_title_edit') : t('admin.users.dlg_title_new');
  } else {
    $('userDialogTitle').textContent = isEdit ? 'Редактировать пользователя' : 'Создать пользователя';
  }
  $('userId').value = isEdit ? user.id : '';
  $('userName').value = isEdit ? user.name : '';
  $('userEmail').value = isEdit ? user.email : '';
  $('userPassword').value = '';
  $('userIsAdmin').checked = isEdit ? user.is_admin : false;
  const cbVerified = $('userEmailVerified');
  if (cbVerified) cbVerified.checked = isEdit ? !!user.email_verified : false;
  const badge = $('userEmailVerifiedBadge');
  if (badge) {
    if (isEdit) {
      const ok = !!user.email_verified;
      badge.textContent = ok ? (window.t ? t('admin.users.form.email_verified') : 'Почта подтверждена') : (window.t ? t('admin.users.not_verified') : 'Почта не подтверждена');
      badge.className = `status ${ok ? 'active' : 'inactive'}`;
      badge.style.display = '';
    } else {
      badge.textContent = '—';
      badge.className = 'status';
      badge.style.display = 'none';
    }
  }
  
  // Hide password field for existing users
  const passwordField = $('passwordField');
  if (passwordField) {
    passwordField.style.display = isEdit ? 'none' : 'block';
  }
  $('userPassword').required = !isEdit;
  
  // Clear any previous status
  const statusEl = $('userFormStatus');
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.className = 'form-status';
  }
  
  $('dlgUser').showModal();
}

async function saveUser() {
  const form = $('formUser');
  const formData = new FormData(form);
  const userId = formData.get('id');
  const isEdit = !!userId;

  const payload = {
    name: formData.get('name'),
    email: formData.get('email'),
  is_admin: formData.has('is_admin'),
  email_verified: formData.has('email_verified')
  };

  if (!isEdit) {
    payload.password = formData.get('password');
  }

  try {
    if (isEdit) {
      await adminApi.updateUser(userId, payload);
  showStatus('userFormStatus', window.t ? t('admin.users.updated') : 'Пользователь обновлен', 'success');
    } else {
      await adminApi.createUser(payload);
  showStatus('userFormStatus', window.t ? t('admin.users.created_ok') : 'Пользователь создан', 'success');
    }
    // brief delay to show success then close
    setTimeout(() => {
      $('dlgUser').close();
      loadUsers();
    }, 250);
  } catch (err) {
  const txt = (window.t ? t('app.errors.failed') : 'Ошибка') + `: ${err.message}`;
  showStatus('userFormStatus', txt, 'error');
  }
}

async function editUser(userId) {
  const user = adminState.users.find(u => u.id === userId);
  if (user) {
    openUserDialog(user);
  }
}

async function deleteUser(userId) {
  const user = adminState.users.find(u => u.id === userId);
  if (!user) return;
  
  const confirmed = await confirmDialog(window.t ? t('admin.users.delete_q', { name: user.name }) : `Удалить пользователя "${user.name}"?`);
  if (!confirmed) return;
  
  try {
    await adminApi.deleteUser(userId);
  showStatus('membersStatus', window.t ? t('admin.users.deleted') : 'Пользователь удален', 'success');
    loadUsers();
  } catch (err) {
  const txt = window.t ? t('admin.users.delete_err', { msg: err.message }) : `Ошибка удаления: ${err.message}`;
  showStatus('membersStatus', txt, 'error');
  }
}

// Groups management
async function loadGroups() {
  try {
    const [groups, memberships] = await Promise.all([
      adminApi.listGroups(),
      adminState.user?.email_verified !== false
        ? fetchJSON('/api/my/groups').catch(() => []) : [],
    ]);
    adminState.managedGroups = new Set((Array.isArray(memberships) ? memberships : [])
      .filter(group => group.role >= 2).map(group => group.id));
    console.log('API response for groups:', groups);
    adminState.groups = Array.isArray(groups) ? groups : (groups.groups || []);
    console.log('Parsed groups:', adminState.groups);
    renderGroups();
  } catch (err) {
    console.error('Failed to load groups:', err);
  const txt = (window.t ? t('app.board.load_error') : 'Ошибка загрузки') + ': ' + err.message;
  $('groupsTableBody').innerHTML = `<tr><td colspan="5" class="loading">${txt}</td></tr>`;
  }
}

function renderGroups() {
  const tbody = $('groupsTableBody');
  if (!adminState.groups.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="loading">${window.t ? t('admin.groups.not_found') : 'Группы не найдены'}</td></tr>`;
    return;
  }
  
  tbody.innerHTML = adminState.groups.map(group => `
    <tr>
      <td>${group.id}</td>
      <td>${escapeHtml(group.name)}</td>
      <td>${group.member_count || 0}</td>
      <td>${formatDate(group.created_at)}</td>
      <td>
        <div class="table-actions">
          <button class="btn btn-sm btn-members" data-action="members" data-id="${group.id}">${window.t ? t('admin.groups.members') : 'Участники'}</button>
          ${adminState.managedGroups.has(group.id) ? `<button type="button" class="btn btn-sm btn-members" data-action="agents" data-id="${group.id}">${t('app.group_agents.manage')}</button>` : ''}
          <button class="btn btn-sm btn-delete" data-action="delete" data-id="${group.id}">${window.t ? t('admin.groups.delete') : 'Удалить'}</button>
        </div>
      </td>
    </tr>
  `).join('');

  // Bind row actions
  tbody.querySelectorAll('button[data-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = Number(e.currentTarget.getAttribute('data-id'));
      const act = e.currentTarget.getAttribute('data-action');
      if (act === 'members') {
        const row = e.currentTarget.closest('tr');
        const nameCell = row && row.children[1] ? row.children[1].textContent : '';
        openGroupMembers(id, nameCell || 'Группа');
      } else if (act === 'agents') {
        const name = e.currentTarget.closest('tr')?.children[1]?.textContent;
        if (adminState.managedGroups.has(id)) window.groupAgents.open(id,name);
      } else if (act === 'delete') {
        deleteGroup(id);
      }
    });
  });
}

function openGroupDialog(group = null) {
  const isEdit = !!group;
  if (window.t) {
    $('groupDialogTitle').textContent = isEdit ? t('admin.groups.dlg_title_edit') : t('admin.groups.dlg_title_new');
  } else {
    $('groupDialogTitle').textContent = isEdit ? 'Редактировать группу' : 'Создать группу';
  }
  $('groupId').value = isEdit ? group.id : '';
  $('groupName').value = isEdit ? group.name : '';
  
  // Clear any previous status
  const statusEl = $('groupFormStatus');
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.className = 'form-status';
  }
  
  $('dlgGroup').showModal();
}

async function saveGroup() {
  const form = $('formGroup');
  const formData = new FormData(form);
  const name = formData.get('name');
  
  try {
    await adminApi.createGroup(name);
  showStatus('groupFormStatus', window.t ? t('admin.groups.created_ok') : 'Группа создана', 'success');
    // brief delay to show success then close
    setTimeout(() => {
      $('dlgGroup').close();
      loadGroups();
    }, 250);
  } catch (err) {
  const txt = (window.t ? t('app.errors.failed') : 'Ошибка') + `: ${err.message}`;
  showStatus('groupFormStatus', txt, 'error');
  }
}

async function deleteGroup(groupId) {
  const group = adminState.groups.find(g => g.id === groupId);
  if (!group) return;
  
  const confirmed = await confirmDialog(window.t ? t('admin.groups.delete_q', { name: group.name }) : `Удалить группу "${group.name}"?`);
  if (!confirmed) return;
  
  try {
    await adminApi.deleteGroup(groupId);
  showStatus('membersStatus', window.t ? t('admin.groups.deleted') : 'Группа удалена', 'success');
    loadGroups();
  } catch (err) {
  const txt = window.t ? t('admin.groups.delete_err', { msg: err.message }) : `Ошибка удаления: ${err.message}`;
  showStatus('membersStatus', txt, 'error');
  }
}

// Group members management
async function openGroupMembers(groupId, groupName) {
  $('groupMembersTitle').textContent = groupName;
  $('dlgGroupMembers').showModal();
  
  try {
    const users = await adminApi.getGroupUsers(groupId);
    const members = Array.isArray(users) ? users : (users.users || []);
    renderGroupMembers(members, groupId);
  } catch (err) {
    showStatus('membersStatus', `Ошибка загрузки участников: ${err.message}`, 'error');
  }
}

function renderGroupMembers(members, groupId) {
  const list = $('membersList');
  if (!members.length) {
    const txt = window.t ? t('admin.groups.members_empty') : 'Участников нет';
    list.innerHTML = `<div class="member-item-modern" style="justify-content: center; color: var(--muted);">${txt}</div>`;
    return;
  }
  
  list.innerHTML = members.map(member => `
    <div class="member-item-modern">
      <div class="member-info-modern">
        <div class="member-name-modern">${escapeHtml(member.name)}</div>
        <div class="member-email-modern">${escapeHtml(member.email)}</div>
      </div>
  <button class="btn-remove" onclick="removeFromGroup(${groupId}, ${member.id})">${window.t ? t('admin.groups.delete') : 'Удалить'}</button>
    </div>
  `).join('');
}

async function removeFromGroup(groupId, userId) {
  try {
    await adminApi.removeUserFromGroup(groupId, userId);
  // Reuse group delete success text is misleading; show generic success
  showStatus('membersStatus', window.t ? t('app.dialogs.ok') : 'ОК', 'success');
    // Reload members
    const groupName = $('groupMembersTitle').textContent;
    openGroupMembers(groupId, groupName);
  } catch (err) {
  const txt = (window.t ? t('app.errors.failed') : 'Ошибка') + `: ${err.message}`;
  showStatus('membersStatus', txt, 'error');
  }
}

// Settings
async function loadSettings() {
  try {
    // Load OAuth providers via admin system endpoint
    const sys = await fetchJSON('/api/admin/system');
    const hasGithub = sys?.oauth?.github === true;
    const hasGoogle = sys?.oauth?.google === true;
    const smtpConfigured = sys?.smtp?.configured === true;

    const githubEl = document.getElementById('githubStatus');
    const googleEl = document.getElementById('googleStatus');
    const smtpEl = document.getElementById('smtpStatus');

  if (githubEl) { githubEl.textContent = hasGithub ? (window.t ? t('admin.settings.configured') : 'Настроен') : (window.t ? t('admin.settings.not_configured') : 'Не настроен'); githubEl.className = `status ${hasGithub ? 'active' : 'inactive'}`; }
  if (googleEl) { googleEl.textContent = hasGoogle ? (window.t ? t('admin.settings.configured') : 'Настроен') : (window.t ? t('admin.settings.not_configured') : 'Не настроен'); googleEl.className = `status ${hasGoogle ? 'active' : 'inactive'}`; }
  if (smtpEl) { smtpEl.textContent = smtpConfigured ? (window.t ? t('admin.settings.configured') : 'Настроен') : (window.t ? t('admin.settings.not_configured') : 'Не настроен'); smtpEl.className = `status ${smtpConfigured ? 'active' : 'inactive'}`; }

    // Load stats (basic, using current cached state)
    document.getElementById('totalUsers').textContent = adminState.users.length;
    document.getElementById('totalGroups').textContent = adminState.groups.length;
    document.getElementById('totalBoards').textContent = '—';
  } catch (err) {
    console.error('Failed to load settings:', err);
  }
}

// Search functionality
let searchTimeout;
function setupSearch() {
  $('userSearch').addEventListener('input', () => {
    ++adminState.usersRequest;
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      loadUsers();
    }, 300);
  });
  
  $('memberSearch').addEventListener('input', (e) => {
    // Search for users to add to group - would need additional implementation
    console.log('Search members:', e.target.value);
  });
}

// HTML escaping
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Event listeners
function setupEventListeners() {
  // Tab switching
  $$('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      switchTab(tab);
    });
  });
  
  $$('.user-sort').forEach(button => button.addEventListener('click', () => {
    const field = button.dataset.sort;
    adminState.direction = field === adminState.sort
      ? (adminState.direction === 'asc' ? 'desc' : 'asc')
      : (['last_login_at','created_at'].includes(field) ? 'desc' : 'asc');
    adminState.sort = field;
    $$('#usersTable th[aria-sort]').forEach(th => th.removeAttribute('aria-sort'));
    button.closest('th').setAttribute('aria-sort', adminState.direction === 'asc' ? 'ascending' : 'descending');
    clearTimeout(searchTimeout);
    loadUsers();
  }));

  $('btnAdminLogout').addEventListener('click', async () => {
    try {
      await adminApi.logout();
      location.href = '/web/login.html';
    } catch (err) {
  popupUI.error(((window.t ? t('app.errors.failed') : 'Ошибка') + ' ') + (window.t ? t('admin.logout') : 'выхода') + ': ' + err.message);
    }
  });
  
  // User management
  $('btnCreateUser').addEventListener('click', () => openUserDialog());
  const formUser = document.getElementById('formUser');
  if (formUser) {
    formUser.addEventListener('submit', (e) => {
      e.preventDefault();
      saveUser();
    });
  }
  const btnCloseUserDialog = document.getElementById('btnCloseUserDialog');
  if (btnCloseUserDialog) {
    btnCloseUserDialog.addEventListener('click', () => $('dlgUser').close());
  }
  const btnCancelUserDialog = document.getElementById('btnCancelUserDialog');
  if (btnCancelUserDialog) {
    btnCancelUserDialog.addEventListener('click', () => $('dlgUser').close());
  }  // Group management
  $('btnCreateGroup').addEventListener('click', () => openGroupDialog());
  const formGroup = document.getElementById('formGroup');
  if (formGroup) {
    formGroup.addEventListener('submit', (e) => {
      e.preventDefault();
      saveGroup();
    });
  }
  const btnCloseGroupDialog = document.getElementById('btnCloseGroupDialog');
  if (btnCloseGroupDialog) {
    btnCloseGroupDialog.addEventListener('click', () => $('dlgGroup').close());
  }
  const btnCancelGroupDialog = document.getElementById('btnCancelGroupDialog');
  if (btnCancelGroupDialog) {
    btnCancelGroupDialog.addEventListener('click', () => $('dlgGroup').close());
  }

  // Group members dialog
  $('btnCloseMembersDialog').addEventListener('click', () => {
    $('dlgGroupMembers').close();
  });

  // Search
  setupSearch();
}

// Initialize admin panel
async function initAdmin() {
  try {
    // Check if user is admin
    const me = await adminApi.me();
    if (!me.user) {
      location.href = '/web/login.html';
      return;
    }
    
    if (!me.user.is_admin) {
      await popupUI.message(window.t ? t('admin.access_denied') : 'Доступ запрещен. Требуются права администратора.');
      location.href = '/';
      return;
    }
    
    adminState.user = me.user;
    $('adminUserName').textContent = me.user.name;
    
    // Setup event listeners
    setupEventListeners();
    
    await new Promise(resolve => i18n.onReady(resolve));
    const tab = location.hash.slice(1);
    switchTab(['users','groups','settings'].includes(tab) ? tab : 'users');
    
  } catch (err) {
    console.error('Admin init failed:', err);
  const txt = (window.t ? t('app.errors.failed') : 'Ошибка') + ': ' + err.message;
  await popupUI.message(txt);
    location.href = '/';
  }
}

// Start the admin panel
document.addEventListener('DOMContentLoaded', initAdmin);

// Recheck the session before restoring cached administrator data.
addEventListener('pagehide', e => { if (e.persisted) document.body.style.visibility = 'hidden'; });
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
