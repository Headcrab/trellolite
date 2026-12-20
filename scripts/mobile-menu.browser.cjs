// Real Go app + disposable PostgreSQL. No remote hosts or fixture credentials.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const baseURL = process.env.TL_FOLDER_FIXTURE || 'http://127.0.0.1:18327';
assert.equal(new URL(baseURL).hostname, '127.0.0.1');
const password = process.env.TL_FIXTURE_PASSWORD;
assert.ok(password, 'Set a local fixture password.');

async function scenario(browser, width, lang, glass) {
  const touch = width <= 760;
  const ctx = await browser.newContext({
    baseURL, viewport:{width,height:720}, locale:lang, hasTouch:touch, isMobile:touch,
  });
  const peer = await browser.newContext({baseURL});
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const $ = s => page.locator(s);
  const hit = s => touch ? $(s).tap() : $(s).click();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const post = async (context, path, data) => {
    const r = await context.request.post('/api/'+path, {data,maxRedirects:0});
    assert.ok(r.ok(), path+': '+r.status());
    return r.status() === 204 ? null : r.json();
  };
  const expanded = async () => {
    await $('#mobileSidebarActions').waitFor({state:'visible'});
    assert.equal(await $('#mobileSidebarActions').evaluate(el=>el.open),false);
    await hit('#mobileSidebarActions summary');
    assert.equal(await $('#mobileSidebarActions').evaluate(el=>el.open),true);
  };
  const title = async name => page.waitForFunction(name=>document.querySelector('#boardTitle').textContent===name,name);
  const actionIds = ['scopeMine','scopeGroups','btnGroupsPanel','btnBoardFolders','btnAllAnalytics','btnNewBoard','miSettings','btnLogout'];
  const hidden = async () => {
    for(const id of actionIds) {
      assert.equal(await $('#'+id).count(),1,id+' must not be duplicated');
      assert.equal(await $('#'+id).isVisible(),false,id+' belongs in the collapsed section');
    }
  };
  try {
    const user=lang+width;
    const email=user+'@example.invalid', otherEmail=(width===1280?'en960':'ru1280')+'@example.invalid';
    await post(ctx,'auth/login',{email,password});
    await post(peer,'auth/login',{email:otherEmail,password});
    const me=(await (await ctx.request.get('/api/auth/me')).json()).user;
    const a=await post(ctx,'boards',{title:'Open '+user});
    const b=await post(ctx,'boards',{title:'Secondary '+user});
    const shared=await post(peer,'boards',{title:'Shared for '+user});
    const inaccessible=await post(peer,'boards',{title:'Other account only '+user});
    const group=await post(peer,'groups',{name:'Shared group '+user});
    await post(peer,'groups/'+group.id+'/users',{user_id:me.id});
    await post(peer,'boards/'+shared.id+'/groups',{group_id:group.id});
    for(let i=1;i<=5;i++)await post(ctx,'boards/'+a.id+'/lists',{title:'List '+i});
    await page.addInitScript(glass=>localStorage.setItem('trellolite.material',glass?'glass':'classic'),glass);
    await page.goto('/?board='+a.id);
    await title(a.title);
    const row = id => '#boards .board-item[data-id="'+id+'"]';
    assert.equal(await $(row(inaccessible.id)).count(),0);
    const noOverflow = async () => assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await noOverflow();

    if(!touch) {
      assert.equal(await $('#mobileSidebarActions').isVisible(),false);
      for(const id of actionIds.slice(0,6)) assert.ok(await $('.boards-header #'+id).isVisible(),id);
      assert.ok(await $('#userMenu summary').isVisible());
      await hit('#userMenu summary');
      assert.deepEqual(await $('#userMenu [role=menuitem]').evaluateAll(els=>els.map(el=>el.id)),['miSettings','btnLogout']);
      await $('#miSettings').press('Escape');
      assert.equal(await $('#userMenu').evaluate(el=>el.open),false);
      assert.equal(await $('#userMenu summary').evaluate(el=>document.activeElement===el),true);
      await hit(row(b.id)+' .t');
      await title(b.title);
      assert.ok(await $('#boardNav').isVisible(),'desktop canvas and sidebar remain visible together');
      await hit('#btnSidebarToggle');
      await page.setViewportSize({width:760,height:720});
      await $('#boardNav').waitFor({state:'hidden'});
      await hit('#btnSidebarToggle');
      await hidden();
      await page.setViewportSize({width:761,height:720});
      await $('#boardNav').waitFor({state:'hidden'});
      assert.ok(await $('#userMenu summary').isVisible());
      await hit('#btnSidebarToggle');
      assert.ok(await $('.boards-header #btnBoardFolders').isVisible(),'desktop position after crossing breakpoint');
      assert.equal(await $('#mobileSidebarActions').isVisible(),false);
      console.log('PASS desktop unchanged; 760/761 resize restores controls and independent preferences');
      return;
    }

    await page.evaluate(()=>{document.querySelector('#lists').scrollLeft=700;});
    await page.waitForFunction(()=>document.querySelector('#lists').scrollLeft>200);
    assert.equal(await $('#boardNav').isVisible(),false);
    assert.equal(await $('#userMenu summary').isVisible(),false,'no duplicated account menu on mobile');
    await hit('#btnSidebarToggle');
    assert.equal(await $('#btnSidebarToggle').getAttribute('aria-expanded'),'true');
    assert.equal(await $('#boardNav').getByText(lang==='ru'?'Доски':'Boards',{exact:true}).count(),1);
    await $(row(a.id)).waitFor();
    await $(row(b.id)).waitFor();
    await $(row(shared.id)).waitFor();
    await hidden();
    await noOverflow();
    const label = await $('#sidebarBoardsLabel').boundingBox();
    const nav = await $('#boardNav').boundingBox();
    assert.ok(label && label.y >= nav.y && label.y + label.height <= nav.y + nav.height,'board heading is visible');
    assert.equal(await $('#sidebarBoardsLabel').evaluate(el=>document.activeElement===el),true);
    if(process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/mobile-menu-'+width+'-collapsed.png'});
    await expanded();
    for(const id of actionIds) assert.ok(await $('#mobileSidebarActions #'+id).isVisible(),id);
    assert.equal(await $('#mobileSidebarActions [role=menuitem]').count(),0,'disclosure contains native buttons/links, not desktop menu semantics');
    await noOverflow();
    if(process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/mobile-menu-'+width+'-expanded.png'});
    await $('#miSettings').press('Escape');
    assert.equal(await $('#boardNav').isVisible(),false);
    assert.equal(await $('#btnSidebarToggle').evaluate(el=>document.activeElement===el),true);
    await hit('#btnSidebarToggle');
    await expanded();
    await hit('#btnGroupsPanel');
    await $('#dlgGroupsPanel[open]').waitFor();
    await page.keyboard.press('Escape');
    await $('#dlgGroupsPanel').waitFor({state:'hidden'});
    assert.ok(await $('#boardNav').isVisible(),'closing the groups dialog does not close navigation');
    await hit('#btnNewBoard');
    await $('#dlgBoard[open]').waitFor();
    await $('#dlgBoard [value=cancel]').click();
    await $('#dlgBoard').waitFor({state:'hidden'});
    await hit('#btnBoardFolders');
    await $(row(a.id)+' .folder-handle').waitFor();
    await hit('#btnBoardFolders');
    await $(row(a.id)+' .folder-handle').waitFor({state:'detached'});
    await hit('#scopeGroups');
    await $(row(shared.id)).waitFor({state:'detached'});
    await hit('#scopeGroups');
    await $(row(shared.id)).waitFor();
    await hit('#scopeMine');
    await $(row(a.id)).waitFor({state:'detached'});
    await hit('#scopeMine');
    await $(row(a.id)).waitFor();
    await hit(row(b.id)+' .t');
    await title(b.title);
    await $('#boardTitle').waitFor();
    assert.equal(await $('#btnSidebarToggle').getAttribute('aria-expanded'),'false');
    assert.equal(await $('#btnSidebarToggle').evaluate(el=>document.activeElement===el),true);
    await hit('#btnSidebarToggle');
    await hidden();
    await expanded();
    assert.equal(await $('#miSettings').getAttribute('href'),'/web/settings.html?board='+b.id);
    await hit('#miSettings');
    await page.waitForURL('**/web/settings.html?board='+b.id);
    await hit('#settingsBackToBoards');
    await title(b.title);
    await hit('#btnSidebarToggle');
    await expanded();
    await hit('#btnAllAnalytics');
    await page.waitForURL('**/web/analytics.html?board=all');
    await $('#breakdown').waitFor();
    await page.goto('/?board='+a.id);
    await title(a.title);
    // Settings can still remember the canvas after it moves into the drawer.
    await page.evaluate(()=>{document.querySelector('#lists').scrollLeft=700;});
    await page.waitForFunction(()=>document.querySelector('#lists').scrollLeft>200);
    await hit('#btnSidebarToggle');
    await expanded();
    await hit('#miSettings');
    await page.waitForURL('**/web/settings.html?board='+a.id);
    await hit('#settingsBackToBoards');
    await title(a.title);
    await page.waitForFunction(()=>document.querySelector('#lists').scrollLeft>200);
    await hit('#btnSidebarToggle');
    await expanded();
    await hit('#btnLogout');
    await page.waitForURL('**/web/login.html');
    assert.equal((await (await ctx.request.get('/api/auth/me')).json()).user,null);
    assert.deepEqual(errors,[]);
    console.log('PASS boards-first drawer, focus, filters, groups, folders, create cancel, analytics, settings+position and logout',width,lang);
  } finally {
    await ctx.close();
    await peer.close();
  }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox']});
  try {for(const [w,lang,glass] of [[320,'en',false],[390,'ru',true],[1280,'ru',false]]) {
    if(!process.env.WIDTH || w===+process.env.WIDTH) await scenario(browser,w,lang,glass);
  }} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
