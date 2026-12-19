// Task authorship is read-only. The server resolves both the actor and review
// target: never send a client-supplied reviewer/list/profile or rewrite assignee.
(() => {
  'use strict';
  let view = 0;
  const id = k => document.getElementById(k);
  const tr = (k, p) => t('cardReview.' + k, p);
  function open(cardID, refreshBoard) {
    const serial = ++view;
    const button=id('requestCardReview'), author=id('cardCreator'), status=id('reviewStatus');
    const path = '/api/cards/' + cardID + '/review';
    const current = () => serial === view && id('dlgCardView').open;
    const show = data => {
      author.textContent = data.creator_kind === 'agent' ? tr('agent',{name:data.creator}) : (data.creator || tr('unknown'));
      status.textContent = data.reviewer ? tr('pending',{name:data.reviewer})
        : (data.reason === 'review_column' || data.reason === 'review_no_recipient' ? tr(data.reason) : '');
      button.hidden = !data.can_request;
      button.disabled = false;
    };
    author.textContent = '…'; status.textContent = ''; button.hidden = true; button.disabled = true;
    const load = async () => {
      try { const data=await fetchJSON(path); if(current()) show(data); }
      catch {if(current()){author.textContent=tr('unavailable');button.hidden=true;}}
    };
    button.onclick = async () => {
      if(!current() || button.disabled) return;
      button.disabled = true;
      try {
        const data = await fetchJSON(path,{method:'POST',body:{}});
        if(current()) show(data);
        await refreshBoard();
      } catch {
        if(current()){await load(); if(current() && !status.textContent)status.textContent=tr('failed');}
      }
    };
    load();
  }
  window.cardReview = {open};
})();
