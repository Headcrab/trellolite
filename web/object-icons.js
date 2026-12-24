// Closed, monochrome vector library. No external assets or user-supplied SVG.
(()=>{
  'use strict';
  const paths={
    folder:'M3 7V5h7l2 2h9v13H3z',
    briefcase:'M3 7h18v13H3z M8 7V4h8v3 M3 12h18 M10 12v2h4v-2',
    check:'M5 12l4 4L19 6',
    clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
    flag:'M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0',
    bolt:'M13 2 4 14h7l-1 8 10-13h-7z',
    bug:'M8 8l-3-3m11 3 3-3M5 11H2m3 5-3 2m17-7h3m-3 5 3 2 M6 13a6 6 0 0 1 12 0v3a6 6 0 0 1-12 0z M9 7V6a3 3 0 0 1 6 0v1 M12 12v10',
    code:'M8 6 2 12l6 6m8-12 6 6-6 6 M14 3l-4 18',
    tool:'M14 6a5 5 0 0 0-7 6L2.5 17l4 4 5-5a5 5 0 0 0 6-7l-4 4-3-3z',
    chart:'M4 3v17h17 M8 16v-4m5 4V8m5 8V5',
    person:'M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
    group:'M9 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2 M17 4a3.5 3.5 0 0 1 0 7m1 3a5 5 0 0 1 4 5v2',
    star:'m12 2 3 6.5 7 1-5 5 1.4 7-6.4-3.5-6.4 3.5L7 14.5l-5-5 7-1z',
    book:'M3 4h7a3 3 0 0 1 2 2 3 3 0 0 1 2-2h7v16h-7a3 3 0 0 0-2 2 3 3 0 0 0-2-2H3z M12 6v16',
    calendar:'M4 5h16v16H4z M4 10h16 M8 3v4m8-4v4 M8 14h2m4 0h2m-8 3h2',
    clipboard:'M8 5H5v16h14V5h-3 M9 3h6v5H9z M8 12h8m-8 4h8',
    target:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z M12 12h.01',
    settings:'M10 3h4l.6 3 2 .9 2.7-1.6 2 3.5-2.4 2v2.4l2.4 2-2 3.5-2.7-1.6-2 .9-.6 3h-4l-.6-3-2-.9-2.7 1.6-2-3.5 2.4-2v-2.4l-2.4-2 2-3.5 2.7 1.6 2-.9z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    mail:'M3 5h18v14H3z M3 6l9 7 9-7',
    globe:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c-5 4-5 14 0 18m0-18c5 4 5 14 0 18',
    home:'M2 11 12 3l10 8 M5 9v12h5v-6h4v6h5V9',
    shield:'M12 3 4 6v7c0 4 5 7 8 9 3-2 8-5 8-9V6z M8 12l3 3 5-5',
    lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
    heart:'M12 21 4 13a5.5 5.5 0 0 1 8-7 5.5 5.5 0 0 1 8 7z',
    bookmark:'M6 3h12v18l-6-4-6 4z',
    search:'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M15 15l6 6',
    lightbulb:'M9 19h6m-5 3h4 M9 16c0-3-4-4-4-8a7 7 0 0 1 14 0c0 4-4 5-4 8z',
    rocket:'M11 14 9 12c2-6 6-9 12-9 0 6-3 10-9 12z M9 12H5l-3 5 7-1m3-1v4l5-3v-3 M8 18l-4 4m12-15h.01',
    tag:'M3 3h9l9 9-9 9-9-9z M8 8h.01',
    warning:'M12 3 2 20h20z M12 9v5m0 3h.01',
    question:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2m0 3h.01',
    info:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v6m0-10h.01'
  };
  const groups={work:['folder','briefcase','clipboard','calendar','book','tag','bookmark'],status:['check','clock','flag','target','star','warning','question','info','bolt','heart'],tech:['bug','code','tool','chart','settings','shield','lock','rocket','lightbulb'],people:['person','group','mail','globe','home','search']};
  const ns='http://www.w3.org/2000/svg', valid=c=>/^#[0-9a-f]{6}$/i.test(c||'');
  const tr=k=>t('objectIcons.'+k);
  const name=k=>tr('names.'+k);
  function glyph(icon,color,cls='object-glyph'){
    if(!Object.hasOwn(paths,icon))return null;
    const svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','2');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('class',cls);svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.dataset.icon=icon;
    if(valid(color))svg.style.color=color.toLowerCase();
    p.setAttribute('d',paths[icon]);svg.append(p);return svg;
  }
  function decorate(node,obj){
    if(!node)return;
    node.querySelector(':scope > .object-glyph')?.remove();
    const g=glyph(obj?.icon,obj?.icon_color);if(g)node.prepend(g);
  }
  function text(node,value,obj){node.textContent=value??'';decorate(node,obj)}
  let active=null;
  function choose(item){
    if(active)return Promise.resolve(undefined);
    let selected=Object.hasOwn(paths,item?.icon)?item.icon:'';
    let tint=valid(item?.icon_color)?item.icon_color.toLowerCase():'';
    const dialog=document.createElement('dialog');dialog.id='objectIconPicker';dialog.className='object-icon-picker';dialog.setAttribute('aria-labelledby','objectIconHeading');
    const wrap=document.createElement('div');wrap.className='icon-picker-body';
    const make=(tag,txt,cls)=>{const n=document.createElement(tag);if(txt!=null)n.textContent=txt;if(cls)n.className=cls;return n};
    const head=make('h2',tr('choose'));head.id='objectIconHeading';
    const search=make('input');search.type='search';search.id='objectIconSearch';search.placeholder=tr('search');search.setAttribute('aria-label',tr('search'));
    const categories=make('div',null,'icon-categories'),grid=make('div',null,'icon-grid');grid.id='objectIconGrid';
    const preview=make('div',null,'icon-preview');preview.id='objectIconPreview';
    const tintRow=make('div',null,'icon-tints'),colorInput=make('input');colorInput.type='color';colorInput.id='objectIconColor';colorInput.setAttribute('aria-label',tr('customTint'));
    const neutral=make('button',tr('neutral'),'btn');neutral.type='button';neutral.id='objectIconNeutral';
    const footer=make('div',null,'icon-footer');
    const cancel=make('button',tr('cancel'),'btn'),reset=make('button',tr('reset'),'btn'),save=make('button',tr('save'),'btn primary');cancel.type=reset.type=save.type='button';reset.id='objectIconReset';save.id='objectIconSave';
    let category='all';
    function paint(){
      preview.replaceChildren();const svg=glyph(selected,tint);if(svg)preview.append(svg);preview.append(make('span',selected?name(selected):tr('marker')));
      colorInput.value=tint||'#64748b';neutral.setAttribute('aria-pressed',String(!tint));
      for(const b of tintRow.querySelectorAll('[data-tint]'))b.setAttribute('aria-pressed',String(tint===b.dataset.tint));
      for(const b of grid.querySelectorAll('button')){b.setAttribute('aria-pressed',String(b.dataset.icon===selected));b.querySelector('svg').style.color=tint||''}
    }
    function draw(){
      const q=search.value.trim().toLocaleLowerCase();grid.replaceChildren();
      let keys=category==='all'?Object.keys(paths):groups[category];
      keys=keys.filter(k=>!q||(k+' '+name(k)).toLocaleLowerCase().includes(q));
      for(const k of keys){const b=make('button',null,'icon-option');b.type='button';b.dataset.icon=k;b.title=name(k);b.setAttribute('aria-label',name(k));b.append(glyph(k,tint),make('span',name(k)));b.onclick=()=>{selected=k;paint()};grid.append(b)}
      if(!keys.length)grid.append(make('p',tr('empty')));
      paint();
    }
    for(const k of ['all',...Object.keys(groups)]){const b=make('button',tr('groups.'+k),'btn');b.type='button';b.dataset.category=k;b.setAttribute('aria-pressed',String(k===category));b.onclick=()=>{category=k;for(const x of categories.children)x.setAttribute('aria-pressed',String(x===b));draw()};categories.append(b)}
    for(const c of ['#64748b','#dc2626','#ea580c','#ca8a04','#16a34a','#0d9488','#2563eb','#7c3aed','#db2777']){const b=make('button',null,'icon-swatch');b.type='button';b.dataset.tint=c;b.style.backgroundColor=c;b.setAttribute('aria-label',c);b.title=c;b.onclick=()=>{tint=c;paint()};tintRow.append(b)}
    colorInput.oninput=()=>{tint=colorInput.value;paint()}; neutral.onclick=()=>{tint='';paint()};
    tintRow.append(neutral,colorInput);
    grid.addEventListener('keydown',e=>{const delta={ArrowRight:1,ArrowLeft:-1,ArrowDown:Math.max(1,Math.round(grid.clientWidth/(grid.firstElementChild?.clientWidth||60))),ArrowUp:-Math.max(1,Math.round(grid.clientWidth/(grid.firstElementChild?.clientWidth||60))),Home:-999,End:999}[e.key];if(delta===undefined)return;const arr=[...grid.querySelectorAll('button')],i=arr.indexOf(document.activeElement);if(i<0)return;e.preventDefault();arr[Math.max(0,Math.min(arr.length-1,i+delta))]?.focus()});
    search.oninput=draw;
    footer.append(reset,cancel,save);wrap.append(head,search,categories,grid,preview,make('small',tr('tintHint')),tintRow,footer);dialog.append(wrap);document.body.append(dialog);draw();
    return new Promise(resolve=>{
      active=dialog;let value;
      cancel.onclick=()=>dialog.close();
      reset.onclick=()=>{value={icon:'',icon_color:''};dialog.close()};
      save.onclick=()=>{value={icon:selected,icon_color:tint};dialog.close()};
      dialog.addEventListener('close',()=>{active=null;dialog.remove();resolve(value)},{once:true});
      dialog.showModal();search.focus();
    });
  }
  window.objectIcons={glyph,decorate,text,choose,keys:Object.freeze(Object.keys(paths))};
})();
