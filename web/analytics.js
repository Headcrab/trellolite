(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tr = (key, args) => t('report.' + key, args);
  const board = Number(new URLSearchParams(location.search).get('board'));
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayMS = 86400000;
  let data, key, editing, saving = false, pending;
  let done = 0;
  let lists, cards;
  try {
    const theme = localStorage.getItem('theme');
    if (['light','dark'].includes(theme)) document.documentElement.dataset.theme = theme;
  } catch {}

  function node(tag, value, cls) {
    const el = document.createElement(tag);
    if (value != null) el.textContent = value;
    if (cls) el.className = cls;
    return el;
  }

  // Calendar arithmetic uses UTC day indices; instants are displayed in the
  // browser's zone. Never subtract 24h from a local midnight across DST.
  const pad = n => String(n).padStart(2, '0');
  const dayIndex = iso => Date.parse(iso + 'T00:00:00Z') / dayMS;
  const dayISO = i => new Date(i * dayMS).toISOString().slice(0,10);
  function localTime(value) {
    if (!value) return '';
    const d = new Date(value);
    return [String(d.getFullYear()).padStart(4,'0'),pad(d.getMonth()+1),pad(d.getDate())].join('-')
      + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  const localDay = value => localTime(value).slice(0,10);
  const fmtDay = (iso, long = false) => new Date(iso + 'T00:00:00Z').toLocaleDateString(i18n.lang, {
    day:'numeric', month:'short', year:long ? 'numeric' : undefined, timeZone:'UTC'
  });
  const fmtTime = v => new Date(v).toLocaleString(i18n.lang, {dateStyle:'short',timeStyle:'short'});
  const count = n => n ?? '–';

  function preset(name) {
    const today = localDay(Date.now());
    if (name === 'week') return [dayISO(dayIndex(today) - 6), today];
    let month = Number(today.slice(5,7)) - 1;
    if (name === 'last') month--;
    if (name === 'quarter') month -= month % 3;
    const first = Date.UTC(Number(today.slice(0,4)), month, 1);
    const end = Date.UTC(Number(today.slice(0,4)), month + (name === 'quarter' ? 3 : 1), 0);
    return [dayISO(first / dayMS), dayISO(end / dayMS)];
  }
  function setDates(name) {
    [$('from').value, $('to').value] = preset(name);
    popupCalendar.sync('from');
    popupCalendar.sync('to');
  }
  function rangeSelection() {
    for (const b of document.querySelectorAll('[data-preset]')) {
      const [start,end] = preset(b.dataset.preset);
      b.setAttribute('aria-pressed', String(start === $('from').value && end === $('to').value));
    }
  }

  async function request(path, options = {}) {
    const res = await fetch(path, {credentials:'same-origin', mode:'same-origin',
      redirect:'error', cache:'no-store', ...options});
    if (res.status === 401) location.replace('/web/login.html');
    if (!res.ok) throw Object.assign(new Error('request failed'), {status:res.status});
    return res.json();
  }

  async function load() {
    pending?.abort();
    const from = $('from').value, to = $('to').value;
    const days = dayIndex(to) - dayIndex(from) + 1;
    if (!from || !to || !(days >= 1 && days <= 366)) {
      $('status').className = '';
      $('status').textContent = tr('rangeError');
      $('report').hidden = true;
      $('print').disabled = $('export').disabled = true;
      return;
    }
    const controller = pending = new AbortController();
    $('status').className = 'loading';
    $('status').textContent = t('settings.loading');
    $('report').hidden = true;
    $('print').disabled = $('export').disabled = true;
    try {
      const query = new URLSearchParams({from,to,tz:zone});
      if (done) query.set('done_list_id', done);
      const res = await request('/api/boards/' + board + '/analytics?' + query, {signal:controller.signal});
      if (controller.signal.aborted) return;
      data = res;
      done = data.done_list_ids[0] || 0;
      try { localStorage.setItem(key, String(done)); } catch {}
      lists = new Map(data.lists.map(l => [l.id,l.title]));
      cards = data.cards.map(c => {
        const isDone = c.list_id === done;
        const end = localDay(c.due_at);
        const late = done && !isDone && c.due_at && Date.parse(c.due_at) < Date.parse(data.now);
        return {...c, isDone, late, end, owner:c.assignee_agent_id ? 'agent:' + c.assignee_agent_id : String(c.assignee_id || 0),
          who:c.assignee_agent_id ? t('app.dialogs.card.agentName',{name:c.assignee || '#' + c.assignee_agent_id})
            : c.assignee || (c.assignee_id ? '#' + c.assignee_id : tr('unassigned'))};
      });
      $('status').textContent = '';
      $('report').hidden = false;
      render();
      $('print').disabled = $('export').disabled = false;
    } catch (err) {
      if (controller.signal.aborted) return;
      $('report').hidden = true;
      $('boardTitle').textContent = '';
      $('status').className = '';
      $('status').textContent = tr(err.status === 403 ? 'denied' : 'failed');
    }
  }

  function render() {
    rangeSelection();
    $('boardTitle').textContent = data.board.title;
    $('snapshot').textContent = tr('asOf',{time:fmtTime(data.now)}) + ' · ' + zone;
    $('periodHeading').textContent = tr('period') + ' · ' + fmtDay(data.from,true) + ' – ' + fmtDay(data.to,true);
    $('doneList').replaceChildren(new Option(tr('select'), '0'));
    for (const [id,title] of lists) $('doneList').add(new Option(title, String(id)));
    $('doneList').value = String(done);
    $('doneList').disabled = !lists.size;
    for (const id of ['created','completed','reopened','moves']) $(id).textContent = count(data.summary[id]);
    $('open').textContent = done ? cards.filter(c => !c.isDone).length : '–';
    const late = cards.filter(c => c.late).length;
    $('overdue').textContent = done ? late : '–';
    $('overdue').classList.toggle('zero', !late);
    $('unassigned').textContent = cards.filter(c => !c.assignee_id && !c.assignee_agent_id).length;
    const archiveCount = data.archived_count;
    $('archivedFigure').hidden = !Number.isInteger(archiveCount);
    $('archivedCount').textContent = archiveCount ?? '';
    const notes = [Number.isInteger(archiveCount) ? t('archive.reportScope') : tr('scope')];
    if (!done) notes.push(tr(lists.size ? 'choose' : 'noLists'));
    if (data.partial_history) notes.push(tr('partial',{time:fmtTime(data.history_since)}));
    $('coverage').textContent = notes.join(' ');
    const previous = $('owner').value;
    $('owner').replaceChildren(new Option(tr('owners'), ''));
    const groups = new Map();
    for (const c of cards) {
      if (!groups.has(c.owner)) groups.set(c.owner,{name:c.who,id:c.owner,total:0,open:0,late:0});
      const group = groups.get(c.owner);
      group.total++;
      if (!c.isDone) group.open++;
      if (c.late) group.late++;
    }
    for (const g of groups.values()) $('owner').add(new Option(g.name,g.id));
    if (groups.has(previous)) $('owner').value = previous;
    for (const o of $('condition').options) {
      o.disabled = !done && ['overdue','open','done'].includes(o.value);
      if (o.disabled && o.selected) $('condition').value = 'all';
    }
    drawPlan();
    drawLoad([...groups.values()]);
    drawFlow();
  }

  function drawLoad(groups) {
    const tbody = $('workload').tBodies[0];
    tbody.replaceChildren();
    const max = groups.reduce((n,g) => Math.max(n,g.total),1);
    for (const g of groups.sort((a,b) => b.late-a.late || b.open-a.open || b.total-a.total)) {
      const row = node('tr'), cell = node('td');
      const name = node('button',g.name);
      name.title = tr('showOwner',{name:g.name});
      name.onclick = () => {
        $('owner').value = g.id;
        $('condition').value = 'all';
        drawPlan();
        $('planTitle').scrollIntoView({block:'center'});
        $('owner').focus({preventScroll:true});
      };
      const meter = node('i',null,'meter');
      meter.style.width = (g.total / max * 100) + '%';
      cell.append(name,meter);
      row.append(cell,node('td',g.total),node('td',done ? g.open : '–'),
        node('td',done ? g.late : '–',g.late ? 'late-text' : ''));
      tbody.append(row);
    }
    if (!groups.length) {
      const cell = node('td',tr('noCards'),'empty');
      cell.colSpan = 4;
      tbody.insertRow().append(cell);
    }
  }

  function drawFlow() {
    const tbody = $('daily').tBodies[0];
    tbody.replaceChildren();
    const flow = $('flow');
    flow.replaceChildren();
    const max = data.daily.reduce((n,d) => Math.max(n,d.created,d.completed || 0),1);
    const today = localDay(data.now);
    for (const d of data.daily) {
      const row = tbody.insertRow();
      row.append(node('td',fmtDay(d.date,true)));
      const future = d.date > today;
      for (const key of ['created','completed','reopened','moves']) {
        row.append(node('td',future ? '–' : count(d[key])));
      }
      if (future) continue;
      const pair = node('div',null,'pair'), bars = node('div',null,'bars');
      for (const n of [d.created,d.completed]) {
        const bar = node('i');
        bar.style.height = n ? Math.max(1, 78 * n / max) + '%' : '0';
        if (n || n == null && done) bar.dataset.count = count(n);
        pair.append(bar);
      }
      bars.title = fmtDay(d.date,true) + ' · ' + tr('created') + ': ' + d.created + ' · ' + tr('completed') + ': ' + count(d.completed);
      bars.setAttribute('aria-label',bars.title);
      bars.setAttribute('role','img');
      bars.append(pair,node('span',fmtDay(d.date)));
      flow.append(bars);
    }
    flow.tabIndex = flow.scrollWidth > flow.clientWidth ? 0 : -1;
    if (!flow.childElementCount) flow.append(node('p',tr('future'),'note'));
  }

  function taskInfo(c) {
    const info = node('div',null,'task-info');
    const code = cardRefs.normalize(c.code);
    const link = node('a',code ? code + ' · ' + c.title : c.title,'task-link');
    link.title = link.textContent;
    link.href = code ? cardRefs.path(code) : '/?board=' + board + '&card=' + c.id;
    const meta = c.isDone && lists.get(c.list_id) === tr('done') ? c.who : [lists.get(c.list_id),c.who].join(' · ');
    const status = c.late ? tr('late') : c.isDone ? tr('done') : '';
    const sub = node('span',(status ? status + ' · ' : '') + meta,
      'task-meta' + (c.late ? ' late-text' : c.isDone ? ' done-text' : ''));
    sub.title = sub.textContent;
    info.append(link, sub);
    const times = [];
    if (c.start_date) times.push(fmtDay(c.start_date,true));
    if (c.due_at) times.push(fmtTime(c.due_at));
    if (times.length) {
      const line = node('span',times.join(' → '),'times');
      line.title = line.textContent;
      if (c.end && c.start_date > c.end) {
        line.textContent = tr('datesError');
        line.classList.add('late-text');
      }
      info.append(line);
    }
    const edit = node('button',null,'edit');
    edit.dataset.schedule = c.id;
    edit.title = tr('edit') + ': ' + c.title;
    edit.setAttribute('aria-label',edit.title);
    edit.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18M12 13v5M9.5 15.5h5"/></svg>';
    edit.onclick = () => editDates(c);
    return [info,edit];
  }

  function drawPlan() {
    const filter = $('condition').value, owner = $('owner').value;
    const extra = {undated:[],outside:[]}, rows = [];
    for (const c of cards) {
      if (owner && c.owner !== owner) continue;
      if (filter === 'overdue' && !c.late || filter === 'open' && c.isDone || filter === 'done' && !c.isDone) continue;
      if (!(c.start_date || c.end)) { extra.undated.push(c); continue; }
      if (filter === 'undated') continue;
      const first = c.start_date || c.end, last = c.end || c.start_date;
      if (first > last || last < data.from || first > data.to) extra.outside.push(c);
      else rows.push({c,first,last});
    }
    for (const [id,items] of Object.entries(extra)) {
      const group = $(id);
      group.hidden = !items.length;
      group.open = id === 'undated' && (filter === 'undated' || !rows.length) ||
        id === 'outside' && items.some(c => c.end && c.start_date > c.end);
      group.querySelector('summary').textContent = tr(id) + ' · ' + items.length;
      const target = group.querySelector('div');
      target.replaceChildren();
      for (const c of items) {
        const div = node('div',null,'extra');
        div.append(...taskInfo(c));
        target.append(div);
      }
    }
    const root = $('gantt');
    root.replaceChildren();
    if (!rows.length) {
      root.append(node('p',tr(!cards.length ? 'noCards' : extra.undated.length ? 'addDates' :
        extra.outside.length ? 'outsideHint' : 'noMatch'),'empty'));
      return;
    }
    rows.sort((a,b) => a.first.localeCompare(b.first) || a.last.localeCompare(b.last) || a.c.id-b.c.id);
    const start = dayIndex(data.from), days = data.daily.length;
    const percent = offset => (100 * offset / days) + '%';
    const grid = node('div',null,'grid');
    grid.style.setProperty('--min-track', (days <= 31 ? days * 29 : Math.max(420,days * 4)) + 'px');
    const guides = node('div',null,'guides'), ruler = node('div',null,'ruler'), axis = node('div',null,'axis');
    guides.setAttribute('aria-hidden','true');
    ruler.append(node('div',tr('tasks') + ' · ' + rows.length,'label'),axis);
    const today = localDay(data.now);
    const step = days <= 31 ? 1 : days <= 60 ? 7 : days <= 120 ? 14 : 28;
    for (let i = 0; i < days; i += step) {
      const iso = dayISO(start + i);
      const off = step === 1 && [0,6].includes(new Date((start+i)*dayMS).getUTCDay());
      const tick = node('span',step === 1 ? iso.slice(-2) : fmtDay(iso),
        'tick' + (off ? ' rest' : '') + (iso === today ? ' here' : ''));
      tick.title = fmtDay(iso,true);
      const line = node('i',null,off ? 'shade' : '');
      tick.style.left = line.style.left = percent(i);
      tick.style.width = line.style.width = percent(Math.min(days-i,step));
      guides.append(line);
      axis.append(tick);
    }
    if (today >= data.from && today <= data.to) {
      const marker = node('i',null,'today');
      marker.style.left = percent(dayIndex(today)-start+0.5);
      guides.append(marker);
    }
    grid.append(ruler,guides);
    for (const {c,first,last} of rows) {
      const row = node('div',null,'task-row');
      const label = node('div',null,'label');
      label.append(...taskInfo(c));
      const track = node('div',null,'track');
      const a = dayIndex(first)-start, b = dayIndex(last)-start;
      const kind = c.start_date && c.end ? 'bar' : c.end ? 'milestone' : 'start-only';
      const bar = node('i',null,kind + (c.late ? ' late' : c.isDone ? ' finished' : ''));
      bar.title = c.title + ' · ' + (c.start_date ? tr('start') + ': ' + fmtDay(c.start_date,true) + ' ' : '')
        + (c.due_at ? tr('due') + ': ' + fmtTime(c.due_at) : '');
      if (kind === 'bar') {
        bar.style.left = percent(Math.max(0,a));
        bar.style.width = percent(Math.min(days,b+1) - Math.max(0,a));
        if (a < 0) bar.classList.add('cut-left');
        if (b >= days) bar.classList.add('cut-right');
      } else {
        bar.style.left = 'clamp(9px, ' + percent(a+0.5) + ', calc(100% - 9px))';
      }
      track.append(bar);
      row.append(label,track);
      grid.append(row);
    }
    root.append(grid);
    const marker = guides.querySelector('.today');
    root.scrollLeft = marker ? marker.offsetLeft - (root.clientWidth - ruler.firstChild.offsetWidth)/2 : 0;
  }

  function editDates(card) {
    editing = card;
    $('taskName').textContent = card.title;
    $('startDate').value = card.start_date || '';
    $('dueLabel').textContent = tr('due') + ' · ' + zone;
    $('dueAt').value = localTime(card.due_at);
    popupCalendar.sync('startDate');
    popupCalendar.sync('dueAt');
    $('scheduleError').textContent = '';
    $('schedule').showModal();
  }

  $('scheduleForm').onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const start = $('startDate').value, due = $('dueAt').value;
    if (due && (start > due.slice(0,10) || localTime(due) !== due)) {
      $('scheduleError').textContent = tr('datesError');
      return;
    }
    saving = $('saveSchedule').disabled = $('cancelSchedule').disabled = true;
    try {
      // Preserve seconds and microseconds when only the planned start changed.
      const instant = !due ? '' : due === localTime(editing.due_at) ? editing.due_at : new Date(due).toISOString();
      await request('/api/cards/' + editing.id + '/schedule',{method:'PUT',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({board_id:board,start_date:start,due_at:instant,tz:zone})});
      $('schedule').close();
      await load();
    } catch (e) {
      $('scheduleError').textContent = tr(e.status === 409 ? 'changed' : 'saveError');
    } finally {
      saving = $('saveSchedule').disabled = $('cancelSchedule').disabled = false;
    }
  };
  $('schedule').oncancel = event => { if (saving) event.preventDefault(); };
  $('cancelSchedule').onclick = () => $('schedule').close();
  $('owner').onchange = $('condition').onchange = drawPlan;
  $('range').onsubmit = e => { e.preventDefault(); load(); };
  $('range').oninput = rangeSelection;
  for (const b of document.querySelectorAll('[data-preset]')) {
    b.onclick = () => { setDates(b.dataset.preset); load(); };
  }
  $('doneList').onchange = () => { done = Number($('doneList').value); load(); };
  // Quote every value and neutralize spreadsheet formulas from card/column names.
  function csvValue(value) {
    if (value == null) return '""';
    let text = String(value);
    if (typeof value === 'string' && /^(?:[\u0000-\u0020]*[=+\-@]|[\t\r\n])/u.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"','""') + '"';
  }
  $('export').onclick = () => {
    if (!data || $('export').disabled) return;
    const fields = ['created','completed','reopened','moves'];
    const rows = [
      [tr('date'), ...fields.map(key => tr(key)), t('archive.coverage'), t('archive.boardName'),
        tr('doneList'), t('archive.zone'), t('archive.reportStart'), t('archive.reportEnd'),
        t('archive.asOfCSV'), t('archive.archiveTotal')],
      ...data.daily.map(d => {
        const future = d.date > localDay(data.now);
        const recorded = d.moves != null;
        const partial = recorded && d.date === localDay(data.history_since) && data.partial_history;
        return [d.date, ...fields.map(k => future ? null : d[k]),
          t('archive.csvState.' + (future ? 'future' : !recorded ? 'noHistory' : partial ? 'partial' : 'recorded')),
          data.board.title, lists.get(done), data.tz || zone, data.from, data.to, data.now, data.archived_count];
      })
    ];
    const body = '\uFEFF' + rows.map(row => row.map(csvValue).join(',')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([body],{type:'text/csv;charset=utf-8'}));
    const link = node('a');
    link.href = url;
    link.download = 'analytics-board-' + board + '-' + data.from + '-' + data.to + '.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url),3000);
  };
  $('print').onclick = () => window.print();
  $('refresh').onclick = () => key ? load() : init();

  async function init() {
    if (!Number.isSafeInteger(board) || board <= 0) {
      $('status').textContent = tr('pickBoard');
      $('range').hidden = $('refresh').hidden = true;
      return;
    }
    $('back').href = '/?board=' + board;
    try {
      const {user} = await request('/api/auth/me');
      if (!user) { location.replace('/web/login.html'); return; }
      if (user.lang && user.lang !== i18n.lang) await i18n.setLang(user.lang);
      key = 'doneColumn:' + user.id + ':' + board;
      try { done = Number(localStorage.getItem(key)) || 0; } catch {}
      setDates('month');
      await load();
    } catch { $('status').textContent = tr('failed'); }
  }
  new Promise(resolve => i18n.onReady(resolve)).then(init);
})();
