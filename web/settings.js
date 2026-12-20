(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const saved = key => {
    try { return localStorage.getItem(key); } catch { return null; }
  };

  function applyTheme(mode) {
    const html = document.documentElement;
    if (mode === 'light' || mode === 'dark') html.dataset.theme = mode;
    else delete html.dataset.theme;
    const theme = $('themeSelect');
    if (theme) {
      theme.value = html.dataset.theme || 'auto';
      window.popupUI?.sync(theme);
    }
  }

  applyTheme(saved('theme')); // Before first paint.
  addEventListener('storage', event => {
    if (event.key === 'theme' || event.key === null) applyTheme(saved('theme'));
  });
  // Recheck the session and administrator flag after back/forward restoration.
  addEventListener('pagehide', event => {
    if (event.persisted) $('settingsContent').hidden = true;
  });
  addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });

  function saveTheme(mode) {
    applyTheme(mode);
    try {
      localStorage.setItem('theme', mode);
      $('themeStatus').hidden = true;
    } catch {
      $('themeStatus').hidden = false;
    }
  }

  function setupCardTitleStyle() {
    // Keep the keys used by the board renderer and by earlier Profile screens.
    const selectors = [
      [$('cardTitleSize'), 'pref_card_title_size', '12px'],
      [$('cardTitleFont'), 'pref_card_title_font', 'inherit']
    ];
    for (const [control, key, fallback] of selectors) {
      const value = saved(key);
      control.value = Array.from(control.options).some(option => option.value === value) ? value : fallback;
      window.popupUI?.sync(control);
    }
    const status = $('cardTitleStyleStatus');
    $('applyCardTitleStyle').addEventListener('click', () => {
      let key = 'profile.saved';
      try {
        for (const [control, preference] of selectors) localStorage.setItem(preference, control.value);
      } catch {
        key = 'app.errors.failed';
      }
      status.dataset.t = key;
      status.textContent = t(key);
    });
  }

  async function request(path, options) {
    const response = await fetch(path, {
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', ...options
    });
    if (response.status === 401) location.replace('/web/login.html');
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response;
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const ready = new Promise(resolve => i18n.onReady(resolve));
    try {
      const {user} = await (await request('/api/auth/me')).json();
      if (!user) return location.replace('/web/login.html');
      await ready;
      if (user.lang && ['ru','en','auto'].includes(user.lang) && user.lang !== saved('lang')) await i18n.setLang(user.lang);
      if ($('settingsForm')) {
        const lang = $('langSelect');
        const initial = user.lang || saved('lang');
        let current = ['ru', 'en'].includes(initial) ? initial : 'auto';
        lang.value = current;
        window.popupUI?.sync(lang);
        lang.addEventListener('change', async () => {
          const next = lang.value;
          lang.disabled = true;
          $('languageError').hidden = true;
          try {
            await request('/api/me', {
              method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({lang: next})
            });
            current = next;
            await i18n.setLang(next);
          } catch (error) {
            lang.value = current;
            $('languageError').textContent = t('app.errors.cant_save', {msg: error.message});
            $('languageError').hidden = false;
          } finally {
            lang.disabled = false;
          }
        });

        const theme = $('themeSelect');
        applyTheme(saved('theme'));
        theme.addEventListener('change', () => saveTheme(theme.value));
        $('btnTheme').addEventListener('click', () => {
          saveTheme(theme.options[(theme.selectedIndex + 1) % theme.length].value);
        });
        const grouping = $('cardGrouping');
        if (grouping) {
          const syncGrouping = () => { grouping.checked = cardGrouping.enabled(user.id); };
          syncGrouping();
          addEventListener('storage', syncGrouping);
          grouping.addEventListener('change', () => {
            const saved = cardGrouping.save(user.id, grouping.checked);
            $('cardGroupingError').hidden = saved;
            if (!saved) syncGrouping();
          });
        }
        setupCardTitleStyle();
      }
      const admin = $('btnAdmin');
      if (admin) admin.hidden = user.is_admin !== true;
      $('settingsStatus').hidden = true;
      $('settingsContent').hidden = false;
    } catch {
      await ready;
      $('settingsStatus').removeAttribute('data-t');
      $('settingsStatus').textContent = t('app.errors.failed');
      $('settingsRetry').hidden = false;
    }
  });
})();
