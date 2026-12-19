(() => {
  'use strict';
  const pages = new Set(['/', '/web/settings.html', '/web/interface.html', '/web/profile.html', '/web/agents.html', '/web/admin.html']);
  function board(value) {
    const id = String(value ?? '');
    return /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id)) ? id : '';
  }
  function link(path, source = new URLSearchParams(location.search).get('board')) {
    // Only the numeric board ID is carried, not a destination supplied by the URL.
    const target = new URL(path, location.origin);
    if(target.origin !== location.origin || !pages.has(target.pathname)) return '/';
    const id = board(source);
    if(id) target.searchParams.set('board', id);
    else target.searchParams.delete('board');
    return target.pathname + target.search + target.hash;
  }
  document.addEventListener('DOMContentLoaded', () => {
    for(const anchor of document.querySelectorAll('a[data-settings-link]')) {
      anchor.setAttribute('href',link(anchor.getAttribute('href')));
    }
  });
  window.settingsNav = {board, link};
})();
