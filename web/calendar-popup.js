/* One calendar for card instants, local analytics wall time and civil dates. */
(() => {
  'use strict';
  const ids = ['dlgDateTime','dtHour','dtMinute','dtMonth','dtPrev','dtNext','dtGrid','btnDtOk','btnDtCancel','btnDtClear'];
  const els = Object.fromEntries(ids.map(id => [id,document.getElementById(id)]));
function choose(initialISO, {kind = "instant", required = false} = {}){
  return new Promise((resolve) => {
    const dialog = els.dlgDateTime;
    if(dialog.open){ resolve(undefined); return; }
    const localValue = kind === 'local' || kind === 'date';
    // Civil date/time modes deliberately do calendar arithmetic in UTC. A
    // missing wall-clock date/time in the user's zone must not shift a range or
    // get normalized into a different appointment. Analytics validates the
    // wall time before writing its existing request.
    const part = (date, name) => date['get' + (localValue ? 'UTC' : '') + name]();
    const makeDay = (year, month, day) => {
      const date = new Date(0);
      if(localValue) date.setUTCFullYear(year, month, day);
      else { date.setHours(0,0,0,0); date.setFullYear(year, month, day); }
      return date;
    };
    const now = new Date();
    const civil = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}))?$/.exec(initialISO);
    const initial = localValue ? (civil ? makeDay(Number(civil[1]),Number(civil[2])-1,Number(civil[3])) : null)
      : initialISO && Number.isFinite(Date.parse(initialISO)) ? new Date(initialISO) : null;
    const today = makeDay(now.getFullYear(),now.getMonth(),now.getDate());
    const currentDay = initial || today;
    let view = makeDay(part(currentDay,'FullYear'), part(currentDay,'Month'), 1);
    let selected = initial ? makeDay(part(initial,'FullYear'),part(initial,'Month'),part(initial,'Date')) : null;
    const showTime = kind !== 'date';
    dialog.querySelector('.dt-time').hidden = !showTime;
    els.btnDtClear.hidden = required;
    // fill hours/minutes
    els.dtHour.innerHTML = ''; els.dtMinute.innerHTML='';
    for(let h=0; h<24; h++){ const o=document.createElement('option'); o.value=String(h); o.textContent=h.toString().padStart(2,'0'); els.dtHour.appendChild(o); }
    for(let m=0; m<60; m+=1){ const o=document.createElement('option'); o.value=String(m); o.textContent=m.toString().padStart(2,'0'); els.dtMinute.appendChild(o); }
    if(initial){
      els.dtHour.value=String(civil?.[4] ? Number(civil[4]) : initial.getHours());
      els.dtMinute.value=String(civil?.[5] ? Number(civil[5]) : initial.getMinutes());
    }
    else { els.dtHour.value=String(now.getHours()); els.dtMinute.value=String(Math.floor(now.getMinutes()/5)*5); }

    const dayLabel = new Intl.DateTimeFormat(document.documentElement.lang || 'ru', {dateStyle:'full', ...(localValue ? {timeZone:'UTC'} : {})});
    const renderMonth = () => {
      const monthNames = (typeof t==='function'? t('app.dialogs.datetime.month_names', null, true) : null) || ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
      els.dtMonth.textContent = `${monthNames[part(view,'Month')]} ${part(view,'FullYear')}`;
      const start = view;
      const end = makeDay(part(view,'FullYear'), part(view,'Month')+1, 0);
      els.dtPrev.disabled = part(view,'FullYear') <= 1 && part(view,'Month') === 0;
      els.dtNext.disabled = part(view,'FullYear') >= 9999 && part(view,'Month') === 11;
      const startDay = (part(start,'Day')+6)%7; // Mon=0
      els.dtGrid.innerHTML = '';
      const dows = (typeof t==='function'? t('app.dialogs.datetime.dow', null, true) : null) || ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
      for(const n of dows){ const s=document.createElement('div'); s.className='dow'; s.textContent=n; els.dtGrid.appendChild(s); }
      for(let i=0;i<startDay;i++){ const sp=document.createElement('div'); els.dtGrid.appendChild(sp); }
      for(let day=1; day<=part(end,'Date'); day++){
        const btn = document.createElement('button'); btn.type='button'; btn.textContent=String(day);
        const cur = makeDay(part(view,'FullYear'), part(view,'Month'), day);
        const active = selected?.getTime() === cur.getTime();
        btn.setAttribute('aria-label', dayLabel.format(cur));
        btn.setAttribute('aria-pressed', String(active));
        btn.classList.toggle('selected', active);
        if(cur.getTime()===today.getTime()){
          btn.classList.add('today');
          btn.setAttribute('aria-current','date');
        }
        btn.addEventListener('click', () => {
          selected = cur;
          const previous = els.dtGrid.querySelector('button.selected');
          if(previous){
            previous.classList.remove('selected');
            previous.setAttribute('aria-pressed','false');
          }
          btn.classList.add('selected');
          btn.setAttribute('aria-pressed','true');
        });
        els.dtGrid.appendChild(btn);
      }
    };
    renderMonth();
    els.dtPrev.onclick = () => { view = makeDay(part(view,'FullYear'), part(view,'Month')-1, 1); renderMonth(); };
    els.dtNext.onclick = () => { view = makeDay(part(view,'FullYear'), part(view,'Month')+1, 1); renderMonth(); };
    const finish = (result, returnValue) => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClose);
      if(dialog.open) dialog.close(returnValue);
      resolve(result);
    };
    const onCancel = event => { event.preventDefault(); finish(undefined, 'cancel'); };
    const onClose = () => { if(!dialog.open) finish(undefined, 'cancel'); };
    els.btnDtOk.onclick = () => {
      const date = new Date(selected || view);
      const hour = Number(els.dtHour.value), minute = Number(els.dtMinute.value);
      if(localValue){
        const pad = n => String(n).padStart(2,'0');
        const day = String(part(date,'FullYear')).padStart(4,'0') + '-' + pad(part(date,'Month') + 1) + '-' + pad(part(date,'Date'));
        finish(kind === 'date' ? day : day + 'T' + pad(hour) + ':' + pad(minute),'ok');
        return;
      }
      // Applying an unchanged date must preserve the exact instant, including
      // seconds and the offset of an ambiguous hour when DST ends.
      if(initial && date.getFullYear() === initial.getFullYear() &&
         date.getMonth() === initial.getMonth() && date.getDate() === initial.getDate() &&
         hour === initial.getHours() && minute === initial.getMinutes()){
        finish(initialISO, 'ok');
      } else {
        date.setHours(hour, minute, 0, 0);
        finish(date.toISOString(), 'ok');
      }
    };
    els.btnDtCancel.onclick = () => finish(undefined, 'cancel');
    els.btnDtClear.onclick = () => finish('', 'ok');
    // Settle explicit actions before another interaction can open the dialog.
    // The queued close event may belong to an earlier invocation.
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClose);
    [els.dtHour, els.dtMinute].forEach(popupUI.sync);
    dialog.returnValue=''; dialog.showModal();
    const focusDay = els.dtGrid.querySelector('button.selected') || els.dtGrid.querySelector('button.today');
    (focusDay || els.dtGrid.querySelector('button')).focus({preventScroll:true});
  });
}


  const analytics = new Map();
  function attach(model){
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'popup-select-trigger popup-date-trigger';
    trigger.id = model.id + 'Popup';
    trigger.dataset.for = model.id;
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.setAttribute('aria-controls','dlgDateTime');
    const label = model.labels?.[0], title = label?.querySelector('span');
    const kind = model.type === 'date' ? 'date' : 'local';
    function sync(){
      const value = model.value, [day,time] = value.split('T');
      const prompt = title?.textContent.trim() || model.getAttribute('aria-label') || 'Дата';
      trigger.textContent = value ? day.split('-').reverse().join('.') + (time ? '  ' + time : '') : '—';
      trigger.setAttribute('aria-label', prompt + ': ' + trigger.textContent);
      trigger.disabled = model.disabled;
    }
    trigger.addEventListener('click', async () => {
      const result = await choose(model.value,{kind,required:model.required});
      if(result !== undefined && model.value !== result){
        model.value = result;
        sync();
        model.dispatchEvent(new Event('input',{bubbles:true}));
        model.dispatchEvent(new Event('change',{bubbles:true}));
      }
      trigger.focus({preventScroll:true});
    });
    model.classList.add('popup-select-model');
    model.after(trigger);
    if(label){
      label.after(model);
      label.addEventListener('click', event => {
        if(event.target.closest('button')) return;
        event.preventDefault();
        trigger.click();
      });
    }
    model.addEventListener('invalid', event => {
      event.preventDefault();
      trigger.focus();
      popupUI.error(model.validationMessage);
    });
    analytics.set(model.id, sync);
    sync();
  }
  for(const model of document.querySelectorAll('input[data-calendar-field]')) attach(model);
  window.popupCalendar = {choose, sync: id => analytics.get(id)?.()};
})();
