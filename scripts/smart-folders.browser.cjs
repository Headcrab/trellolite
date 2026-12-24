// Real browser test against TestSmartFolders' disposable local API/PostgreSQL.
// Synthetic sessions enter via stdin, never command arguments or log output.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  let raw='';for await(const part of process.stdin)raw+=part;
  const f=JSON.parse(raw),base=new URL(f.url);
  assert.equal(base.hostname,'127.0.0.1');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN});
  const failures=[],latency={};
  async function view(cookie,width,locale,path){
    const ctx=await browser.newContext({baseURL:f.url,locale,viewport:{width,height:860},hasTouch:width<500});
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
    await ctx.addCookies([{name:f.cookie,value:cookie,url:f.url}]);
    const p=await ctx.newPage();
    p.on('pageerror',e=>failures.push(e.message));
    await p.goto(path);
    return {ctx,p};
  }
  const item=(p,code)=>p.locator(`#smartCards a[data-code="${code}"]`);
  const saved=(p,name)=>p.locator('#smartSaved button').filter({hasText:name});
  async function waitName(p,code,name){
    await p.waitForFunction(({code,name})=>[...document.querySelectorAll('#smartCards a')].some(a=>a.dataset.code===code&&a.textContent.includes(name)),{code,name},{timeout:25000});
  }
  async function layout(p){
    const overflow=await p.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    assert.ok(overflow<=1,'page overflows viewport');
  }
  try{
    const [desktop,mobile,other,member]=await Promise.all([
      view(f.owner,1280,'en','/'),view(f.second,390,'ru','/web/smart-folders.html'),view(f.peer,1280,'en','/web/smart-folders.html'),view(f.member,390,'ru','/web/smart-folders.html')
    ]);
    const p=desktop.p,m=mobile.p,o=other.p;
    await p.locator('#smartFoldersLink').click();
    for (const v of [p,m,o,member.p]) await v.locator('#smartPresets button[data-folder="mine"]').waitFor();
    await p.locator('#smartPresets button[data-folder="old_backlog"]').click();
    await p.locator('#smartUnknown').waitFor({state:'visible'});
    await p.locator('#smartNew').click();
    await p.locator('#smartName').fill('Cross session folder');
    await p.locator('#smartAssignee').selectOption('me');
    await p.locator('#smartWorkflow').selectOption('work');
    await p.locator('#smartBoards input[value="'+f.ownerBoard+'"]').check();
    await p.locator('#smartLists input[value="'+f.work+'"]').check();
    await p.locator('#smartSave').click();
    const createdAt=Date.now();
    await saved(p,'Cross session folder').waitFor();
    await item(p,f.human).waitFor();
    assert.equal(await p.locator('#smartCards a').count(),1);
    assert.equal(await item(p,f.human).getAttribute('href'),'/?card='+f.human);
    await saved(m,'Cross session folder').waitFor({timeout:25000});
    latency.savedFolder=Date.now()-createdAt; // other session polls server config
    await saved(m,'Cross session folder').click();
    await item(m,f.human).waitFor();
    assert.equal(await saved(o,'Cross session folder').count(),0);
    assert.equal(await item(o,f.human).count(),0);
    await layout(p);await layout(m);
    await member.p.locator('#smartPresets button[data-folder="no_due"]').click();
    await item(member.p,f.beta).waitFor();
    assert.equal(await saved(member.p,'Cross session folder').count(),0);
    const revokedAt=Date.now();
    const revoke=await desktop.ctx.request.delete('/api/groups/'+f.group+'/users/'+f.memberID);
    assert.equal(revoke.status(),200);
    await item(member.p,f.beta).waitFor({state:'detached',timeout:25000});
    latency.revokedAccess=Date.now()-revokedAt;
    assert.equal(await member.p.locator('#smartCards a').count(),0);
    // A failed refresh must not leave an earlier authorized snapshot visible.
    await o.locator('#smartPresets button[data-folder="no_due"]').click();
    await item(o,f.private).waitFor();
    await o.route('**/api/me/smart-folders/cards?**',r=>r.fulfill({status:403,body:'{}',contentType:'application/json'}));
    const focusAt=Date.now();
    await o.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await item(o,f.private).waitFor({state:'detached'});
    await o.locator('#smartStatus.error').waitFor();
    latency.focusFailedAccess=Date.now()-focusAt;
    // Follow the actual shortcut and edit the original card using existing UI.
    await item(p,f.human).click();
    await p.locator('#dlgCardViewHeading').waitFor();
    assert.equal(await p.locator('#dlgCardViewHeading').textContent(),'Human task');
    await p.locator('#btnEditCardTitle').click();
    await p.locator('#cvTitle').fill('Human original updated');
    await p.locator('#btnSaveCardView').click();
    const changedAt=Date.now();
    await p.locator('#dlgCardView').waitFor({state:'hidden'});
    await waitName(m,f.human,'Human original updated');
    latency.cardEdit=Date.now()-changedAt; // no forced refresh
    assert.equal(await m.locator('#smartCards a').count(),1);
    await p.goto('/web/smart-folders.html');
    await saved(p,'Cross session folder').click();
    await p.locator('#smartEdit').click();
    await p.locator('#smartText').fill('no matching phrase');
    await p.locator('#smartSave').click();
    const filtersAt=Date.now();
    await p.waitForFunction(()=>document.querySelector('#smartCards')?.childElementCount===0);
    await m.waitForFunction(()=>document.querySelector('#smartCards')?.childElementCount===0,null,{timeout:25000});
    latency.filterEdit=Date.now()-filtersAt;
    await p.locator('#smartDelete').click();
    await p.locator('#smartConfirm button[value="delete"]').click();
    const deletedAt=Date.now();
    await saved(p,'Cross session folder').waitFor({state:'detached'});
    await saved(m,'Cross session folder').waitFor({state:'detached',timeout:25000});
    latency.folderDelete=Date.now()-deletedAt;
    // Deleting the view cannot delete the original.
    await p.goto('/?card='+f.human);
    await p.waitForFunction(()=>document.querySelector('#dlgCardViewHeading')?.textContent==='Human original updated');
    assert.deepEqual(failures,[]);
    console.log('Refresh latency (ms)',JSON.stringify(latency));
    console.log('PASS actual desktop/mobile: folder creation, persistence across sessions, original link and edit, automatic data/filter/deletion updates, private views, no duplicate card, responsive layout');
    await Promise.all([desktop,mobile,other,member].map(v=>v.ctx.close()));
  }finally{await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
