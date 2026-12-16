/* Visual material, independent of the light/dark preference and the account. */
(() => {
  const key = 'trellolite.material';
  const root = document.documentElement;
  let glass = false;
  let toggle;
  let status;
  // These three views do not initialize the account-independent color preference.
  const syncColor = ['/web/analytics.html', '/web/archive.html', '/web/admin.html'].includes(location.pathname);
  function apply(enabled) {
    glass = enabled;
    if (glass) root.dataset.material = 'glass';
    else root.removeAttribute('data-material');
    if (toggle) toggle.checked = glass;
    if (syncColor) {
      let color;
      if (glass) {
        try { color = localStorage.getItem('theme'); } catch {}
      }
      if (color === 'light' || color === 'dark') root.dataset.theme = color;
      else root.removeAttribute('data-theme');
    }
  }
  function read() {
    try { return localStorage.getItem(key) === 'glass'; }
    catch { return false; }
  }
  apply(read()); // Before CSS and first paint, including on back/forward navigation.
  addEventListener('storage', event => {
    if (event.key === key || event.key === null || (syncColor && event.key === 'theme')) apply(read());
  });
  addEventListener('pageshow', event => { if (event.persisted) apply(read()); });
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.getElementById('glassMaterial');
    if (!toggle) return;
    status = document.getElementById('glassStatus');
    apply(glass);
    toggle.addEventListener('change', () => {
      apply(toggle.checked);
      try {
        if (glass) localStorage.setItem(key, 'glass');
        else localStorage.removeItem(key);
        status.hidden = true;
      } catch {
        status.hidden = false;
      }
    });
  }, {once: true});
})();
