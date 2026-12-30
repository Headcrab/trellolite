(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const tr=(k,args)=>t('journal.'+k,args);
  const board=Number(new URLSearchParams(location.search).get('board'));
  const max=500;
  const selected=new Map();
  let cards=[], lists=new Map(), visible=[], busy=false;
  try { const theme=localStorage.getItem('theme'); if(['light','dark'].includes(theme))document.documentElement.dataset.theme=theme; } catch {}
  function element(tag,text,cls){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e}
  function localDay(value){
    if(!value)return '';
    const d=new Date(value);if(!Number.isFinite(d.valueOf()))return '';
    const p=n=>String(n).padStart(2,'0');
    return [String(d.getFullYear()).padStart(4,'0'),p(d.getMonth()+1),p(d.getDate())].join('-');
  }
  async function request(path,options={}){
    const r=await fetch(path,{credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',...options});
    if(r.status===401)location.replace('/web/login.html');
    if(!r.ok) throw Error(String(r.status));
    return r;
  }
  function status(text,error=false){$('journalStatus').textContent=text;$('journalStatus').className=error?'journal-error':''}
  function addCard(c){
    if(selected.has(c.id))return;
    if(selected.size>=max){status(tr('limit'),true);return}
    // Dates of completion are not guessed from due/requested/created dates.
    const date=c.is_completed?localDay(c.completed_at):'';
    selected.set(c.id,{card_id:c.id,date,executor:c.assignee||'',applicant:'',equipment:'',description:[c.title,c.description].filter(Boolean).join('\n\n')});
  }
  function isVisible(c){
    const q=$('journalSearch').value.trim().toLocaleLowerCase(),column=$('journalColumn').value,filter=$('journalFilter').value;
    if(column&&c.columnKey!==column)return false;
    if(filter==='done'&&!c.is_completed||filter==='open'&&(c.is_completed||c.archived)||filter==='archived'&&!c.archived)return false;
    if(q&&!([c.code,c.title,c.description,c.assignee].filter(Boolean).join(' ').toLocaleLowerCase().includes(q)))return false;
    const from=$('journalFrom').value,to=$('journalTo').value,date=c.is_completed?localDay(c.completed_at):'';
    if((from||to)&&(!date||from&&date<from||to&&date>to))return false;
    return true;
  }
  function count(){
    $('journalCount').textContent=tr('count',{visible:visible.length,selected:selected.size});
    $('journalExport').disabled=busy||selected.size===0;
    $('journalSelect').disabled=!visible.length||selected.size>=max;
    $('journalClear').disabled=!selected.size;
  }
  function renderCards(){
    const root=$('journalCards');root.replaceChildren();
    visible=cards.filter(isVisible);
    if(!visible.length)root.append(element('p',tr('none'),'muted'));
    for(const c of visible){
      const l=element('label'),box=element('input');box.type='checkbox';box.dataset.cardId=String(c.id);box.checked=selected.has(c.id);
      const text=element('span',undefined,'journal-card-text');
      text.append(element('strong',[c.code,c.title].filter(Boolean).join(' · ')),element('small',[c.columnTitle,c.archived?t('archive.title'):null,c.is_completed?t('report.completed'):t('report.open'),c.is_completed?localDay(c.completed_at):null,c.assignee].filter(Boolean).join(' · ')));
      box.onchange=()=>{if(box.checked)addCard(c);else selected.delete(c.id);box.checked=selected.has(c.id);renderRows();count()};
      l.append(box,text);root.append(l);
    }
    count();
  }
  function renderRows(){
    const root=$('journalRows');root.replaceChildren();
    for(const [id,row] of selected){
      const c=cards.find(c=>c.id===id);
      const section=element('article',undefined,'journal-row');
      section.append(element('div',[c?.code,c?.title].filter(Boolean).join(' · '),'journal-row-heading'));
      for(const [key,type] of [['date','date'],['executor','text'],['applicant','text'],['equipment','text'],['description','textarea']]){
        const label=element('label');if(key==='description')label.className='journal-description';
        label.append(element('span',tr(key)));
        const input=element(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;
        if(type==='date'){input.min='1900-01-01';input.max='9999-12-31'}else input.maxLength=32767;
        input.value=row[key];input.setAttribute('aria-label',tr(key)+' '+(c?.code||''));
        input.oninput=()=>{row[key]=input.value};label.append(input);section.append(label);
      }
      root.append(section);
    }
    $('journalEmpty').hidden=selected.size>0;
  }
  async function load(){
    if(!Number.isSafeInteger(board)||board<=0){status(tr('badBoard'),true);return}
    $('journalBack').href='/?board='+board;
    try {
      const full=await (await request('/api/boards/'+board+'/full')).json();
      const archived=await (await request('/api/boards/'+board+'/archive')).json();
      $('journalBoard').textContent=full.board.title;
      lists=new Map((full.lists||[]).map(l=>[String(l.id),l.title]));
      cards=(full.lists||[]).flatMap(l=>(full.cards[l.id]||[]).map(c=>({...c,columnKey:String(l.id),columnTitle:l.title,archived:false})));
      const seen=new Set(cards.map(c=>c.id));
      for(const c of archived.cards||[]){if(!seen.has(c.id)){const columnKey=String(c.list_id||'archive');const columnTitle=c.list_title||t('archive.title');lists.set(columnKey,columnTitle);cards.push({...c,columnKey,columnTitle,archived:true});seen.add(c.id)}}
      const options=$('journalColumn');options.add(new Option(tr('allColumns'),''));
      for(const [id,title] of lists)options.add(new Option(title,id));
      $('journalWorkspace').hidden=false;status('');renderCards();renderRows();
    }catch{status(tr('loadError'),true)}
  }
  async function download(){
    if(!selected.size||busy)return;
    const rows=Array.from(selected.values(),row=>({...row}));
    for(const row of rows){if(!row.description.trim()||row.date&&!/^\d{4}-\d{2}-\d{2}$/.test(row.date)){status(tr('invalid'),true);return}}
    busy=true;count();status(tr('preparing'));
    try{
      const r=await request('/api/boards/'+board+'/work-journal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows})});
      const blob=await r.blob(); const url=URL.createObjectURL(blob);
      const link=element('a');link.href=url;link.download='Журнал работ.xlsx';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
      status(tr('downloaded',{count:rows.length}));
    }catch(e){status(tr(e.message==='409'?'changed':'exportError'),true)}
    finally{busy=false;count()}
  }
  for(const id of ['journalSearch','journalColumn','journalFilter','journalFrom','journalTo'])$(id).addEventListener(id==='journalSearch'?'input':'change',renderCards);
  $('journalSelect').onclick=()=>{for(const c of visible){if(selected.size>=max){status(tr('limit'),true);break}addCard(c)}renderCards();renderRows()};
  $('journalClear').onclick=()=>{selected.clear();renderCards();renderRows()};
  $('journalExport').onclick=download;
  i18n.onReady(load);
})();
