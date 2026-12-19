/* Visual material, independent of the light/dark preference and the account. */
(() => {
  const key = 'trellolite.material';
  const root = document.documentElement;
  let glass = false;
  let toggle;
  let status;
  let filters;
  const optics = matchMedia('(min-width: 761px) and (pointer: fine) and (prefers-contrast: no-preference) and (prefers-reduced-transparency: no-preference) and (forced-colors: none)');

  function updateOptics() {
    if (!document.body) return;
    if (!glass || !optics.matches || !CSS.supports('backdrop-filter', 'url("#tl-glass-lens")')) {
      delete root.dataset.glassOptics;
      filters?.remove();
      return;
    }
    if (!filters) {
      const svg = (tag, attrs, parent) => {
        const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
        parent?.append(element);
        return element;
      };
      filters = svg('svg', {width: 0, height: 0, 'aria-hidden': 'true', class: 'material-filter'});
      const defs = svg('defs', {}, filters);
      const lens = svg('filter', {id: 'tl-glass-lens', x: 0, y: 0, width: 1, height: 1,
        filterUnits: 'objectBoundingBox', primitiveUnits: 'objectBoundingBox', 'color-interpolation-filters': 'sRGB'}, defs);
      svg('feImage', {href: '/web/material-lens.png', x: 0, y: 0, width: 1, height: 1,
        preserveAspectRatio: 'none', result: 'curvature'}, lens);
      svg('feDisplacementMap', {in: 'SourceGraphic', in2: 'curvature', xChannelSelector: 'R',
        yChannelSelector: 'G', scale: '0.08'}, lens);
    }
    if (!filters.isConnected) document.body.append(filters);
    root.dataset.glassOptics = 'true';
  }

  // Settings pages use the stored color in both materials. The standalone
  // archive/analytics views keep their existing glass-only behavior.
  const settingsColor = ['/web/settings.html','/web/interface.html','/web/profile.html','/web/agents.html','/web/admin.html'].includes(location.pathname);
  const syncColor = settingsColor || ['/web/analytics.html','/web/archive.html'].includes(location.pathname);
  function apply(enabled) {
    glass = enabled;
    if (glass) root.dataset.material = 'glass';
    else root.removeAttribute('data-material');
    if (toggle) toggle.checked = glass;
    updateOptics();
    if (syncColor) {
      let color;
      if (settingsColor || glass) {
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
  optics.addEventListener('change', updateOptics);
  addEventListener('storage', event => {
    if (event.key === key || event.key === null || (syncColor && event.key === 'theme')) apply(read());
  });
  addEventListener('pageshow', event => { if (event.persisted) apply(read()); });
  document.addEventListener('DOMContentLoaded', () => {
    updateOptics();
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
