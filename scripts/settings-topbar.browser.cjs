// Offline Playwright fixture. TEST_WEB can point at an earlier tree for comparison.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=process.env.TEST_WEB||path.resolve(__dirname,'../web');
const origin='https://fixture.invalid', baseline=process.env.TL_TOPBAR_BASELINE==='1';
async function run(browser,width,glass){
  const touch=width<500, theme=glass?'light':'dark';
  const page=await browser.newPage({baseURL:origin,viewport:{width,height:820},locale:'ru',
    isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s), errors=[], forbidden=[];
  let admin=true;
  const user={id:1,name:'Tester',email:'test@example.invalid',email_verified:true,lang:'ru'};
  const board={id:7,title:'Ход работ',created_by:1};
  await page.addInitScript(({glass,theme})=>{
    localStorage.setItem('theme',theme);
    localStorage.setItem('lang','ru');
    if(glass)localStorage.setItem('trellolite.material','glass');
  },{glass,theme});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/'||p.startsWith('/web/'))return route.fulfill({path:path.join(web,p==='/'?'index.html':p.slice(5))});
    if(req.method()!=='GET'){errors.push('unexpected write '+p);return route.abort();}
    if(p==='/api/auth/me')return route.fulfill({json:{user:{...user,is_admin:admin}}});
    if(p==='/api/boards')return route.fulfill({json:[board]});
    if(p==='/api/boards/7/full')return route.fulfill({json:{board,lists:[],cards:{}}});
    if(p==='/api/boards/7/members')return route.fulfill({json:[]});
    if(p==='/api/boards/7/events')return route.fulfill({status:204});
    if(p.startsWith('/api/admin/')&&!admin){forbidden.push(p);return route.fulfill({status:403,json:{}});}
    if(['/api/admin/users','/api/admin/groups','/api/my/groups','/api/me/agents','/api/me/agents/audit','/api/me/agent-profiles'].includes(p))return route.fulfill({json:[]});
    if(p==='/api/admin/system')return route.fulfill({json:{}});
    errors.push('unmapped request '+p);return route.abort();
  });
  const press=s=>touch?$(s).tap():$(s).press('Enter');
  const expect=async (pathname, selector, hash='')=>{
    await $(selector).waitFor();
    const url=new URL(page.url());
    assert.equal(url.pathname,pathname);
    assert.equal(url.searchParams.get('board'),'7');
    assert.equal(url.hash,hash);
  };
  async function measure(){
    const header=$('header.settings-topbar, header.agent-bar');
    assert.equal(await header.count(),1);
    return header.evaluate(el=>{
      const a=el.querySelector('a.btn'), brand=el.querySelector('.brand'), bar=el.getBoundingClientRect(),
        button=a.getBoundingClientRect(), h=getComputedStyle(el), b=getComputedStyle(a);
      return {height:bar.height,left:Math.round(button.left),right:Math.round(innerWidth-button.right),
        background:h.backgroundColor,border:h.borderBottomColor,borderWidth:h.borderBottomWidth,position:h.position,
        brand:getComputedStyle(brand).display!=='none',theme:document.documentElement.dataset.theme,
        material:document.documentElement.dataset.material||'classic',buttonHeight:button.height,
        font:b.fontFamily+'|'+b.fontSize+'|'+b.fontWeight+'|'+b.lineHeight,padding:b.padding,
        foreground:b.color,buttonBorder:b.borderColor,radius:b.borderRadius,label:a.innerText.trim().replace(/\s+/g,' ')};
    });
  }
  const common=({left,right,label,...same})=>same;
  const edge=m=>touch?m.left:m.right;
  async function focusBack(){
    if(baseline)return;
    await page.evaluate(()=>document.activeElement?.blur());
    for(let i=0;i<3;i++){
      await page.keyboard.press('Tab');
      if(await $('header .settings-back').evaluate(el=>el===document.activeElement&&el.matches(':focus-visible'))){
        assert.ok(await $('header .settings-back').evaluate(el=>getComputedStyle(el).outlineWidth==='2px'));
        return;
      }
    }
    throw Error('Keyboard could not reach the return action');
  }
  const back=()=>press('header.settings-topbar a.btn, header.agent-bar a.btn');
  try{
    await page.goto('/?board=7');await $('#btnSidebarToggle').waitFor();
    if(touch && !baseline){
      await press('#btnSidebarToggle');
      await press('#mobileSidebarActions summary');
    }else await press('#userMenu summary');
    await press('#miSettings');await expect('/web/settings.html','#miAgents');
    assert.ok(await $('#btnAdmin').isVisible());
    const hub=await measure();
    await press('#miInterface');await expect('/web/interface.html','#settingsForm');
    const reference=await measure();
    await focusBack();
    await back();await expect('/web/settings.html','#miAgents');
    await press('#miAgents');await expect('/web/agents.html','#workspace');
    const agents=await measure();
    assert.ok(await $('#agentForm').isVisible());
    if(baseline){
      assert.notDeepEqual(common(agents),common(reference));
      if(touch){assert.equal(agents.brand,true);assert.equal(reference.brand,false);assert.ok(agents.left>reference.left);}
    }else{
      assert.deepEqual(agents,reference);
      await focusBack();
      const scroll=await page.evaluate(()=>{
        scrollTo(0,Math.min(500,document.documentElement.scrollHeight-innerHeight));
        return {offset:scrollY,top:document.querySelector('header.settings-topbar').getBoundingClientRect().top};
      });
      assert.ok(scroll.offset>0,'key form route can scroll');
      assert.equal(scroll.top,0,'return bar stays available while scrolling keys');
    }
    await back();await expect('/web/settings.html','#miProfile');
    await press('#miProfile');await expect('/web/profile.html','#profileForm');
    if(!baseline)assert.deepEqual(await measure(),reference);
    await back();await expect('/web/settings.html','#btnAdmin');
    await press('#btnAdmin');await expect('/web/admin.html','#usersTab.active');
    await page.waitForFunction(()=>document.getElementById('adminUserName').textContent==='Tester');
    const administration=await measure();
    if(baseline && !glass)assert.notEqual(administration.theme,reference.theme);
    if(!baseline){
      assert.deepEqual(administration,reference);
      assert.deepEqual(common(hub),common(reference));
      assert.equal(edge(hub),edge(reference));
      assert.equal(reference.material,glass?'glass':'classic');
      assert.equal(reference.theme,theme);
      assert.equal(reference.brand,!touch);
      assert.equal(reference.height,56);
      assert.equal(reference.buttonHeight,44);
      assert.equal(reference.position,'sticky');
      assert.equal(reference.label,'← К настройкам');
    }
    await press('#tabGroups');await $('#groupsTab.active').waitFor();
    await press('#adminUserName');await expect('/web/profile.html','#profileForm');
    assert.equal(new URL(await $('#profileBack').getAttribute('href'),origin).hash,'#groups');
    assert.match(await $('#profileBack').innerText(),/администрирование/iu);
    await back();await expect('/web/admin.html','#groupsTab.active','#groups');
    await back();await expect('/web/settings.html','#miAgents');
    await back();await expect('/','#btnSidebarToggle');
    admin=false;
    await page.goto('/web/settings.html?board=7');
    await expect('/web/settings.html','#miAgents');
    assert.ok(await $('#btnAdmin').isHidden());
    assert.deepEqual(forbidden,[]);
    assert.deepEqual(errors,[]);
    console.log(baseline?'BASELINE topbar discrepancy':'PASS shared settings topbar',width,glass?'glass':'classic',touch?'touch':'keyboard');
  }finally{await page.close();}
}
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
try{for(const width of [320,390,1280])for(const glass of [false,true])await run(browser,width,glass);}
finally{await browser.close();}})().catch(err=>{console.error(err);process.exitCode=1;});
