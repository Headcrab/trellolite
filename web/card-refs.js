// A reference is assigned by the server once. Never infer it from the
// current board, title or URL. A private link does not create a share token.
(() => {
  'use strict';
  const storageKey = 'trellolite:pending-card';
  const tr = (name, params) => t('app.refs.' + name, params);
  function normalize(value) {
    const text = typeof value === 'string' ? value.trim().replace(/^#/, '') : '';
    return /^[A-Za-z0-9]{1,4}-[1-9][0-9]{0,18}$/.test(text) ? text.toUpperCase() : '';
  }
  function path(code) {
    return '/?card=' + encodeURIComponent(normalize(code));
  }

  // Password login can redirect directly. OAuth returns to /; carry only a
  // validated code across that same-tab trip, never an arbitrary return URL.
  function rememberLogin() {
    const code = normalize(new URLSearchParams(location.search).get('card'));
    try {
      if (code) sessionStorage.setItem(storageKey, JSON.stringify({code, until:Date.now() + 600000}));
      else sessionStorage.removeItem(storageKey);
    } catch {}
    return code ? path(code) : '/';
  }
  function consumeLogin() {
    try {
      const raw = sessionStorage.getItem(storageKey);
      sessionStorage.removeItem(storageKey);
      const saved = JSON.parse(raw);
      if (saved?.until > Date.now()) return normalize(saved.code);
    } catch {}
    return '';
  }

  async function copy(button, code, link) {
    const text = link ? location.origin + path(code) : code;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The rest of the document is inert while a native modal is open.
      const field = document.createElement('textarea');
      field.value = text;
      field.readOnly = true;
      field.className = 'ref-clipboard';
      (button.closest('dialog') || document.body).append(field);
      try {
        field.select();
        if (!document.execCommand('copy')) throw new Error();
      } catch {
        window.prompt(tr('manual'), text);
        return;
      } finally {
        field.remove();
        button.focus({preventScroll:true});
      }
    }
    const status = document.createElement('div');
    status.className = 'ref-status';
    status.setAttribute('role','status');
    const parent = button.closest('dialog') || document.body;
    parent.querySelector(':scope > .ref-status')?.remove();
    parent.append(status);
    status.textContent = link ? tr('linkCopied') : tr('copied',{code});
    setTimeout(() => status.remove(), 1800);
  }

  function button(code, link = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = link ? 'btn ref-link' : 'card-code';
    btn.title = link ? tr('linkHint') : tr('copy',{code});
    btn.setAttribute('aria-label', btn.title);
    btn.textContent = link ? tr('link') : code;
    btn.onclick = e => { e.stopPropagation(); copy(btn, code, link); };
    return btn;
  }
  function controls(container, c, prefix) {
    const code = normalize(c.code);
    container.replaceChildren();
    container.hidden = !code;
    if (!code) return;
    const codeButton = button(code);
    const linkButton = button(code, true);
    codeButton.id = prefix + 'Code';
    linkButton.id = prefix + 'Link';
    container.append(codeButton, linkButton);
  }

  window.cardRefs = {normalize, path, rememberLogin, consumeLogin, button, controls};
})();
