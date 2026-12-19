// Isolated browser fixtures; no requests to a deployed service.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=process.env.TEST_WEB || path.resolve(__dirname,'../web');
async function run(browser,width,lang){
  const page=await browser.newPage({baseURL:'https://fixture.invalid',locale:lang,viewport:{width,height:760},hasTouch:width<500});
  page.setDefaultTimeout(5000);
  const $=s=>page.locator(s), errors=[], calls=[], writes=[];
  let admin=true, slow;
  const me={id:1,name:'Administrator',email:'admin@example.invalid'};
  const people=[{id:1,name:me.name,email:me.email,is_admin:true,last_login_at:'2026-06-23T17:43:31Z'},
    {id:2,name:'Alice',email:'old@example.invalid',email_verified:true,last_login_at:null}].map(u=>({...u,created_at:'2026-01-02T00:00:00Z'}));
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',async route=>{
    const req=route.request(),{origin,pathname,searchParams:p}=new URL(req.url());
    if(origin!=='https://fixture.invalid')return route.abort();
    if(pathname.startsWith('/web/'))return route.fulfill({path:path.join(web,pathname.slice(5))});
    if(pathname==='/api/auth/me')return route.fulfill({json:{user:{...me,is_admin:admin}}});
    if(pathname==='/api/admin/users'&&req.method()==='GET'){
      const q=p.get('q')||'';calls.push(Object.fromEntries(p));
      if(q==='slow')await new Promise(resolve=>{slow=resolve});
      return route.fulfill({json:people.filter(u=>[u.name,u.email].some(v=>v.toLowerCase().includes(q.toLowerCase())))});
    }
    if(pathname==='/api/me'&&req.method()==='PATCH'){const obj=req.postDataJSON();writes.push(obj);Object.assign(me,obj);return route.fulfill({json:{user:me}});}
    if(['/api/admin/groups','/api/my/groups','/api/me/agents','/api/boards','/api/me/agents/audit','/api/me/agent-profiles'].includes(pathname))return route.fulfill({json:[]});
    if(pathname==='/api/admin/system')return route.fulfill({json:{}});
    errors.push(req.method()+' '+pathname);return route.abort();
  });
  const noOverflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const waitRows=n=>page.waitForFunction(n=>document.querySelectorAll('#usersTableBody tr [data-action=edit]').length===n,n);
  try{
    await page.goto('/web/settings.html');await $('#miInterface').waitFor();await $('#btnAdmin').press('Enter');await waitRows(2);
    assert.equal(await $('#btnBackToApp').getAttribute('href'),'/web/settings.html');
    assert.equal(await $('#usersTableBody tr').nth(1).locator('td').nth(4).innerText(),lang==='ru'?'Нет данных':'No data');
    assert.match(await $('#usersTableBody tr').first().locator('td').nth(4).innerText(),/43:31/);await noOverflow();
    for(const dir of ['descending','ascending']){
      const direction=dir==='ascending'?'asc':'desc';
      await Promise.all([page.waitForResponse(r=>r.url().includes('sort=last_login_at')&&r.url().includes('direction='+direction)),$('[data-sort=last_login_at]').press('Enter')]);
      assert.equal(await $('[data-sort=last_login_at]').locator('..').getAttribute('aria-sort'),dir);assert.equal(calls.at(-1).direction,direction);
    }
    await Promise.all([page.waitForRequest(/q=slow/),$('#userSearch').fill('slow')]);
    await $('#userSearch').fill('OLD@EXAMPLE');await waitRows(1);slow();await page.waitForLoadState('networkidle');
    assert.match(await $('#usersTableBody').innerText(),/old@example.invalid/);
    await $('#usersTableBody .btn-edit').press('Enter');assert.equal(await $('#userEmail').inputValue(),people[1].email);
    await $('#userEmail').press('Escape');assert.ok(await $('#dlgUser').isHidden());
    await $('#btnCreateUser').press('Enter');await $('#btnCancelUserDialog').press('Enter');assert.ok(await $('#dlgUser').isHidden());
    await $('#usersTableBody .btn-delete').press('Enter');await $('#btnCancelConfirm').press('Enter');
    await $('#tabGroups').press('Enter');await $('#adminUserName').press('Enter');await $('#profileForm').waitFor();
    assert.equal(await $('#profileBack').getAttribute('href'),'/web/admin.html#groups');await noOverflow();
    await $('#inpName').fill('Renamed');await $('#inpName').press('Enter');await page.waitForFunction(()=>document.getElementById('formMsg').textContent.trim());
    assert.deepEqual(writes,[{name:'Renamed'}]);
    assert.equal(await $('#appearanceHeading,#pfCardTitleFont').count(),0);
    await $('#profileBack').press('Enter');await $('#groupsTab.active').waitFor();await $('#btnBackToApp').press('Enter');await $('#miInterface').waitFor();
    await $('#miInterface').press('Enter'); await $('#settingsForm').waitFor();
    await $('#cardTitleFontPopup').press('Enter');
    await page.getByRole('option',{name:'Arial',exact:true}).press('Enter');
    await $('#popupChoice').waitFor({state:'hidden'});
    assert.equal(await $('#cardTitleFont').inputValue(),'Arial, sans-serif');
    await $('#applyCardTitleStyle').press('Enter');
    await page.waitForFunction(()=>localStorage.getItem('pref_card_title_font')==='Arial, sans-serif');
    await $('header a[href="/web/settings.html"]').press('Enter'); await $('#miInterface').waitFor();
    await $('#miProfile').press('Enter');await $('#profileForm').waitFor();assert.equal(await $('#profileBack').getAttribute('href'),'/web/settings.html');
    await $('#profileBack').press('Enter');await $('#miInterface').waitFor();admin=false;
    await page.goto('/web/profile.html?from=admin&tab=groups');await $('#profileForm').waitFor();assert.equal(await $('#profileBack').getAttribute('href'),'/web/settings.html');
    await $('#profileBack').press('Enter');await $('#miInterface').waitFor();assert.ok(await $('#btnAdmin').isHidden());
    assert.deepEqual(errors,[]);console.log('PASS profile/admin',width,lang);
  }finally{await page.close();}
}
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
try{for(const [w,l] of [[1280,'en'],[390,'ru'],[320,'en']])await run(browser,w,l);}finally{await browser.close();}})().catch(err=>{console.error(err);process.exitCode=1;});
