// Exercise the real local application, authenticated API and PostgreSQL.
// Use an isolated fixture on 127.0.0.1:18327 with verified accounts
// ru1280, en960, ru390 and en320 @example.invalid and TL_FIXTURE_PASSWORD.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const baseURL='http://127.0.0.1:18327';
const cases=[[1280,880,'ru',false,false],[960,820,'en',true,false],
             [390,844,'ru',true,true],[320,670,'en',false,true]];
async function test(browser,width,height,lang,glass,touch){
  const page=await browser.newPage({baseURL,viewport:{width,height},hasTouch:touch,isMobile:touch,locale:lang});
  page.setDefaultTimeout(4500);
  const $=s=>page.locator(s);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',e=>{ if(e.text().includes('TypeError:')) errors.push(e.text()); });
  page.on('request',r=>{if(['POST','PATCH'].includes(r.method())) writes.push(new URL(r.url()).pathname); });
  const shot=async tag=>{if(process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/workspace-'+width+'-'+tag+'.png'});};
  const click=s=>touch?$(s).tap():$(s).click();
  const twice=async s=>{if(touch){await click(s);await click(s);}else await $(s).dblclick();};
  const wait=async(s,text)=>page.waitForFunction(([s,text])=>document.querySelector(s)?.textContent===text,[s,text]);
  const settle=async()=>page.evaluate(()=>Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished)));
  const post=async(path,data)=>{
    const response=await page.request.post('/api/'+path,{data,maxRedirects:0});
    assert.ok(response.ok(),path+': '+response.status());
    return response.json();
  };
  const get=async path=>(await page.request.get('/api/'+path)).json();
  const close=async()=>{await page.keyboard.press('Escape');await $('dialog[open]').waitFor({state:'hidden'});};
  const sidebar=async open=>{ if(await $('#boardNav').isVisible()!==open) await click('#btnSidebarToggle'); };
  const gesture=async(s,x,y,cancel=false)=>{
    const b=await $(s).boundingBox();
    const X=b.x+b.width/2,Y=b.y+b.height/2;
    if(touch){
      const session=await page.context().newCDPSession(page);
      const send=(type,x,y)=>session.send('Input.dispatchTouchEvent',{type,
        touchPoints:type==='touchEnd'||type==='touchCancel'?[]:[{x,y}]});
      await send('touchStart',X,Y);
      if(s.includes('#boards')) await page.waitForTimeout(235);
      for(let i=1;i<=6;++i) await send('touchMove',X+(x-X)*i/6,Y+(y-Y)*i/6);
      if(!cancel && s.includes('.list[')){
        await page.waitForFunction(last=>{
          const parent=document.querySelector('#lists');
          return last ? parent.scrollLeft+parent.clientWidth>=parent.scrollWidth-2 : parent.scrollLeft<2;
        },x>width/2);
      }
      await send(cancel?'touchCancel':'touchEnd');
      await session.detach();
    }else{
      await page.mouse.move(X,Y);await page.mouse.down();
      await page.mouse.move(x,y,{steps:12});
      if(cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
    }
  };
  const change=async (s,name,method='double')=>{
    if(method==='double') await twice(s); else await $(s).press(method);
    await $('.title-editor').fill(name);
    await $('.title-editor').press('Enter');
    await wait(s,name);
  };
  try{
    await page.addInitScript(on=>{
      localStorage.setItem('trellolite.material',on?'glass':'classic');
      localStorage.setItem('theme',on?'dark':'light');
    },glass);
    await post('auth/login',{email:lang+width+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    const token='Kit '+Date.now().toString().slice(-6);
    const a=await post('boards',{title:token+' Studio'});
    const b=await post('boards',{title:token+' Music'});
    const q=await post('boards/'+a.id+'/lists',{title:'Queue'});
    const d=await post('boards/'+a.id+'/lists',{title:'Done'});
    const c=await post('lists/'+q.id+'/cards',{title:'Polish release'});
    const A='#boards [data-id="'+a.id+'"]', B='#boards [data-id="'+b.id+'"]';
    const Q='.list[data-id="'+q.id+'"]', D='.list[data-id="'+d.id+'"]';
    const C='.card[data-id="'+c.id+'"]';
    await page.goto('/?board='+a.id);
    await $(C).waitFor();
    assert.equal(await $('#btnRenameBoard,.drag-handle,.card-drag-grip,#btnTheme').count(),0);
    const appearance=s=>$(s).evaluate(b=>{
      const props=['backgroundColor','color','border','width','height','borderRadius','padding'];
      return [props.map(p=>getComputedStyle(b)[p]), b.querySelector('use').getAttribute('href'),
        ['width','height','fill','stroke'].map(p=>getComputedStyle(b.querySelector('svg'))[p])];
    });
    await settle();
    const plus=await appearance('#btnNewList');
    assert.deepEqual(await appearance(Q+' .add-action'),plus);
    assert.equal(await $('#btnAnalytics').getAttribute('href'),'/web/analytics.html?board='+a.id);
    await shot('board');
    await sidebar(true);
    await $('#q').fill(token);
    await page.waitForFunction(()=>document.querySelectorAll('#boards li').length===2);
    if(touch){
      await click('#mobileSidebarActions summary');
      assert.equal((await appearance('#btnNewBoard'))[1],plus[1]);
      assert.ok(await $('#mobileSidebarTools #btnGroupsPanel').isVisible());
    }else{
      await settle();
      assert.deepEqual(await appearance('#btnNewBoard'),plus);
      const groupBox=await $('#scopeGroups').boundingBox(), panel=await $('#btnGroupsPanel').boundingBox();
      assert.ok(groupBox.x+groupBox.width<=panel.x && Math.abs(panel.y-groupBox.y)<5 && panel.width===panel.height);
    }
    assert.equal(await $('#scopeGroups + #btnGroupsPanel').count(),1);
    assert.equal(await $('#btnAllAnalytics').getAttribute('href'),'/web/analytics.html?board=all');
    await shot('sidebar');
    await click('#btnGroupsPanel');
    await $('#dlgGroupsPanel[open]').waitFor();
    await close();
    assert.equal(await $('#scopeGroups').getAttribute('aria-pressed'),'true');
    await click('#btnNewBoard');
    await $('#dlgBoard[open]').waitFor();
    await close();
    if(touch) await click('#mobileSidebarActions summary');
    // Neither board menu offers a redundant rename action. The sidebar title
    // and the current board heading retain their own in-place entry points.
    const noRename = async selector => {
      await $(selector).click({button:'right'});
      await $('.ctx-menu [role=menu]').waitFor();
      assert.equal(await page.getByRole('menuitem',{name:/Rename|Переименовать/i}).count(),0);
      await page.keyboard.press('Escape');
    };
    await noRename(B+' .t');
    await change(B+' .t', token+' Design');
    assert.equal(await $('#boardTitle').textContent(),a.title);
    await $(B+' .t').press('F2');
    await $('.title-editor').fill('Cancel');
    await $('.title-editor').press('Escape');
    assert.equal(await $(B+' .t').textContent(),token+' Design');
    await twice(B+' .ico');
    await $('#dlgColor[open]').waitFor();
    await click('.swatch[data-color="#ef4444"]');
    await click('#formColor [value=ok]');
    await page.waitForFunction(s=>document.querySelector(s)?.style.getPropertyValue('--clr')==='#ef4444',B);
    assert.equal(await $('#boardTitle').textContent(),a.title);
    const boardOrder=async (from,to,part,down)=>{
      const target=await $(to).boundingBox();
      const path='/api/boards/'+(from===A?a.id:b.id)+'/move';
      const pending=page.waitForResponse(r=>r.url().endsWith(path));
      await gesture(from+' '+part,target.x+80,target.y+(down?target.height-3:3));
      assert.equal((await pending).status(),200);
      const order=async()=> (await get('boards?scope=all')).filter(x=>[a.id,b.id].includes(x.id)).map(x=>x.id);
      const expected=down?[b.id,a.id]:[a.id,b.id];
      assert.deepEqual(await order(),expected);
      await page.waitForFunction(([a,b])=>document.querySelector(a)?.nextElementSibling===document.querySelector(b),down?[B,A]:[A,B]);
      assert.equal(await $('dialog[open]').count(),0);
      assert.equal(await $('#boardTitle').textContent(),a.title);
    };
    await boardOrder(A,B,'.t',true);
    await boardOrder(A,B,'.ico',false);
    for(const [key,before,after] of [['Alt+ArrowDown',B,A],['Alt+ArrowUp',A,B]]){
      await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/api/boards/'+a.id+'/move')),
        $(A+' .t').press(key),
      ]);
      await page.waitForFunction(([first,last])=>document.querySelector(first)?.nextElementSibling===document.querySelector(last),[before,after]);
      await $(A+' .t:focus').waitFor();
    }
    await click(B+' .t');
    await wait('#boardTitle',token+' Design');
    await sidebar(true);
    await click(A+' .t');
    await $(C).waitFor();
    await noRename('#boardTitle');
    await change('#boardTitle',token+' Updated');
    await $('#boardTitle').press('Enter');
    const boardInput = $('#boardHeader .title-editor');
    assert.equal(await boardInput.inputValue(),token+' Updated');
    const beforeBoardCancel=writes.length;
    await boardInput.fill('Do not save the board');await boardInput.press('Escape');
    assert.equal(writes.length,beforeBoardCancel);
    await wait('#boardTitle',token+' Updated');
    await $(Q+' header h3').waitFor();
    await click('#btnNewList');
    await $('#dlgList[open]').waitFor();
    await close();
    await click(Q+' .btn-add-card');
    await $('#dlgCard[open]').waitFor();
    await close();
    await click(Q+' h3');
    await page.waitForTimeout(460);
    assert.equal(await $('.title-editor').count(),0);
    const inline = $(Q+' > header > input.title-editor');
    const descriptor = () => inline.evaluate(el=>[el.tagName,el.type,el.getAttribute('aria-label'),el.previousElementSibling.id]);
    await twice(Q+' h3');
    const titleEditor = await descriptor();
    assert.equal(await inline.inputValue(),'Queue');
    const beginMenuRename = async () => {
      await click(Q+' .btn-list-menu');
      await page.getByRole('menuitem',{name:titleEditor[2],exact:true}).click();
      assert.equal(await $('dialog[open]').count(),0,'Column menu must not open a separate rename dialog');
      assert.deepEqual(await descriptor(),titleEditor);
      assert.equal(await inline.evaluate(el=>el===document.activeElement),true);
    };
    const beforeColumnCancel=writes.length;
    await inline.press('Escape');
    await beginMenuRename();
    await inline.fill('Discard from the menu');await inline.press('Escape');
    assert.equal(writes.length,beforeColumnCancel);
    await wait(Q+' h3','Queue');
    await $(Q+' h3').press('Enter');
    assert.deepEqual(await descriptor(),titleEditor);
    await inline.fill('  ');await inline.press('Enter');
    assert.equal(writes.length,beforeColumnCancel);
    const fromTitle = await $(Q).elementHandle();
    await change(Q+' h3','Title route','F2');
    // Wait for the real server's SSE reconciliation before opening another editor.
    await fromTitle.waitForElementState('hidden');
    const initialColumn = await $(Q).elementHandle();
    await beginMenuRename();
    await inline.fill('Backlog');await inline.press('Enter');
    await wait(Q+' h3','Backlog');
    assert.deepEqual(writes.slice(beforeColumnCancel),Array(2).fill('/api/lists/'+q.id));
    await initialColumn.waitForElementState('hidden');
    const renamedColumn = await $(Q).elementHandle();
    await twice(Q+' .list-dot');
    await $('#dlgColor[open]').waitFor();
    await click('.swatch[data-color="#ef4444"]');
    await click('#formColor [value=ok]');
    await page.waitForFunction(s=>document.querySelector(s)?.style.getPropertyValue('--clr')==='#ef4444',Q);
    await renamedColumn.waitForElementState('hidden');
    await settle();
    const dragColumn=async (part,right,cancel=false)=>{
      const target=await $(D).boundingBox(), header=await $(Q+' header').boundingBox();
      const x=touch?(right?width-5:5):target.x+(right?target.width-14:14);
      const n=writes.length;
      const pending=cancel ? null : page.waitForResponse(r=>r.url().endsWith('/api/lists/'+q.id+'/move')).catch(()=>null);
      await gesture(Q+' '+part,x,header.y+22,cancel);
      if(cancel){ assert.equal(writes.length,n); return; }
      assert.equal((await pending)?.status(),200,'Column move should return 200');
      const full=await get('boards/'+a.id+'/full');
      assert.deepEqual(full.lists.map(x=>x.id),right?[d.id,q.id]:[q.id,d.id]);
      assert.equal(await $('dialog[open], .title-editor').count(),0);
    };
    await dragColumn('h3',true,true);
    await dragColumn('h3',true);
    await dragColumn('.list-dot',false);
    await $(Q+' h3').press('Alt+ArrowRight');
    await $(D+' + '+Q).waitFor({state:'attached'});
    await $(Q+' h3').press('Alt+ArrowLeft');
    await $(Q+' + '+D).waitFor({state:'attached'});
    await $(C+' > .title').scrollIntoViewIfNeeded();
    await click(C+' > .title');
    await page.waitForTimeout(500);
    assert.equal(await $('#dlgCardView').isVisible(),false);
    await twice(C+' > .title');
    await $('#dlgCardView[open]').waitFor();
    assert.equal(await $('#cvTitle').inputValue(),c.title);
    await close();
    await $(C+' > .title').press('Enter');
    await $('#dlgCardView[open]').waitFor();
    await close();
    await page.waitForURL('**/?board='+a.id);
    await page.reload();
    await wait(Q+' h3','Backlog');
    await wait('#boardTitle',token+' Updated');
    assert.equal(await $(Q+' + '+D).count(),1);
    await sidebar(true);
    if(touch) await click('#mobileSidebarActions summary');
    await Promise.all([page.waitForResponse(r=>r.url().includes('/api/boards?scope=mine')),click('#scopeGroups')]);
    const report=page.waitForResponse(r=>r.url().includes('/api/analytics?'));
    await click('#btnAllAnalytics');
    assert.equal((await report).status(),200);
    await $('#breakdown').waitFor();
    assert.ok((await $('#breakdown').innerText()).includes(token+' Updated'));
    assert.ok((await $('#breakdown').innerText()).includes(token+' Design'));
    assert.deepEqual(errors,[]);
    console.log('PASS shared column/menu title editor, board title entry points, gestures, persistence, all boards entry',width,lang,touch?'touch':'mouse');
  }catch(err){await shot('error');console.error(width,errors,writes);throw err;}
  finally{await page.close();}
}
(async()=>{
  assert.ok(process.env.TL_FIXTURE_PASSWORD,'Set a loopback fixture password.');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try {for(const c of cases) if(!process.env.WIDTH || c[0]===Number(process.env.WIDTH)) await test(browser,...c);}
  finally{await browser.close();}
})();
