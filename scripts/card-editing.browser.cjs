// Test card editing and the shared palette with real UI and isolated API fixtures.
const assert=require('node:assert/strict'), path=require('node:path');
const {chromium}=require('playwright');
const origin='https://fixture.invalid', web=path.resolve(__dirname,'../web');

async function scenario(browser,width,lang,glass){
  const touch=width<500, errors=[], writes=[];
  const page=await browser.newPage({baseURL:origin,viewport:{width,height:800},locale:lang,
    hasTouch:touch,isMobile:touch,reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s), hit=s=>touch?$(s).tap():$(s).click();
  const board={id:1,title:'Trello Fixture',created_by:2,color:'#14b8a6'};
  const list={id:3,title:'In progress',color:'#3b82f6'};
  const card={id:7,list_id:3,code:'QA-7',title:'Original name',description:'**Description remains unchanged**',description_is_md:true,color:'#10b981'};
  const targets={'/api/cards/7':card,'/api/lists/3':list,'/api/boards/1':board};
  const cardTitle='.card[data-id="7"] > .title', cardMenu='.card[data-id="7"] > .btn-card-menu';
  const dlg='#dlgCardView[open]', palette='#dlgColor[open]', apply='#formColor [value="ok"]';
  const cancel='#formColor [value="cancel"]', none='#formColor [value="clear"]';
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(value=>localStorage.setItem('trellolite.material',value?'glass':'classic'),glass);
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/'||p.startsWith('/web/'))return route.fulfill({path:path.join(web,p==='/'?'index.html':p.slice(5))});
    if(req.method()==='GET'){
      if(p.endsWith('/events'))return route.fulfill({status:204});
      if(p==='/api/auth/me')return route.fulfill({json:{user:{id:2,lang}}});
      if(p==='/api/boards')return route.fulfill({json:[board]});
      if(p==='/api/boards/1/full')return route.fulfill({json:{board,lists:[list],cards:{3:[card]}}});
      if(p.endsWith('/review'))return route.fulfill({json:{can_request:false}});
      return route.fulfill({json:[]});
    }
    if(req.method()==='PATCH'&&targets[p]){
      const data=req.postDataJSON();writes.push([p,data]);return route.fulfill({json:Object.assign(targets[p],data)});
    }
    errors.push(req.method()+' '+p);return route.abort();
  });
  const hidden=selector=>$(selector).waitFor({state:'hidden'});
  const double=async selector=>{
    if(!touch){await $(selector).dblclick();return;}
    await $(selector).tap();await $(selector).tap();
  };
  const menuItem=name=>page.getByRole('menuitem',{name,exact:true});
  const renameLabel=lang==='ru'?'Изменить заголовок':'Edit title';
  const colorLabel=lang==='ru'?'Цвет…':'Color…';
  const cancelLabel=lang==='ru'?'Отмена':'Cancel';
  const fits=async selector=>assert.ok(await $(selector).evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  const selection=async color=>{
    await hit('.swatch[data-color="'+color+'"]');
    assert.ok(await $(palette).isVisible(),'a swatch stages the color; only OK can close it');
    assert.equal(await $('.swatch[data-color="'+color+'"]').getAttribute('aria-pressed'),'true');
  };
  const colorMenu=async()=>{await $(cardMenu).press('Enter');await menuItem(colorLabel).press('Enter');await $(palette).waitFor();};
  const openNormal=async()=>{await $(cardTitle).press('Enter');await $(dlg).waitFor();assert.ok(await $('#cvTitle').isHidden());};
  const editorReady=async value=>{
    await $('#cvTitle').waitFor();assert.equal(await $('#cvTitle').inputValue(),value);
    assert.equal(await $('#btnEditCardTitle').getAttribute('aria-expanded'),'true');
    assert.ok(await $('#cvTitle').evaluate(e=>document.activeElement===e));
  };
  try{
    await page.goto('/?board=1');await $(cardTitle).waitFor();
    if(process.env.CHECK==='palette'){
      await colorMenu();assert.ok(await $(cancel).isVisible(),'palette needs explicit Cancel');
      await selection('#ef4444');return;
    }
    await $(cardMenu).press('Enter');
    await menuItem(renameLabel).press('Enter');await $(dlg).waitFor();await editorReady('Original name');
    await $('#cvTitle').fill('Discard me');await page.keyboard.press('Escape');await hidden(dlg);
    assert.equal(writes.length,0);
    await double(cardTitle);await $(dlg).waitFor();assert.ok(await $('#cvTitle').isHidden(),'board double-click still opens the card normally');
    await double('#dlgCardViewHeading');await editorReady('Original name');
    await $('#cvTitle').fill('Edited title');await $('#cvTitle').press('Enter');await hidden(dlg);
    await page.waitForFunction(s=>document.querySelector(s)?.textContent==='Edited title',cardTitle);
    assert.deepEqual(writes,[['/api/cards/7',{title:'Edited title'}]]);
    await openNormal();
    await $('#btnEditCardTitle').press('Enter');await editorReady('Edited title');
    await $('#btnCloseCardView').press('Enter');await hidden(dlg);
    assert.equal(writes.length,1);
    const openItem=menuItem(lang==='ru'?'Открыть карточку':'Open card');
    await $(cardMenu).press('Enter');await openItem.waitFor();
    // Closing a native dialog can leave a queued scroll from its
    // textarea or scrollport. The closed dialog cannot move the menu anchor.
    await $('#dlgCardView').dispatchEvent('scroll', {bubbles:false});
    assert.ok(await openItem.isVisible(),'a deferred scroll from the closed card dialog must not dismiss an open menu');

    // A real scroll from a visible column must still dismiss the menu.
    const cards = $('.cards[data-list-id="3"]');
    await cards.evaluate(el=>{
      const filler=document.createElement('div');
      filler.style.cssText='height:1500px;flex:none';
      el.append(filler);
      el.scrollTop=50;
    });
    await openItem.waitFor({state:'hidden'});
    assert.ok(await cards.evaluate(el=>el.scrollTop>0));
    await cards.evaluate(el=>el.lastElementChild.remove());
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    await $(cardMenu).press('Enter');await openItem.press('Enter');
    await $(dlg).waitFor();assert.ok(await $('#cvTitle').isHidden());
    await $('#btnCloseCardView').press('Enter');await hidden(dlg);
    assert.equal(writes.length,1);

    await colorMenu();
    const okText=await $(apply).innerText();assert.ok(okText==='OK'||okText==='ОК');
    assert.equal(await $(cancel).innerText(),cancelLabel);
    assert.equal(await $(none).innerText(),lang==='ru'?'Без цвета':'No color');
    await fits(palette);
    await selection('#ef4444');
    await $(cancel).press('Enter');await hidden(palette);
    assert.equal(writes.length,1);assert.equal(card.color,'#10b981');
    await colorMenu();
    await selection('#ef4444');
    await page.evaluate(()=>{
      document.querySelector('#colorCancel').click();
      document.querySelector('.card[data-id="7"] > .card-dot').click();
    });
    await $(palette).waitFor();
    assert.equal(await $('#colorCustom').inputValue(),'#10b981');
    await $('.swatch[data-color="#ef4444"]').press('Space');assert.ok(await $(palette).isVisible());
    const pending1=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/api/cards/7'));
    await $(apply).press('Enter');assert.ok((await pending1).ok());await hidden(palette);
    assert.deepEqual(writes.at(-1),['/api/cards/7',{color:'#ef4444'}]);
    await colorMenu();assert.equal(await $('#colorCustom').inputValue(),'#ef4444');
    await $(none).press('Enter');assert.ok(await $(palette).isVisible());assert.equal(await $('#colorCustom').inputValue(),'');
    await page.keyboard.press('Escape');await hidden(palette);
    assert.equal(writes.length,2);assert.equal(card.color,'#ef4444');

    const sid='#btnSidebarToggle', bd='#boards [data-id="1"] .ico';
    if(touch)await $(sid).press('Enter');
    await $(bd).press('Enter');await $(palette).waitFor();assert.equal(await $(cancel).innerText(),cancelLabel);
    await selection('#8b5cf6');await $(cancel).press('Enter');await hidden(palette);assert.equal(board.color,'#14b8a6');
    if(touch)await $(sid).press('Enter');
    await $('.list[data-id="3"] .list-dot').press('Enter');await $(palette).waitFor();
    await $('#colorCustom').fill('bad');
    await $(apply).press('Enter');assert.ok(await $(palette).isVisible());assert.equal(await $('#colorCustom').getAttribute('aria-invalid'),'true');
    await $(none).press('Enter');assert.equal(await $(none).getAttribute('aria-pressed'),'true');
    const pending2=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/api/lists/3'));
    await $(apply).press('Enter');assert.ok((await pending2).ok());await hidden(palette);
    assert.deepEqual(writes.at(-1),['/api/lists/3',{color:''}]);
    await $('.list[data-id="3"] .list-dot').press('Enter');await $(palette).waitFor();
    assert.equal(await $('#colorCustom').inputValue(),'');assert.equal(await $(none).getAttribute('aria-pressed'),'true');
    await $(cancel).press('Enter');await hidden(palette);
    await colorMenu();
    await $('#colorCustom').fill('1010f0');
    const pending3=page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url().endsWith('/api/cards/7'));
    await $('#colorCustom').press('Enter');assert.ok((await pending3).ok());await hidden(palette);
    assert.equal(card.color,'#1010f0');
    assert.deepEqual(errors,[]);
    console.log('PASS card editing',width,lang,glass?'glass':'classic','same rename editor, ordinary opening, staged palette, OK/Cancel/reset, validation, reopening');
  }finally{await page.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
 try{for(const cfg of [[1280,'en',false],[390,'ru',true],[320,'en',false]])await scenario(browser,...cfg);}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
