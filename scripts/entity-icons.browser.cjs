// TestEntityIcons provides a disposable local HTTP/PostgreSQL instance.
// Sessions are fixture-only and arrive over stdin, never printed.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
  let raw='';for await(const part of process.stdin)raw+=part;
  const f=JSON.parse(raw),base=new URL(f.url);
  assert.equal(base.hostname,'127.0.0.1');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN});
  const failures=[],outDir=process.env.TRELLOLITE_ICON_SCREENSHOTS;
  const green='rgb(22, 163, 74)',red='rgb(220, 38, 38)';
  const boardRow=`#boards [data-id="${f.board}"] .ico > .object-glyph`;
  const boardHeading='#boardTitle > .object-glyph';
  const listGlyph=`.list[data-id="${f.list}"] > header .list-dot > .object-glyph`;
  const cardGlyph=`.card[data-id="${f.card}"] > .card-dot > .object-glyph`;
  const dialogGlyph='#dlgCardViewHeading > .object-glyph';
  async function view(cookie,width,locale,board,colorScheme='light'){
    const ctx=await browser.newContext({baseURL:f.url,locale,colorScheme,viewport:{width,height:860},hasTouch:width<500});
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
    await ctx.addCookies([{name:f.cookie,value:cookie,url:f.url}]);
    const p=await ctx.newPage();p.on('pageerror',e=>failures.push(e.message));
    const counters={full:0};
    p.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/full'))counters.full++});
    await p.addInitScript(()=>{
      const Native=window.EventSource;
      window.boardEvents={created:0,opened:0,errors:0,received:0,lastURL:''};
      window.EventSource=class extends Native {
        constructor(url,...params){
          super(url,...params);
          if(/^\/api\/boards\/\d+\/events$/.test(url)){
            window.boardEvents.created++;window.boardEvents.lastURL=url;
            this.addEventListener('open',()=>window.boardEvents.opened++);
            this.addEventListener('error',()=>window.boardEvents.errors++);
            this.addEventListener('message',()=>window.boardEvents.received++);
          }
        }
      };
    });
    await p.goto('/?board='+board);
    await p.waitForFunction(id=>document.querySelector(`#boards [data-id="${id}"]`)?.classList.contains('active')&&document.querySelector('#boardTitle')?.title,board,{timeout:30000});
    await p.waitForFunction(()=>typeof catalogSSE!=='undefined'&&catalogSSE?.readyState===1,null,{timeout:20000});
    await p.waitForFunction(()=>window.boardEvents.opened>0);
    if(board===f.board) await p.locator(`.card[data-id="${f.card}"]`).waitFor({state:'attached'});
    return {ctx,p,counters};
  }
  async function glyph(p,selector,tint,shape='check'){
    await p.waitForFunction(({selector,tint,shape})=>{
      const node=document.querySelector(selector);
      return node?.dataset.icon===shape&&getComputedStyle(node).color===tint&&node.getAttribute('stroke')==='currentColor';
    },{selector,tint,shape},{timeout:15000});
  }
  async function chooser(p,opener,tint,shape='check',screenshot='',search=''){
    const isBoard=await opener.getAttribute('id')==='btnBoardIcon';
    const isCardDialog=await opener.getAttribute('id')==='btnEditCardIcon';
    await opener.click();
    await p.locator('#objectIconPicker').waitFor({state:'visible'});
    const heading=p.locator('#objectIconHeading');
    const actual=await heading.textContent();
    const lang=await p.locator('html').getAttribute('lang');
    const boardExpected=lang==='ru'?'Пиктограмма доски: Legacy board':'Board icon: Legacy board';
    const listExpected=lang==='ru'?'Пиктограмма столбца: Legacy board → Legacy list':'Column icon: Legacy board → Legacy list';
    const cardExpected=(lang==='ru'?'Пиктограмма карточки: ':'Card icon: ')+f.code+' · Legacy original';
    const correct=isBoard?boardExpected:isCardDialog?cardExpected:
      // Menus share a rendered menu container; assertions below explicitly
      // check the selected list/card path in the dedicated scenarios.
      [listExpected,cardExpected];
    assert.ok(Array.isArray(correct)?correct.includes(actual):correct===actual,'wrong icon target: '+actual);
    assert.equal(await heading.getAttribute('title'),actual);
    assert.equal(await p.locator('#objectIconPicker').getAttribute('aria-labelledby'),'objectIconHeading');
    if(search==='автовесовая'||search==='controller'){
      await p.locator('.icon-categories button[data-category="industry"]').click();
      assert.equal(await p.locator('#objectIconGrid button[data-icon]').count(),20);
      if(outDir){await fs.mkdir(outDir,{recursive:true});await p.screenshot({path:path.join(outDir,search==='controller'?'expanded-industry-mobile.png':'expanded-industry-desktop.png')});}
    }
    if(search)await p.locator('#objectIconSearch').fill(search);
    if(shape)await p.locator(`#objectIconGrid button[data-icon="${shape}"]`).click();
    if(tint)await p.locator(`.icon-swatch[data-tint="${tint}"]`).click();
    if(outDir&&screenshot){await fs.mkdir(outDir,{recursive:true});await p.screenshot({path:path.join(outDir,screenshot)});}
    await p.locator('#objectIconSave').click();
    await p.locator('#objectIconPicker').waitFor({state:'hidden'});
  }
  async function doubleTap(p,target){
    // Two locator.tap calls each repeat scroll/stability waits; on a loaded
    // runner, that artificially exceeds the app's 420ms human gesture window.
    await target.scrollIntoViewIfNeeded();
    const b=await target.boundingBox();assert.ok(b);
    const x=b.x+b.width/2,y=b.y+b.height/2;
    await p.touchscreen.tap(x,y);await p.touchscreen.tap(x,y);
  }
  async function menu(p,selector){
    await p.locator(selector).click();
    return p.locator('.ctx-menu').getByText('Icon…',{exact:true});
  }
  async function reset(p,opener){
    await opener.click();await p.locator('#objectIconPicker').waitFor();
    await p.locator('#objectIconReset').click();
    await p.locator('#objectIconPicker').waitFor({state:'hidden'});
  }
  async function noGlyph(p,selector){await p.locator(selector).waitFor({state:'detached',timeout:15000});}
  async function legacy(p,checkGlyph){
    const res=await p.request.get('/api/boards/'+f.board+'/full');assert.ok(res.ok());
    const data=await res.json(),c=data.cards[f.list].find(c=>c.id===f.card),l=data.lists.find(l=>l.id===f.list),extra=data.cards[f.list].find(c=>c.id===f.extra);
    assert.equal(data.board.color,'#112233');assert.equal(l.color,'#445566');assert.equal(c.color,'#778899');
    assert.equal(c.code,f.code);assert.equal(c.title,'Legacy original');assert.equal(c.description,'Keep this description');assert.ok(!extra.icon);
    for(const x of [data.board,l,c]){
      if(checkGlyph){assert.equal(x.icon,'check');assert.equal(x.icon_color,'#dc2626')}
      else {assert.ok(!x.icon);assert.ok(!x.icon_color)}
    }
  }
  try{
    const [desk,mobile,third,shared]=await Promise.all([
      view(f.owner,1280,'en',f.board),view(f.second,390,'ru',f.board,'dark'),
      view(f.owner,1280,'en',f.otherBoard),view(f.member,1280,'en',f.board)
    ]);
    const p=desk.p,m=mobile.p,other=third.p,guest=shared.p;
    const spec=await (await p.request.get('/web/openapi.json')).json();
    assert.deepEqual((await p.evaluate(()=>objectIcons.keys.slice().sort())),spec.components.schemas.WriteIcon.enum.filter(Boolean).sort());
    assert.equal(await guest.locator('#btnBoardIcon').isVisible(),false);
    assert.equal(spec.components.schemas.WriteIcon.enum.length,133);
    // New thematic shapes on the real board, column and card. Search both
    // languages regardless of UI locale; verify the independent tint and
    // propagation to other authenticated clients, including a different board.
    // Check the real entry points, including the board context and exact
    // original title rather than the unsaved card input.
    for(const [opener,expected] of [
      [()=>p.locator('#btnBoardIcon'), 'Board icon: Legacy board'],
      [()=>menu(p,`.list[data-id="${f.list}"] .btn-list-menu`), 'Column icon: Legacy board → Legacy list'],
      [()=>menu(p,`.card[data-id="${f.card}"] .btn-card-menu`), 'Card icon: '+f.code+' · Legacy original']
    ]){
      await (await opener()).click();
      await p.locator('#objectIconPicker[open]').waitFor();
      assert.equal(await p.locator('#objectIconHeading').textContent(),expected);
      await p.locator('.icon-footer button:not(#objectIconSave)').click();
      await p.locator('#objectIconPicker').waitFor({state:'detached'});
    }
    await p.locator(`#boards [data-id="${f.otherBoard}"] .t`).click({button:'right'});
    await p.locator('.ctx-menu').getByText('Icon…',{exact:true}).click();
    await p.locator('#objectIconPicker[open]').waitFor();
    assert.equal(await p.locator('#objectIconHeading').textContent(),'Board icon: Another board');
    assert.equal(await p.locator('#boardTitle').getAttribute('title'),'Legacy board');
    await p.locator('.icon-footer button:not(#objectIconSave)').click();
    await p.locator('#objectIconPicker').waitFor({state:'detached'});
    console.log('PASS exact board, list, card and unselected sidebar board icon headings');
    await chooser(p,p.locator('#btnBoardIcon'),'#16a34a','weighbridge','expanded-icon-search-desktop.png','автовесовая');
    for(const page of [p,m,guest])await glyph(page,boardHeading,green,'weighbridge');
    await glyph(other,boardRow,green,'weighbridge');
    await chooser(p,await menu(p,`.list[data-id="${f.list}"] .btn-list-menu`),'#dc2626','graduation-cap','','graduation');
    for(const page of [p,m,guest])await glyph(page,listGlyph,red,'graduation-cap');
    const newMobileTitle=m.locator(`.card[data-id="${f.card}"] .title`);
    await doubleTap(m,newMobileTitle);
    await m.locator('#dlgCardView').waitFor({state:'visible'});
    await chooser(m,m.locator('#btnEditCardIcon'),'#16a34a','plc','expanded-icon-search-mobile.png','controller');
    await glyph(m,dialogGlyph,green,'plc');await glyph(p,cardGlyph,green,'plc');
    await m.locator('#btnCloseCardView').click();
    const expandedPatch=await fetch(base.origin+'/api/v1/boards/'+f.board,{
      method:'PATCH',headers:{Authorization:'Bearer '+f.token,'Content-Type':'application/json','Idempotency-Key':'expanded-agent-shape'},body:JSON.stringify({icon:'music-band'})
    });assert.equal(expandedPatch.status,200);
    for(const page of [p,m,guest])await glyph(page,boardHeading,green,'music-band');
    await glyph(other,boardRow,green,'music-band');
    await Promise.all([p.reload(),m.reload()]);
    for(const page of [p,m]){
      await glyph(page,boardHeading,green,'music-band');await glyph(page,listGlyph,red,'graduation-cap');await glyph(page,cardGlyph,green,'plc');
    }
    await reset(p,p.locator('#btnBoardIcon'));await noGlyph(m,boardHeading);
    await reset(p,await menu(p,`.list[data-id="${f.list}"] .btn-list-menu`));await noGlyph(m,listGlyph);
    await reset(p,await menu(p,`.card[data-id="${f.card}"] .btn-card-menu`));await noGlyph(m,cardGlyph);
    await legacy(p,false);
    console.log('PASS expanded RU+EN search, board/list/card shapes, theme/tint, agent patch, cross-client reload and reset');
    const expandedInitialStream=await m.evaluate(()=>window.boardEvents.created);
    await chooser(p,p.locator('#btnBoardIcon'),'#16a34a','check','real-icon-picker-desktop.png');
    for(const page of [p,m,guest])await glyph(page,boardHeading,green);
    await glyph(other,boardRow,green);
    await chooser(p,p.locator('#btnBoardIcon'),'#dc2626',null);
    for(const page of [p,m,guest])await glyph(page,boardHeading,red);
    await glyph(other,boardRow,red);

    await chooser(p,await menu(p,`.list[data-id="${f.list}"] .btn-list-menu`),'#16a34a');
    await glyph(p,listGlyph,green);await glyph(m,listGlyph,green);await glyph(guest,listGlyph,green);
    const patch=await fetch(base.origin+'/api/v1/lists/'+f.list,{
      method:'PATCH',headers:{Authorization:'Bearer '+f.token,'Content-Type':'application/json','Idempotency-Key':'real-icon-agent-list'},body:JSON.stringify({icon_color:'#dc2626'})
    });assert.equal(patch.status,200);
    await glyph(p,listGlyph,red);await glyph(m,listGlyph,red);
    assert.equal(await m.evaluate(()=>window.boardEvents.created),expandedInitialStream,'redraw must not disconnect SSE');
    console.log('PASS board/list icons and rapid cross-client tint changes');

    const mobileTitle=m.locator(`.card[data-id="${f.card}"] .title`);await doubleTap(m,mobileTitle);
    await m.locator('#dlgCardView').waitFor({state:'visible'});
    await m.locator('#btnEditCardTitle').click();
    await m.locator('#cvTitle').fill('Unsaved local draft');
    await chooser(p,await menu(p,`.card[data-id="${f.card}"] .btn-card-menu`),'#16a34a');
    await glyph(p,cardGlyph,green);await glyph(m,dialogGlyph,green);
    assert.equal(await m.locator('#cvTitle').inputValue(),'Unsaved local draft');
    await chooser(m,m.locator('#btnEditCardIcon'),'#dc2626',null,'real-icon-picker-mobile.png');
    await glyph(m,dialogGlyph,red);await glyph(p,cardGlyph,red);
    assert.equal(await m.locator('#cvTitle').inputValue(),'Unsaved local draft');
    await m.locator('#btnCloseCardView').click();
    console.log('PASS card dialog and icon tint, unsaved text preserved');
    // Actual board switch replaces the subscription exactly once; updates
    // from the old board no longer replace the newly selected heading.
    const beforeSwitch=await other.evaluate(()=>window.boardEvents.created);
    await other.locator(`#boards [data-id="${f.board}"] .t`).click();
    await glyph(other,cardGlyph,red);
    await other.waitForFunction(n=>window.boardEvents.created===n+1,beforeSwitch);
    await other.locator(`#boards [data-id="${f.otherBoard}"] .t`).click();
    await other.waitForFunction(n=>window.boardEvents.created===n+2,beforeSwitch);
    assert.equal(await other.locator('#boardTitle').getAttribute('title'),'Another board');
    console.log('PASS board switch replaces selected subscription');

    // Disconnect one real SSE, change a tint during the gap, and let the
    // native browser reconnect. No replacement EventSource or F5 needed.
    const old=await m.evaluate(()=>({...window.boardEvents}));
    await mobile.ctx.setOffline(true);
    const drop=await fetch(base.origin+'/fixture/close-board-stream?board='+f.board,{method:'POST',headers:{Cookie:f.cookie+'='+f.second}});
    assert.equal(drop.status,204);
    await m.waitForFunction(n=>window.boardEvents.errors>n,old.errors,{timeout:12000});
    const tintWrite=async(value,key)=>{
      const response=await fetch(base.origin+'/api/v1/cards/'+f.card,{method:'PATCH',headers:{Authorization:'Bearer '+f.token,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({icon_color:value})});
      assert.equal(response.status,200);
    };
    await tintWrite('#16a34a','offline-glyph-green');
    await glyph(p,cardGlyph,green);
    await mobile.ctx.setOffline(false);
    await m.waitForFunction(n=>window.boardEvents.opened>n,old.opened,{timeout:20000});
    await glyph(m,cardGlyph,green);
    assert.equal(await m.evaluate(()=>window.boardEvents.created),old.created,'reconnect recreated EventSource');
    await tintWrite('#dc2626','online-glyph-red');
    await glyph(p,cardGlyph,red);await glyph(m,cardGlyph,red);
    // The persisted pageshow recovery also reads the current scope/board
    // without recreating a healthy EventSource.
    const resumeCount=mobile.counters.full;
    const resumeStream=await m.evaluate(()=>window.boardEvents.created);
    await m.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    for(let i=0;i<100&&mobile.counters.full===resumeCount;i++)await m.waitForTimeout(50);
    assert.ok(mobile.counters.full>resumeCount,'resume did not refresh data');
    assert.equal(await m.evaluate(()=>window.boardEvents.created),resumeStream);
    console.log('PASS native reconnect and pageshow resume');

    // Revocation closes the selected board stream before the next event;
    // the new catalog refresh removes the old list and any open dialog.
    await guest.locator(`.card[data-id="${f.card}"] .title`).dblclick();
    await guest.locator('#dlgCardView').waitFor();
    await glyph(guest,dialogGlyph,red);
    const revokedBefore=await guest.evaluate(()=>window.boardEvents.received);
    assert.equal((await desk.ctx.request.delete('/api/groups/'+f.group+'/users/'+f.memberID)).status(),200);
    await tintWrite('#16a34a','revocation-glyph-green');
    await glyph(p,cardGlyph,green);
    await guest.locator(`#boards [data-id="${f.board}"]`).waitFor({state:'detached',timeout:20000});
    await guest.locator('#dlgCardView').waitFor({state:'hidden'});
    assert.equal(await guest.locator(`.card[data-id="${f.card}"]`).count(),0);
    assert.equal(await guest.evaluate(()=>window.boardEvents.received),revokedBefore,'revoked connection received private event');
    console.log('PASS revoked member sees no private event and stale UI clears');
    await tintWrite('#dc2626','restore-glyph-red');
    await glyph(p,cardGlyph,red);await glyph(m,cardGlyph,red);
    await legacy(p,true);

    // Two fresh browser document loads preserve the chosen shape and tint.
    await Promise.all([p.reload(),m.reload()]);
    for(const page of [p,m]){
      await glyph(page,boardHeading,red);await glyph(page,listGlyph,red);await glyph(page,cardGlyph,red);
    }
    await p.locator('#q').fill(f.code);
    await glyph(p,'#cardSuggestions .object-glyph',red);
    await p.locator('#q').fill('');
    await p.goto('/web/smart-folders.html');
    await p.locator('#smartPresets button[data-folder="no_due"]').click();
    await glyph(p,`#smartCards a[data-code="${f.code}"] .object-glyph`,red);
    await p.goto('/?board='+f.board);
    await glyph(p,boardHeading,red);
    await reset(p,p.locator('#btnBoardIcon'));
    await noGlyph(m,boardHeading);await noGlyph(other,boardRow);
    await reset(p,await menu(p,`.list[data-id="${f.list}"] .btn-list-menu`));
    await noGlyph(m,listGlyph);
    await reset(p,await menu(p,`.card[data-id="${f.card}"] .btn-card-menu`));
    await noGlyph(m,cardGlyph);
    await legacy(p,false);
    assert.deepEqual(failures,[]);
    console.log('PASS real desktop/mobile: same check glyph green/red, independent legacy color, human and agent writes, four clients, persistent SSE, native reconnect and resume, board switch, revocation without disclosure, draft preserved, reload, search/SmartFolder shortcut, reset');
    await Promise.all([desk,mobile,third,shared].map(v=>v.ctx.close()));
    await require('./entity-icons-viewport.browser.cjs')(browser,f,outDir);
  }finally{await browser.close()}
})().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
