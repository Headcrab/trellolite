// Actual browser navigation with isolated boards and authenticated user fixtures.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const baseURL = 'https://fixture.invalid';
const web = path.resolve(__dirname, '../web');

async function scenario(browser, width, lang) {
  const touch = width < 500, glass = width === 390 || width === 1024;
  const page = await browser.newPage({baseURL,locale:lang,viewport:{width,height:720},isMobile:touch,hasTouch:touch,reducedMotion:'reduce',colorScheme:'light'});
  await page.addInitScript(glass=>localStorage.setItem('trellolite.material',glass?'glass':'classic'),glass);
  page.setDefaultTimeout(6000);
  const $ = selector => page.locator(selector);
  const errors = [], boardLoads = [];
  const a={id:11,title:'First board',created_by:2}, b={id:82,title:'Chosen board',created_by:2};
  const cols=Array.from({length:8},(_,i)=>({id:i+20,title:'Column '+i}));
  const cards=Object.fromEntries(cols.map(l=>[l.id,Array.from({length:22},(_,j)=>({id:l.id*100+j,list_id:l.id,code:'QA-'+(l.id*100+j),title:'Card '+j}))]));
  const card=cards[20][0];
  let boards=[a,b];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
    const {origin,pathname:p}=new URL(r.request().url());
    if(origin!==baseURL)return r.abort();
    if(p==='/'||p.startsWith('/web/'))return r.fulfill({path:path.join(web,p==='/'?'index.html':p.slice(5))});
    if(p==='/api/auth/me')return r.fulfill({json:{user:{id:2,name:'Tester',email:'test@example.invalid',lang,is_admin:true}}});
    if(p==='/api/boards')return r.fulfill({json:boards});
    if(p==='/api/card-refs/'+card.code)return r.fulfill({json:{id:card.id,code:card.code,board_id:b.id}});
    if(p.endsWith('/full')){
      const id=Number(p.split('/')[3]), board=boards.find(x=>x.id===id);
      boardLoads.push(id);assert.ok(board,'board must be authorized by the current board list');
      return r.fulfill({json:board===a?{board,lists:[],cards:{}}:{board,lists:cols,cards}});
    }
    if(p.endsWith('/events'))return r.fulfill({status:204});
    if(p.endsWith('/review'))return r.fulfill({json:{can_request:false}});
    if(p==='/api/admin/system')return r.fulfill({json:{}});
    if(p.startsWith('/api/'))return r.fulfill({json:[]});
    errors.push(p);return r.abort();
  });
  const expectBoard=(name)=>page.waitForFunction(value=>document.getElementById('boardTitle').textContent===value,name);
  const menu=async()=>{
    if(touch){
      if(!await $('#boardNav').isVisible()) await $('#btnSidebarToggle').press('Enter');
      if(!await $('#mobileSidebarActions').evaluate(el=>el.open)) await $('#mobileSidebarActions summary').press('Enter');
    }else await $('#userMenu summary').press('Enter');
    await $('#miSettings').press('Enter');
    await $('#settingsContent').waitFor();
  };
  const route=(p)=>new URL(page.url()).pathname===p;
  const boardParam=()=>new URL(page.url()).searchParams.get('board');
  const measureReturn=async button=>{
    const look=()=>button.evaluate(el=>{
      const css=getComputedStyle(el), box=el.getBoundingClientRect();
      const bar=el.closest('header'), frame=bar.getBoundingClientRect();
      const round=num=>Math.round(num*10)/10;
      return {
        label:el.querySelector('[data-t]').textContent,
        arrow:el.querySelector('[aria-hidden="true"]').textContent,
        bar:[frame.top,frame.left,frame.width,frame.height].map(round),
        hit:[box.top,box.left,box.width,box.height].map(round),
        style:['borderTopWidth','borderRadius','paddingInlineStart','paddingBlockStart',
          'fontWeight','lineHeight','textDecorationLine','backgroundColor','backgroundImage','boxShadow'].map(key=>css[key])
      };
    });
    const settle=()=>button.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))));
    await page.mouse.move(0,0);
    await settle();
    const normal=await look();
    if(touch) return {normal};
    await button.hover();
    await settle();
    const hover=await look();
    await page.mouse.move(0,0);
    return {normal,hover};
  };
  const expectReturnLink=async button=>{
    assert.equal(await button.getAttribute('href'),'/web/settings.html?board=82');
    const name=lang==='ru'?'К настройкам':'Back to settings';
    assert.equal(await page.getByRole('link',{name,exact:true}).count(),1);
    return measureReturn(button);
  };
  const backFromInterface=async board=>{
    const actions=$('header a.btn');
    assert.equal(await actions.count(),1,'Interface must only offer Back to settings');
    assert.equal(await $('#settingsBackToBoards').count(),0);
    assert.equal(await actions.getAttribute('href'),'/web/settings.html'+(board?'?board='+board:''));
    assert.equal(await actions.textContent(),lang==='ru'?'← К настройкам':'← Back to settings');
    await actions.press('Enter');
    await $('#settingsContent').waitFor();
    assert.ok(route('/web/settings.html'));
    assert.equal(boardParam(),board);
  };
  try{
    await page.goto('/');
    await expectBoard(a.title);
    if(touch)await $('#btnSidebarToggle').press('Enter');
    await $('#boards [data-id="82"] .t').press('Enter');
    await expectBoard(b.title);
    const offsets=await $('#lists').evaluate(el=>{
      el.scrollLeft=550;el.querySelector('.cards').scrollTop=216;
      return [el.scrollLeft,el.querySelector('.cards').scrollTop];
    });
    assert.ok(offsets.every(x=>x>0));
    await menu();assert.ok(route('/web/settings.html'));
    assert.equal(boardParam(),'82','navigation must carry the actual selected board');
    assert.equal(await $('#settingsForm').count(),0,'Interface is not embedded in Settings');
    await $('#miInterface').press('Enter'); await $('#settingsForm').waitFor();assert.ok(route('/web/interface.html'));assert.equal(boardParam(),'82');
    const standardReturn = await expectReturnLink($('header a.btn'));
    if(touch) assert.equal(standardReturn.normal.hit[1],14,'Interface link uses the left gutter on phones');
    await backFromInterface('82');
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    assert.deepEqual(await $('#lists').evaluate(el=>[el.scrollLeft,el.querySelector('.cards').scrollTop]),offsets);

    await menu();await $('#miProfile').press('Enter');await $('#profileForm').waitFor();assert.equal(boardParam(),'82');
    await $('#profileBack').press('Enter');await $('#settingsContent').waitFor();assert.equal(boardParam(),'82');
    await $('#miAgents').press('Enter');await $('#workspace').waitFor();assert.equal(boardParam(),'82');
    await $('header a[href="/web/settings.html?board=82"]').press('Enter');await $('#settingsContent').waitFor();
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    await menu();await $('#btnAdmin').press('Enter');await $('#adminUserName').waitFor();assert.equal(boardParam(),'82');
    const adminBack=$('#btnBackToApp');
    const adminReturn=await expectReturnLink(adminBack);
    if(process.env.BASELINE){
      assert.notDeepEqual(adminReturn,standardReturn);
      assert.equal(await $('.admin-user-info #btnBackToApp').count(),1);
      console.log('BASELINE admin return placement',width,lang,JSON.stringify({interface:standardReturn.normal,admin:adminReturn.normal}));
      return;
    }
    assert.deepEqual(adminReturn,standardReturn,'Admin return link should use the Interface header geometry and appearance');
    assert.equal(await $('.admin-user-info #btnBackToApp').count(),0,'settings return link must not be an account action');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Admin layout fits the viewport');
    await $('#tabGroups').press('Enter');await $('#adminUserName').press('Enter');await $('#profileForm').waitFor();
    assert.equal(await $('#profileBack').getAttribute('href'),'/web/admin.html?board=82#groups');
    await $('#profileBack').press('Enter');await $('#groupsTab.active').waitFor();
    if(touch) await adminBack.tap();
    else await adminBack.press('Enter');
    await $('#settingsContent').waitFor();
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);

    await page.goto('/?card='+card.code);await $('#dlgCardView[open]').waitFor();
    await $('#btnCloseCardView').press('Enter');
    await menu();assert.equal(boardParam(),'82');
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    assert.ok(await $('#dlgCardView').isHidden(),'back to boards does not reopen a card');
    await page.goto('/web/interface.html?board=82');await $('#settingsForm').waitFor();
    await backFromInterface('82');
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    // The existing direct Settings entry still returns to the same selected board.
    await page.goto('/web/settings.html?board=82');await $('#settingsContent').waitFor();
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    boards=[a];
    await page.goto('/web/interface.html?board=82');await $('#settingsForm').waitFor();
    const before=boardLoads.length;
    await backFromInterface('82');
    await $('#settingsBackToBoards').press('Enter');await expectBoard(a.title);
    assert.deepEqual(boardLoads.slice(before),[11]);
    for(const query of ['', '?board=javascript%3Aalert%281%29&return=https%3A%2F%2Finvalid.test','?board=9007199254740992']){
      await page.goto('/web/settings.html'+query);await $('#settingsContent').waitFor();
      assert.equal(await $('#settingsBackToBoards').getAttribute('href'),'/');
      await $('#settingsBackToBoards').press('Enter');await expectBoard(a.title);
    }
    await page.goto('/web/interface.html');await $('#settingsForm').waitFor();
    await backFromInterface(null);
    assert.equal(await $('#settingsBackToBoards').getAttribute('href'),'/');
    await $('#settingsBackToBoards').press('Enter');await expectBoard(a.title);
    // Missing board permissions still have a safe landing when no board is visible.
    boards=[];
    await page.goto('/web/settings.html?board=82');await $('#settingsContent').waitFor();
    const previousCount=boardLoads.length;
    await $('#settingsBackToBoards').press('Enter');await $('#emptyBoard').waitFor();
    assert.equal(boardLoads.length,previousCount);
    assert.deepEqual(errors,[]);
    console.log('PASS settings navigation',width,lang,'standard Admin/Interface return header, selected/deep-linked board, profile/agents, original tab, scroll, direct/stale/invalid URL');
  } finally {await page.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
 try {for(const [w,l] of [[1280,'en'],[1024,'ru'],[390,'ru'],[320,'en']])await scenario(browser,w,l);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
