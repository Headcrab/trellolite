// Actual browser navigation with isolated boards and authenticated user fixtures.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const baseURL = 'https://fixture.invalid';
const web = path.resolve(__dirname, '../web');

async function scenario(browser, width, lang) {
  const touch = width < 500;
  const page = await browser.newPage({baseURL,locale:lang,viewport:{width,height:720},isMobile:touch,hasTouch:touch,reducedMotion:'reduce'});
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
    await $('#userMenu summary').press('Enter');
    await $('#miSettings').press('Enter');
    await $('#settingsContent').waitFor();
  };
  const route=(p)=>new URL(page.url()).pathname===p;
  const boardParam=()=>new URL(page.url()).searchParams.get('board');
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
    await backFromInterface('82');
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    assert.deepEqual(await $('#lists').evaluate(el=>[el.scrollLeft,el.querySelector('.cards').scrollTop]),offsets);

    await menu();await $('#miProfile').press('Enter');await $('#profileForm').waitFor();assert.equal(boardParam(),'82');
    await $('#profileBack').press('Enter');await $('#settingsContent').waitFor();assert.equal(boardParam(),'82');
    await $('#miAgents').press('Enter');await $('#workspace').waitFor();assert.equal(boardParam(),'82');
    await $('header a[href="/web/settings.html?board=82"]').press('Enter');await $('#settingsContent').waitFor();
    await $('#settingsBackToBoards').press('Enter');await expectBoard(b.title);
    await menu();await $('#btnAdmin').press('Enter');await $('#adminUserName').waitFor();assert.equal(boardParam(),'82');
    await $('#tabGroups').press('Enter');await $('#adminUserName').press('Enter');await $('#profileForm').waitFor();
    assert.equal(await $('#profileBack').getAttribute('href'),'/web/admin.html?board=82#groups');
    await $('#profileBack').press('Enter');await $('#groupsTab.active').waitFor();
    await $('#btnBackToApp').press('Enter');await $('#settingsContent').waitFor();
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
    console.log('PASS settings navigation',width,lang,'selected/deep-linked board, profile/agents/admin/Interface, scroll, direct/stale/invalid URL');
  } finally {await page.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
 try {for(const [w,l] of [[1280,'en'],[390,'ru']])await scenario(browser,w,l);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
