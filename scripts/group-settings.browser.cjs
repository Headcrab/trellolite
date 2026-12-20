// Group management and Admin -> Settings through real Chromium, using only isolated fixtures.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'https://fixture.invalid', web = path.resolve(__dirname,'../web');

async function scenario(browser,width,lang,glass) {
  const touch=width<500;
  const page=await browser.newPage({baseURL:origin,viewport:{width,height:740},isMobile:touch,hasTouch:touch,locale:lang,colorScheme:'light',reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const $=s=>page.locator(s), hit=s=>touch?$(s).tap():$(s).click();
  const board={id:82,title:'Fixture board',created_by:2};
  const manager='Group <fixture> ' + 'unbroken'.repeat(15), member='Member only';
  const account={id:2,name:'Fixture Admin',email:'fixture@example.invalid',lang,email_verified:width!==320,is_admin:true};
  let groups=[{id:19,name:manager,role:2},{id:29,name:member,role:1}];
  const writes=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({lang,glass})=>{
    localStorage.setItem('lang',lang);
    localStorage.setItem('trellolite.material',glass?'glass':'classic');
  },{lang,glass});
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/'||p.startsWith('/web/'))return route.fulfill({path:path.join(web,p==='/'?'index.html':p.slice(5))});
    if(req.method()==='GET'){
      if(p.endsWith('/events'))return route.fulfill({status:204});
      const v={'/api/auth/me':{user:account},'/api/boards':[board],'/api/boards/82/full':{board,lists:[],cards:{}},
        '/api/my/groups':groups,'/api/groups/19/users':[{id:22,name:'Fixture Member'}],
        '/api/admin/users':{users:[],total:0},'/api/admin/system':{}};
      return route.fulfill({json:v[p]??[]});
    }
    if(req.method()==='POST'&&p==='/api/groups'){
      const row={id:31,name:req.postDataJSON().name,role:2};
      groups=[...groups,row];writes.push([p,row.name]);return route.fulfill({status:201,json:row});
    }
    errors.push(req.method()+' '+p);
    return route.abort();
  });
  let baseStyle,adminStyle;
  const style=selector=>$(selector).evaluate(el=>{
    const styles=getComputedStyle(el);
    return Object.fromEntries(['fontSize','fontWeight','lineHeight','paddingBlockStart','paddingBlockEnd',
      'paddingInlineStart','paddingInlineEnd','borderTopWidth','borderTopStyle','borderRadius','textDecorationLine'].map(k=>[k,styles[k]]));
  });
  const openGroups=async()=>{
    if(touch&&await $('#btnSidebarToggle').getAttribute('aria-expanded')!=='true') await $('#btnSidebarToggle').press('Enter');
    if(touch && await $('#mobileSidebarActions').isVisible() && !await $('#mobileSidebarActions').evaluate(el=>el.open))
      await $('#mobileSidebarActions summary').press('Enter');
    await $('#btnGroupsPanel').press('Enter');
    await $('#dlgGroupsPanel[open] #gpNewGroupNameUser').waitFor();
  };
  try {
    await page.goto('/web/profile.html?board=82');await $('#profileForm').waitFor();
    baseStyle=await style('#profileBack');
    const label=lang==='ru'?'К настройкам':'Back to settings';
    assert.equal(await page.getByRole('link',{name:label,exact:true}).count(),1);
    await page.goto('/web/admin.html?board=82');await $('#adminUserName').waitFor();
    const back=$('#btnBackToApp');
    assert.equal(await back.getAttribute('href'),'/web/settings.html?board=82');
    adminStyle=await style('#btnBackToApp');
    assert.equal(await page.getByRole('link',{name:label,exact:true}).count(),1);
    if(!process.env.BASELINE) assert.deepEqual(adminStyle,baseStyle,'Admin must use the regular Back to settings button styling');
    await back.press('Enter');
    await $('#settingsContent').waitFor();
    assert.equal(new URL(page.url()).search,'?board=82');
    await $('#settingsBackToBoards').press('Enter');
    await page.waitForFunction(title=>document.querySelector('#boardTitle')?.textContent===title,board.title);
    await openGroups();

    if(process.env.BASELINE){
      assert.notDeepEqual(adminStyle,baseStyle,'baseline Admin style is unexpectedly fixed');
      assert.equal(await $('#groupsPanelList section').count(),0,'groups and creation were previously flat');
      assert.equal(await $('#groupsPanelList > h4').count(),2,'old headings were ungrouped siblings');
      console.log('BASELINE',width,'flat Groups dialog, mismatched Admin back button',JSON.stringify({baseStyle,adminStyle}));
      return;
    }
    const content=$('#groupsPanelList'), panels=$('#groupsPanelList > section');
    assert.equal(await panels.count(),3);
    assert.equal(await panels.nth(0).getByRole('heading').textContent(),lang==='ru'?'Новая группа':'New group');
    assert.equal(await panels.nth(1).getByRole('heading').textContent(),lang==='ru'?'Мои группы (я админ)':"My groups (I'm admin)");
    assert.equal(await panels.nth(2).getByRole('heading').textContent(),lang==='ru'?'Группы, в которых я состою':"Groups I'm a member of");
    for(const index of [1,2]){
      assert.equal(await panels.nth(index).getByRole('list',{name:await panels.nth(index).getByRole('heading').textContent()}).count(),1);
      assert.equal(await panels.nth(index).getByRole('listitem').count(),1);
    }
    assert.equal(await panels.nth(1).locator('[data-group-name]').textContent(),manager);
    assert.equal(await panels.nth(2).locator('[data-group-name]').textContent(),member);
    assert.equal(await panels.nth(1).locator('[data-act="agents"]').count(),account.email_verified?1:0);
    assert.equal(await panels.nth(2).locator('[data-act="agents"]').count(),0);
    const rects=await panels.evaluateAll(nodes=>nodes.map(node=>{
      const r=node.getBoundingClientRect(), css=getComputedStyle(node);
      return [r.top,r.bottom,r.left,r.right,parseFloat(css.borderTopWidth)];
    }));
    assert.ok(rects.every(r=>r[2]===rects[0][2]&&r[3]===rects[0][3]&&r[4]>=1));
    assert.ok(rects[1][0]-rects[0][1]>=10&&rects[2][0]-rects[1][1]>=10,'section boundaries and spacing are distinct');
    for(const selector of ['#dlgGroupsPanel','#groupsPanelList','#groupsPanelList section:nth-child(2)']){
      assert.ok(await $(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector+' must not overflow horizontally');
    }
    const name=panels.nth(0).getByRole('textbox',{name:lang==='ru'?'Название группы':'Group name'});
    await name.fill('New fixture group');
    await hit('#gpBtnCreateGroupUser');
    await panels.nth(1).getByText('New fixture group',{exact:true}).waitFor();
    assert.equal(await panels.nth(1).getByRole('listitem').count(),2);
    assert.deepEqual(writes,[['/api/groups','New fixture group']]);

    await panels.nth(1).locator('[data-act="users"]').first().press('Enter');
    await $('#dlgMembers[open]').getByText('Fixture Member',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await $('#dlgMembers').waitFor({state:'hidden'});
    await panels.nth(2).locator('[data-act="leave"]').press('Enter');
    await $('#dlgConfirm[open]').waitFor();
    await page.keyboard.press('Escape');
    await $('#dlgConfirm').waitFor({state:'hidden'});
    assert.equal(writes.length,1,'cancelled Leave must not write');
    await $('#dlgGroupsPanel menu button[value="cancel"]').press('Enter');
    await $('#dlgGroupsPanel').waitFor({state:'hidden'});
    groups=[];
    await openGroups();
    assert.equal(await panels.nth(1).getByRole('list').count(),0);
    assert.equal(await panels.nth(2).getByRole('list').count(),0);
    assert.equal(await panels.nth(1).locator('.muted').count(),1);
    assert.equal(await panels.nth(2).locator('.muted').count(),1);
    assert.ok(await content.isVisible());
    assert.deepEqual(errors,[]);
    console.log('PASS groups + admin settings link',width,lang,glass?'glass':'classic','3 named sections, spacing, long names, empty lists, keyboard navigation, permissions and same button style');
  } finally {await page.close();}
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try{for(const cfg of [[1280,'ru',false],[390,'en',true],[320,'ru',false]])await scenario(browser,...cfg);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
