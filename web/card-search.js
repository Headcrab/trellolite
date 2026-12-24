// Active option stays in the input's focus chain. A generation counter is
// deliberate: abort alone cannot cancel a response already queued for delivery.
(() => {
  'use strict';
  const tr = (key, values) => t('app.search.' + key, values);
  let noticeTimer;
  function clearNotice(){
    clearTimeout(noticeTimer);
    const node = document.getElementById('cardRefError');
    node.hidden = true;
    node.textContent = '';
  }
  function notice(message){
    clearNotice();
    const node = document.getElementById('cardRefError');
    node.hidden = false;
    node.textContent = message;
    noticeTimer = setTimeout(clearNotice, 5000);
  }
  function bind(input, {filter, showBoards, focusBoard, closeBoards}){
    const list = document.getElementById('cardSuggestions');
    const status = document.getElementById('cardSearchStatus');
    let timer, emptyTimer, controller, generation = 0, options = [], active = -1, ready = false;
    function dismiss(){
      ++generation;
      clearTimeout(timer); clearTimeout(emptyTimer);
      controller?.abort();
      controller = null;
      active = -1;
      ready = false;
      options = [];
      list.replaceChildren();
      list.hidden = true;
      status.textContent = '';
      status.classList.remove('empty-preview');
      input.setAttribute('aria-expanded','false');
      input.removeAttribute('aria-activedescendant');
      list.removeAttribute('aria-busy');
    }
    function open(code){
      dismiss();
      location.assign(cardRefs.path(code));
    }
    function mark(index){
      if(!options.length) return;
      active = (index + options.length) % options.length;
      Array.from(list.children).forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
      input.setAttribute('aria-activedescendant',list.children[active].id);
      list.children[active].scrollIntoView({block:'nearest'});
    }
    async function query(submit = false){
      dismiss();
      const term = input.value.trim(), current = generation;
      if(!term) return;
      controller = new AbortController();
      list.setAttribute('aria-busy','true');
      try {
        const res = await fetch('/api/card-search?' + new URLSearchParams({q:term}),
          {signal:controller.signal, cache:'no-store', credentials:'same-origin'});
        if(!res.ok) throw new Error('search');
        const data = await res.json();
        if(current !== generation || input.value.trim() !== term) return;
        options = data.filter(x => cardRefs.normalize(x.code));
        ready = true;
        if(submit && (options.length || focusBoard())){
          if(options.length) open(options[0].code);
          return;
        }
        for(const [i,x] of options.entries()){
          const row = document.createElement('li');
          row.setAttribute('role','option');
          row.setAttribute('aria-selected','false');
          row.id = 'cardSuggestion-' + i;
          const name = document.createElement('strong'), hint = document.createElement('small');
          name.textContent = x.code + ' · ' + x.title;
          window.objectIcons?.decorate(name,x);
          hint.textContent = x.board + (x.archived ? ' · ' + tr('archive') : '');
          if(x.excerpt && ['description','comment'].includes(x.match)) hint.textContent += '\n' + tr(x.match) + ': ' + x.excerpt;
          row.append(name, hint);
          row.addEventListener('mousedown', e => e.preventDefault()); // retain input focus until click
          row.addEventListener('click', () => open(x.code));
          list.append(row);
        }
        list.hidden = !options.length;
        input.setAttribute('aria-expanded',String(!!options.length));
        status.textContent = options.length ? tr('count',{n:options.length}) : tr('none');
        if(!options.length && !submit){
          status.classList.add('empty-preview');
          emptyTimer = setTimeout(() => status.classList.remove('empty-preview'), 4000);
        }
        if(submit && !options.length) notice(tr('none'));
      } catch {
        if(current === generation) notice(tr('failed'));
      } finally {
        if(current === generation){ list.removeAttribute('aria-busy'); controller = null; }
      }
    }
    function schedule(){
      dismiss();
      if(input.value.trim()) timer = setTimeout(query,220);
    }
    input.addEventListener('click', () => { showBoards(); if(!ready && !controller) schedule(); });
    input.addEventListener('focus', () => { if(input.value.trim()) schedule(); });
    input.addEventListener('input', () => {
      clearNotice(); showBoards(); filter(input.value); schedule();
    });
    input.addEventListener('keydown', e => {
      if(e.isComposing) return;
      if(e.key === 'ArrowDown' || e.key === 'ArrowUp'){
        if(options.length){
          e.preventDefault();
          mark(active < 0 ? (e.key==='ArrowDown' ? 0 : options.length-1) : active + (e.key==='ArrowDown' ? 1 : -1));
        }
      } else if(e.key==='Escape'){
        e.preventDefault();
        clearNotice(); dismiss();
        if(input.value){ input.value=''; filter(''); }
        else closeBoards();
      }
    });
    input.form.addEventListener('submit', e => {
      e.preventDefault();
      const exact = cardRefs.normalize(input.value);
      if(active >= 0) open(options[active].code);
      else if(exact) open(exact); // includes archived cards via permanent links
      else if(ready && options.length) open(options[0].code);
      else if(!input.value.trim() || ready){
        if(!focusBoard() && input.value.trim()){ status.classList.remove('empty-preview'); notice(tr('none')); }
      } else query(true);
    });
    input.form.addEventListener('focusout', e => { if(!input.form.contains(e.relatedTarget)) dismiss(); });
    document.addEventListener('pointerdown', e => { if(!input.form.contains(e.target)) dismiss(); });
    window.addEventListener('pagehide', dismiss);
  }
  window.cardSearch = {bind, notice};
})();
