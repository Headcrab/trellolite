// node scripts/card-menu.browser.cjs (requires Playwright and Chromium).
// Route every request to local static assets or in-memory responses, including share POSTs.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const baseURL = 'https://fixture.invalid';
const web = path.resolve(__dirname, '../web');
const configs = [
  [1260,820,'ru',false,false], [920,720,'en',true,false],
  [390,840,'ru',true,true], [320,568,'en',false,true]
];
async function run(browser, width, height, lang, glass, touch){
  const page = await browser.newPage({baseURL,viewport:{width,height},locale:lang,hasTouch:touch,isMobile:touch});
  page.setDefaultTimeout(4200);
  const errors=[], writes=[];
  page.on('pageerror', err=>errors.push(err.message));
  await page.addInitScript(on=>{
    localStorage.setItem('trellolite.material',on?'glass':'classic');
    localStorage.setItem('trellolite.card-grouping.v1:2','on');
    localStorage.setItem('theme',on?'dark':'light');
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async val=>{window.copied=val;}}});
  },glass);
  const board={id:1,title:'Web',created_by:2};
  const cards=[
    {id:7,list_id:3,code:'WEB-7',title:'Настроить оповещения',color:'#10b981',assignee_id:2,assignee:'Sam'},
    {id:8,list_id:3,code:'WEB-8',title:'Подзадача с очень длинным заголовком: '+ 'X'.repeat(90),parent_id:7},
    {id:9,list_id:3,code:'WEB-9',title:'Политика доступа',is_completed:true,completed_at:'2026-12-19T06:12:34Z',color:'#14b8a6'}
  ];
  const json={
    '/api/auth/me':{user:{id:2,lang}}, '/api/boards':[board], '/api/boards/1/members':[],
    '/api/boards/1/full':{board,lists:[{id:3,title:'В работе',color:'#3b82f6'},{id:4,title:'Готово'}],cards:{3:cards,4:[]}},
    '/api/boards/1/agents':[], '/api/cards/7/comments':[
      {id:21,card_id:7,body:'Other',author:'Peer',created_at:'2026-01-01T00:00:00Z'},
      {id:22,card_id:7,body:'**Draft**',author:'Bot',author_mode:'agent',created_at:'2026-01-01T00:00:00Z',can_edit:true}
    ],
    '/api/public/share/example':{card:cards[0],comments:[]}
  };
  await page.route('**/*',route=>{
    const req=route.request(), {origin,pathname:p}=new URL(req.url());
    if(origin!==baseURL) return route.abort();
    if(p==='/' || p==='/share/example' || p.startsWith('/web/')){
      return route.fulfill({path:path.join(web,p==='/'?'index.html':p==='/share/example'?'share.html':p.slice(5))});
    }
    if(req.method()==='GET'){
      if(p.endsWith('/events')) return route.fulfill({status:204});
      if(/^\/api\/cards\/[0-9]+\/attachments$/.test(p)) return route.fulfill({json:[]});
      if(/^\/api\/cards\/[0-9]+\/review$/.test(p)) return route.fulfill({json:{can_request:false}});
      if(p in json) return route.fulfill({json:json[p]});
    }
    if(req.method()==='PATCH' && p.startsWith('/api/cards/')){
      const patch=req.postDataJSON();
      writes.push([p,patch]);
      if(p==='/api/cards/7/comments/22'){
        return route.fulfill({json:{...patch,edited_at:'2026-01-02T00:00:00Z'}});
      }
      if(p==='/api/cards/9') return route.fulfill({status:403,json:{error:'denied'}});
      const item=cards.find(c=>p==='/api/cards/'+c.id);
      if(item) return route.fulfill({json:Object.assign(item,patch)});
    }
    if(req.method()==='POST' && p==='/api/cards/9/move'){
      const move=req.postDataJSON();
      writes.push([p,move]);
      const target=json['/api/boards/1/full'].cards;
      const moved=target[3].pop();
      moved.list_id=move.target_list_id;
      target[4].push(moved);
      return route.fulfill({status:204});
    }
    if(req.method()==='POST' && p==='/api/cards/7/share'){
      writes.push([p]); return route.fulfill({json:{token:'example'}});
    }
    errors.push(req.method()+' '+p); return route.abort();
  });
  const $=s=>page.locator(s);
  const activate=s=>touch?$(s).tap():$(s).click();
  const parent='.card[data-id="7"]', child='.card[data-id="8"]', dot=' > .card-dot', menu=' > .btn-card-menu';
  const item=key=>'.ctx-menu [role=menuitem]:text-is("'+key+'")';
  const share=item(lang==='ru'?'Поделиться':'Share'), color=item(lang==='ru'?'Цвет…':'Color…');
  const shot=async tag=>{if(process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/'+width+'-'+tag+'.png'});};
  const waitColor=async (sel,val)=>page.waitForFunction(([s,v])=>document.querySelector(s)?.style.getPropertyValue('--clr')===v,[sel,val]);
  try{
    await page.goto('/?board=1');
    await $(parent+' > .title').waitFor();
    await activate(parent+' .btn-collapse:visible');
    await $(child+' > .title').waitFor();
    await page.mouse.move(0,0);
    const completed=$('.card .task-meta time[datetime="2026-12-19T06:12:34Z"]');
    assert.equal(await completed.count(),1);
    assert.ok((await completed.textContent()).startsWith(lang==='ru'?'Выполнена: ':'Completed: '));
    assert.match(await completed.getAttribute('title'),/\d+:\d+/);
    await shot('cards');
    assert.equal(await $('.card .btn-share,.card .btn-color').count(),0);
    assert.equal(await $('.card > .card-dot + .title').count(),3);
    assert.equal(await $('.card > .btn-card-menu[aria-haspopup=menu]').count(),3);
    for(const card of [parent,child]){
      const d=await $(card+dot).boundingBox(), h=await $(card+' > .title').boundingBox();
      assert.ok(d.x+d.width<=h.x && d.y+d.height>h.y && h.y+h.height>d.y);
      assert.ok(await $(card).evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    const fill=sel=>$(sel+dot).evaluate(btn=>getComputedStyle(btn,'::before').backgroundColor);
    assert.equal(await fill(parent),'rgb(16, 185, 129)');
    assert.notEqual(await fill(child),await fill(parent));
    assert.notEqual(await fill(child),'rgb(59, 130, 246)');
    assert.equal(await $(parent+dot).getAttribute('aria-label'),lang==='ru'?'Цвет карточки':'Card color');
    await activate(parent+' > .card-code');
    assert.equal(await page.evaluate(()=>window.copied),'WEB-7');
    assert.equal(writes.length,0);
    await $(parent+dot).press('Enter');
    await $('#dlgColor[open]').waitFor();
    await page.keyboard.press('Escape');
    await $('#dlgColor[open]').waitFor({state:'hidden'});
    assert.equal(writes.length,0);
    if(!touch) await $(parent+dot).hover();
    else await activate(parent+dot);
    await $('.action-hint').waitFor();
    assert.match(await $('.action-hint').textContent(),/Двойно|Double-/);
    if(!touch) await activate(parent+dot);
    assert.equal(await $('dialog[open]').count(),0);
    if(touch) await activate(parent+dot); else await $(parent+dot).dblclick();
    await $('#dlgColor[open]').waitFor();
    assert.equal(await $('#colorCustom').inputValue(),'#10b981');
    assert.equal(await $('#dlgCardView').isVisible(),false);
    await activate('.swatch[data-color="#ef4444"]');
    await activate('#formColor [value=ok]');
    await waitColor(parent,'#ef4444');
    assert.equal(await fill(parent),'rgb(239, 68, 68)');
    assert.deepEqual(writes,[['/api/cards/7',{color:'#ef4444'}]]);
    await activate(child+menu);
    await $(color).waitFor();
    await $('.ctx-menu').evaluate(menu=>Promise.allSettled(menu.getAnimations({subtree:true}).map(a=>a.finished)));
    await shot('overflow');
    const box=await $('.ctx-menu').boundingBox();
    assert.ok(box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height+1);
    assert.equal(await $(child+menu).getAttribute('aria-expanded'),'true');
    await activate(color);
    await $('#colorCustom').fill('DDAA11');
    await activate('#formColor [value=ok]');
    await waitColor(child,'#DDAA11');
    assert.equal(writes.at(-1)[0],'/api/cards/8');
    assert.equal(await fill(parent),'rgb(239, 68, 68)');
    await $(child+dot).press('Enter');
    await activate('#formColor [value=clear]');
    await activate('#formColor [value=ok]');
    await waitColor(child,'');
    assert.deepEqual(writes.at(-1),['/api/cards/8',{color:''}]);
    await $(parent+menu).press('Enter');
    await $(share).waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await $(parent+menu).evaluate(el=>document.activeElement===el));
    await activate(parent+menu);
    await activate(share);
    await $('#dlgConfirm[open]').waitFor();
    assert.match(await $('#confirmMessage').textContent(),/Любой|Anyone/);
    await activate('#btnConfirmCancel');
    assert.equal(writes.length,3);
    await activate(parent+menu);
    await activate(share);
    await activate('#btnConfirmOk');
    await page.waitForFunction(()=>window.copied?.endsWith('/share/example'));
    assert.deepEqual(writes.slice(3),[['/api/cards/7/share']]);
    await $('.card[data-id="9"]'+dot).press('Space');
    await activate('.swatch[data-color="#ef4444"]');
    await activate('#formColor [value=ok]');
    await $('.popup-error[role=alert]').waitFor();
    assert.equal(await fill('.card[data-id="9"]'),'rgb(20, 184, 166)');
    await page.keyboard.press('Escape');
    await activate('.list[data-id="3"] .btn-list-menu');
    await $('.ctx-menu [role=menuitem]').first().waitFor();
    assert.equal(await $(share).count(),0);
    await page.keyboard.press('Escape');
    await $(parent+' > .title').click({button:'right'});
    await $(share).waitFor();
    await page.keyboard.press('Escape');
    await activate(parent+' > .title');
    assert.equal(await $('#dlgCardView').isVisible(),false);
    if(touch) await activate(parent+' > .title'); else await $(parent+' > .title').dblclick();
    await $('#dlgCardView[open]').waitFor();
    assert.equal(await $('#cvTitle').inputValue(),cards[0].title);
    const beforeEdit=writes.length;
    const edit='#cvComments .comment-edit', field=$('#cvComments textarea');
    await activate(edit);
    assert.equal(await field.inputValue(),'**Draft**');
    await field.fill('   ');
    assert.ok(await $('#cvComments [type=submit]').isDisabled());
    await field.press('Escape');
    assert.equal(await field.count(),0);
    assert.equal(writes.length,beforeEdit);
    await activate(edit);
    const body='**Updated**\n- <b>plain text</b>\n- [link](https://example.org)';
    await field.fill(body);
    await activate('#cvComments [type=submit]');
    await field.waitFor({state:'detached'});
    assert.deepEqual(writes.at(-1),['/api/cards/7/comments/22',{body}]);
    assert.equal(await $('#cvComments strong').textContent(),'Updated');
    assert.equal(await $('#cvComments .comment-body li').first().textContent(),'<b>plain text</b>');
    assert.equal(await $('#cvComments .comment-body b').count(),0);
    assert.equal(await $('#cvComments .comment-body a').getAttribute('href'),'https://example.org/');
    await activate(edit);
    assert.equal(await field.inputValue(),body);
    await activate('#cvComments form [type=button]');
    assert.match(await $('#cvComments .muted').last().textContent(),/Bot.*(изменено|edited)/);
    await page.keyboard.press('Escape');
    await $('#dlgCardView[open]').waitFor({state:'hidden'});
    const last='.card[data-id="9"]', next='.cards[data-list-id="4"]';
    if(!touch){
      await $(last+' > .title').dragTo($(next));
    }else{
      const grip=$(last+dot);
      await grip.scrollIntoViewIfNeeded();
      const box=await grip.boundingBox();
      const client=await page.context().newCDPSession(page);
      const contact=(type,x,y)=>client.send('Input.dispatchTouchEvent',
        {type,touchPoints:type==='touchEnd'?[]:[{x,y}]});
      await contact('touchStart',box.x+16,box.y+16);
      await contact('touchMove',width-6,240);
      await page.waitForFunction(()=>document.querySelector('.list[data-id="4"]').getBoundingClientRect().right<=innerWidth);
      const dest=await $(next).boundingBox();
      await contact('touchMove',dest.x+30,dest.y+10);
      await contact('touchEnd');
    }
    await $(next+' '+last+dot).waitFor();
    await page.waitForFunction(()=>!document.querySelector('.card-dragging'));
    assert.deepEqual(writes.at(-1),['/api/cards/9/move',{target_list_id:4,new_index:0}]);
    await page.goto('/share/example');
    await $('#view .card').waitFor();
    assert.equal(await $('#view .card button').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,lang,glass?'glass':'classic',touch?'touch':'mouse');
  }catch(e){console.error(width,errors);await shot('failure');throw e;}
  finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try{for(const config of configs) await run(browser,...config);}
  finally{await browser.close();}
})();
