/* Shared in-page popups. Native dialogs still own focus trapping, form dismissal and Escape. */
(() => {
  'use strict';
  const models = new WeakMap();
  const panels = [];
  let anchor, picker;
  const tr = (k, fallback) => window.t && t(k) !== k ? t(k) : fallback;
  function node(tag, cls, text){
    const el = document.createElement(tag);
    if(cls) el.className = cls;
    if(text != null) el.textContent = text;
    return el;
  }
  function button(cls, text){
    const el = node('button', cls, text);
    el.type = 'button';
    return el;
  }
  function topPanel(){
    for(let i = panels.length - 1; i >= 0; i--) if(panels[i].open && panels[i].isConnected) return panels[i];
    return [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
  }
  function prepare(panel){
    if(panel.classList.contains('popup-surface')) return;
    panel.classList.add('popup-surface');
    if(!panel.hasAttribute('aria-label') && !panel.hasAttribute('aria-labelledby') && panel.id){
      const heading = panel.querySelector('h1,h2,h3');
      if(heading){
        if(!heading.id) heading.id = panel.id + 'PopupTitle';
        panel.setAttribute('aria-labelledby', heading.id);
      }
    }
    if(panel.id === 'tokenDialog' || panel.classList.contains('popup-copy') || panel.querySelector('input[type=password]'))
      panel.classList.add('popup-sensitive');
  }
  function locate(surface, location){
    if(!location) return;
    const rect = surface.getBoundingClientRect();
    const percent = (pos, offset, size) => Math.min(92, Math.max(8, 100 * (pos - offset) / Math.max(1,size)));
    surface.style.setProperty('--tl-origin', percent(location.x,rect.left,rect.width) + '% ' +
      percent(location.y,rect.top,rect.height) + '%');
  }
  function retire(dialog){
    if(dialog.classList.contains('popup-sensitive') || matchMedia('(prefers-reduced-motion: reduce)').matches){
      dialog.remove();
      return;
    }
    // The modal is already closed and inert. Only its exit paint is retained.
    const remove = () => dialog.remove();
    dialog.addEventListener('transitionend', event => {
      if(event.target === dialog && event.propertyName === 'opacity') remove();
    });
    setTimeout(remove,190);
  }
  function makePanel(id, title, css = ''){
    const previous = document.getElementById(id);
    if(previous && !previous.open) previous.remove();
    const dialog = node('dialog', 'popup-surface ' + css);
    dialog.id = id;
    const heading = node('h3', 'popup-title', title);
    heading.id = id + 'Title';
    dialog.setAttribute('aria-labelledby', heading.id);
    dialog.append(heading);
    document.body.append(dialog);
    return dialog;
  }
  function notice(text, {error = false} = {}){
    const parent = topPanel();
    parent.querySelector(':scope > .popup-toast')?.remove();
    const toast = node('div', 'popup-toast' + (error ? ' popup-error' : ''), String(text));
    toast.setAttribute('role', error ? 'alert' : 'status');
    parent.append(toast);
    // The notice is not interactive, and its exit never delays the underlying operation.
    const lifetime = error ? 6600 : 2200;
    setTimeout(() => {
      if(!toast.isConnected) return;
      toast.classList.add('popup-toast-out');
      setTimeout(() => toast.remove(), 180);
    }, lifetime);
  }
  function singleMessage(text, title, value){
    const isCopy = value !== undefined;
    return new Promise(resolve => {
      const dialog = makePanel(isCopy ? 'popupCopy' : 'popupMessage',
        title || tr('app.errors.failed', 'Ошибка'), isCopy ? 'popup-copy popup-sensitive' : '');
      let field;
      if(isCopy){
        field = node('textarea','popup-copy-field');
        field.readOnly = true;
        field.inputMode = 'none';
        field.setAttribute('aria-labelledby', dialog.id + 'Title');
        field.value = String(value);
        dialog.append(field);
      }else{
        const content = node('p','popup-message', String(text));
        content.id = dialog.id + 'Text';
        dialog.setAttribute('aria-describedby', content.id);
        dialog.append(content);
      }
      const close = button('btn primary', tr('app.dialogs.close','Закрыть'));
      const footer = node('menu','popup-actions');
      footer.append(close); dialog.append(footer);
      close.addEventListener('click', () => dialog.close());
      dialog.addEventListener('close', () => {
        if(field) field.value = '';
        retire(dialog);
        resolve();
      }, {once:true});
      dialog.showModal();
      (field || close).focus();
      field?.select();
    });
  }
  const controls = () => document.querySelectorAll('select:not([hidden]):not([multiple]):not([size]):not([data-keep-native])');
  function mount(select){
    if(models.has(select)) return;
    const trigger = button('popup-select-trigger');
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.setAttribute('aria-controls','popupChoice');
    if(select.id) {
      trigger.id = select.id + 'Popup';
      trigger.dataset.for = select.id;
    }
    const value = node('bdi','popup-select-value');
    const label = select.labels?.[0];
    // Implicit labels contain the select; refer to their caption, not all option values.
    const caption = label?.contains(select) ? label.querySelector('span') : label;
    let validationTimer;
    const sync = () => {
      value.textContent = select.selectedOptions[0]?.label || '—';
      trigger.disabled = select.disabled || select.closest('fieldset')?.disabled || !select.options.length;
      trigger.hidden = select.hidden || select.style.display === 'none';
      trigger.setAttribute('aria-label', [select.getAttribute('aria-label') || caption?.textContent.trim(), value.textContent].filter(Boolean).join(': '));
    };
    trigger.append(value);
    if(select.style.maxWidth) trigger.style.maxWidth = select.style.maxWidth;
    select.classList.add('popup-select-model');
    select.after(trigger);
    if(label?.contains(select)) label.after(select);
    models.set(select, {trigger,sync});
    trigger.addEventListener('click', () => openChoice(select, trigger, caption?.textContent.trim()));
    select.addEventListener('change', sync);
    select.form?.addEventListener('reset', () => queueMicrotask(sync));
    select.addEventListener('invalid', event => {
      event.preventDefault();
      trigger.setAttribute('aria-invalid','true');
      trigger.focus();
      notice(select.validationMessage,{error:true});
      clearTimeout(validationTimer);
      validationTimer = setTimeout(() => trigger.removeAttribute('aria-invalid'), 2800);
    });
    if(label){
      label.addEventListener('click', event => {
        if(event.target.closest('button, select, input, textarea, a')) return;
        event.preventDefault();
        trigger.focus();
        trigger.click();
      });
    }
    new MutationObserver(sync).observe(select, {attributes:true,subtree:true,childList:true,characterData:true});
    if(caption) new MutationObserver(sync).observe(caption, {childList:true,subtree:true,characterData:true});
    for(const el of [select.form, select.closest('dialog'), select.closest('fieldset')].filter(Boolean))
      new MutationObserver(sync).observe(el,{attributes:true,attributeFilter:['style','class','open','hidden','disabled']});
    sync();
  }
  function openChoice(select, trigger, caption){
    if(trigger.disabled || picker?.open) return;
    const dialog = makePanel('popupChoice', select.getAttribute('aria-label') || caption || tr('app.sidebar.boards','Выбор'));
    picker = dialog;
    const items = node('div','popup-choices');
    items.setAttribute('role','listbox');
    items.setAttribute('aria-labelledby','popupChoiceTitle');
    const options = [];
    function row(option, section){
      const item = button('popup-choice');
      const value = node('bdi','popup-choice-text', option.label);
      item.append(value);
      item.disabled = option.disabled || !!option.parentElement?.disabled;
      item.setAttribute('role','option');
      item.setAttribute('aria-selected',String(option.selected));
      item.tabIndex = -1;
      if(item.disabled) item.setAttribute('aria-disabled','true');
      else options.push(item);
      item.addEventListener('click', () => {
        if(select.isConnected && !select.disabled && !option.disabled && option.closest('select') === select && !option.parentElement?.disabled){
          const previous = select.selectedIndex;
          select.selectedIndex = option.index;
          if(previous !== select.selectedIndex){
            select.dispatchEvent(new Event('input',{bubbles:true}));
            select.dispatchEvent(new Event('change',{bubbles:true}));
          }
          models.get(select)?.sync();
        }
        dialog.close();
      });
      section.append(item);
    }
    let g = 0;
    for(const option of select.children){
      if(option.tagName === 'OPTION' && !option.hidden) row(option, items);
      else if(option.tagName === 'OPTGROUP' && !option.hidden){
        const groupOptions = [...option.children].filter(o => o.tagName === 'OPTION' && !o.hidden);
        if(!groupOptions.length) continue;
        const label = node('p','popup-option-label',option.label);
        label.id = 'popupGroup' + (++g);
        const group = node('div','popup-option-group');
        group.setAttribute('role','group');
        group.setAttribute('aria-labelledby',label.id);
        group.append(label);
        groupOptions.forEach(o => row(o,group));
        items.append(group);
      }
    }
    const footer = node('menu','popup-actions');
    const cancel = button('btn',tr('app.dialogs.cancel','Отмена'));
    cancel.addEventListener('click', () => dialog.close());
    footer.append(cancel);
    dialog.append(items,footer);
    let prefix = '', last = 0;
    const focus = option => {
      if(!option) { cancel.focus(); return; }
      options.forEach(el => { el.tabIndex = el === option ? 0 : -1; });
      option.focus();
    };
    items.addEventListener('keydown', event => {
      if(!options.length || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const current = options.indexOf(document.activeElement), lastIndex = options.length - 1;
      const index = event.key === 'ArrowDown' ? (current + 1) % options.length
        : event.key === 'ArrowUp' ? (current + lastIndex) % options.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? lastIndex : -1;
      if(index !== -1){ event.preventDefault(); focus(options[index]); return; }
      if(event.key.length !== 1 || event.key === ' ') return;
      const key = event.key.toLocaleLowerCase(), now = performance.now();
      prefix = now - last > 650 ? key : prefix + key;
      last = now;
      const ordered = options.slice(current + 1).concat(options.slice(0,current + 1));
      const matches = input => ordered.find(el => el.textContent.toLocaleLowerCase().startsWith(input));
      let result = matches(prefix);
      if(!result && prefix !== key){ prefix = key; result = matches(prefix); }
      if(result){ event.preventDefault(); focus(result); }
    });
    dialog.addEventListener('close', () => {
      picker = null;
      retire(dialog);
      if(trigger.isConnected) trigger.focus({preventScroll:true});
    },{once:true});
    const anchorRect = trigger.getBoundingClientRect();
    dialog.showModal();
    const box = {width:dialog.offsetWidth,height:dialog.offsetHeight}, margin = 12, gap = 5;
    const below = innerHeight - anchorRect.bottom - margin;
    const above = anchorRect.top - margin;
    // Keep short menus connected to their trigger. Long choices on a small
    // viewport remain centered so the list has room to scroll.
    if(Math.max(below,above) >= box.height + gap){
      const upward = below < box.height + gap;
      dialog.classList.add('popup-choice-anchored');
      dialog.classList.toggle('popup-choice-above',upward);
      dialog.style.left = Math.max(margin,Math.min(anchorRect.left,innerWidth - box.width - margin)) + 'px';
      dialog.style.top = (upward ? anchorRect.top - box.height - gap : anchorRect.bottom + gap) + 'px';
    }
    focus(options.find(el => el.getAttribute('aria-selected') === 'true') || options[0]);
  }
  function bind(){
    document.querySelectorAll('dialog').forEach(prepare);
    controls().forEach(mount);
    const sync = () => controls().forEach(el => models.get(el)?.sync());
    new MutationObserver(records => {
      for(const r of records){
        const panel = r.target;
        if(panel.tagName === 'DIALOG' && r.attributeName === 'open'){
          prepare(panel);
          const index = panels.indexOf(panel);
          if(index >= 0) panels.splice(index, 1);
          if(panel.open){
            panels.push(panel);
            locate(panel, anchor);
          }
          sync();
        }
      }
    }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
    new MutationObserver(sync).observe(document.documentElement,{attributes:true,attributeFilter:['lang','data-theme']});
    addEventListener('pageshow',sync);
  }
  document.addEventListener('pointerdown', event => {
    if(event.button === 0) anchor = {x:event.clientX, y:event.clientY};
  }, true);
  document.addEventListener('keydown', (event) => {
    if(!['Enter',' '].includes(event.key) || !(document.activeElement instanceof HTMLElement)) return;
    const target = document.activeElement.getBoundingClientRect();
    anchor = {x: target.left + target.width / 2, y: target.top + target.height / 2};
  }, true);
  let invalidBatch = false;
  document.addEventListener('invalid', event => {
    const field = event.target;
    if(!(field instanceof HTMLElement) || field.classList.contains('popup-select-model')) return;
    event.preventDefault();
    if(invalidBatch) return;
    invalidBatch = true;
    field.focus();
    if(field.validationMessage) notice(field.validationMessage,{error:true});
    // Browser validation can emit one invalid event per field synchronously.
    setTimeout(() => { invalidBatch = false; },0);
  },true);
  document.addEventListener('DOMContentLoaded', bind, {once:true});

  window.popupUI = {notice, mount, error: text => notice(text,{error:true}),
    message: (text, title) => singleMessage(text,title), copy: (title,value) => singleMessage('',title,value),
    focus: select => (models.get(select)?.trigger || select).focus(), sync: select => models.get(select)?.sync(),
    enter: (surface, x, y) => {
      locate(surface,{x,y});
      surface.classList.remove('popup-menu-enter');
      void surface.offsetWidth;
      surface.classList.add('popup-menu-enter');
    }};
})();
