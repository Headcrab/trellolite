// node scripts/settings.browser.cjs (Playwright/Chromium, zero live data).
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const baseURL = 'https://fixture.invalid';
const web = path.resolve(__dirname, '../web');
const settings = '/web/settings.html';
const back = 'header a[href="/web/settings.html"]';

async function run(browser, width, lang, admin, glass) {
  const touch = width < 500;
  const page = await browser.newPage({baseURL, locale:lang, viewport:{width,height:touch?690:810}, isMobile:touch, hasTouch:touch});
  page.setDefaultTimeout(5000);
  const errors = [], writes = [];
  const user = {id:1, name:'Tester', email:'test@example.invalid', email_verified:true, lang, is_admin:admin};
  let reject = false, session = 200;
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const req = route.request(), {origin,pathname} = new URL(req.url());
    if (origin !== baseURL) return route.abort();
    if (pathname === '/') return route.fulfill({path:path.join(web,'index.html')});
    if (pathname === '/web/login.html') return route.fulfill({body:'Login',contentType:'text/html'});
    if (pathname.startsWith('/web/')) return route.fulfill({path:path.join(web,pathname.slice(5))});
    if (pathname === '/api/auth/me') return route.fulfill({status:session,json:{user:session === 200 && user.id ? user : null}});
    if (pathname === '/api/me' && req.method() === 'PATCH') {
      const data = req.postDataJSON();
      writes.push(data);
      if (reject) return route.fulfill({status:403,json:{error:'denied'}});
      Object.assign(user,data);
      return route.fulfill({json:{user}});
    }
    if (req.method() === 'GET' && ['/api/boards','/api/me/agents','/api/me/agents/audit','/api/me/agent-profiles'].includes(pathname))
      return route.fulfill({json:[]});
    errors.push(req.method()+' '+pathname);
    return route.abort();
  });
  const $ = selector => page.locator(selector);
  const press = selector => touch ? $(selector).tap() : $(selector).click();
  const select = async (id, value) => {
    const label = await $(id+' option[value="'+value+'"]').textContent();
    await press(id+'Popup');
    const option = page.getByRole('option',{name:label,exact:true});
    if (touch) await option.tap(); else await option.click();
  };
  const ready = () => $('#settingsForm').waitFor();
  const sectionsReady = () => $('#miInterface').waitFor();
  const openInterface = async () => { await press('#miInterface'); await ready(); };
  const noScrollX = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const shot = async name => {
    if (process.env.SHOTS) await page.screenshot({animations:'disabled',path:path.join(process.env.SHOTS,'settings-'+width+'-'+name+'.png'),fullPage:true});
  };
  try {
    // Seed preference values saved by the old Profile screen once.
    await page.addInitScript(() => {
      try {
        if(localStorage.getItem('qa-seeded')) return;
        localStorage.setItem('pref_card_title_size','15px');
        localStorage.setItem('pref_card_title_font','Roboto, Arial, sans-serif');
        localStorage.setItem('qa-seeded','1');
      } catch {}
    });
    await page.goto('/');
    await page.waitForFunction(() => document.querySelector('#userMenu .avatar')?.textContent === 'T');
    if(touch){
      await press('#btnSidebarToggle');
      await press('#mobileSidebarActions summary');
      assert.deepEqual(await $('#mobileSidebarAccount .item').evaluateAll(items=>items.map(el=>el.id)),['miSettings','btnLogout']);
    }else{
      await press('#userMenu summary');
      assert.deepEqual(await $('#userMenu [role=menuitem]').evaluateAll(items=>items.map(el=>el.id)),['miSettings','btnLogout']);
    }
    assert.equal(await $('.topbar #btnTheme').count(),0);
    await press('#miSettings');
    await sectionsReady();
    assert.equal(new URL(page.url()).pathname,settings);
    assert.equal(await $('#btnAdmin').isVisible(),admin);
    assert.equal(await $('#btnAdmin').getAttribute('href'),'/web/admin.html');
    assert.equal(await $('#miProfile').innerText(),lang === 'ru'?'Профиль':'Profile');
    assert.equal(await $('#settingsForm').count(),0);
    await openInterface();
    assert.equal(new URL(page.url()).pathname,'/web/interface.html');
    assert.equal(await $('#langSelect').inputValue(),lang);
    assert.equal(await $('#themeSelect').inputValue(),'auto');
    assert.equal(await $('#settingsForm .appearance-card-title').count(),1,'card title controls must be inside the single interface panel');
    assert.equal(await $('#cardTitleSize').inputValue(),'15px');
    assert.equal(await $('#cardTitleFont').inputValue(),'Roboto, Arial, sans-serif');
    assert.match(await $('#cardTitleSizePopup').getAttribute('aria-label'),lang==='ru'?/^Размер:/:/^Size:/);
    await noScrollX();

    await press('#btnTheme');
    assert.equal(await $('#themeSelect').inputValue(),'light');
    assert.equal(await $('#themeSelectPopup').innerText(),await $('#themeSelect option[value="light"]').textContent());
    if (touch) await press('#btnTheme'); else await $('#btnTheme').press('Enter');
    assert.equal(await $('html').getAttribute('data-theme'),'dark');
    if (glass) await press('#glassMaterial');
    await page.reload();
    await ready();
    assert.equal(await $('#themeSelect').inputValue(),'dark');
    assert.equal(await $('#glassMaterial').isChecked(),glass);
    assert.equal(await $('html').getAttribute('data-material'),glass?'glass':null);
    await noScrollX();
    await shot('dark');
    await select('#themeSelect','auto');
    assert.equal(await $('html').getAttribute('data-theme'),null);
    assert.equal(await page.evaluate(() => localStorage.getItem('theme')),'auto');
    await shot('auto');
    assert.deepEqual(writes,[]);

    const other = lang === 'ru' ? 'en' : 'ru';
    reject = true;
    await select('#langSelect',other);
    await $('#languageError').waitFor();
    assert.equal(await $('#langSelect').inputValue(),lang);
    reject = false;
    await select('#langSelect',other);
    await page.waitForFunction(next => document.documentElement.lang === next && !document.querySelector('#langSelect').disabled, other);
    assert.ok(await $('#languageError').isHidden());
    await press(back);
    await sectionsReady();
    assert.equal(await $('#miProfile').innerText(),other === 'ru'?'Профиль':'Profile');
    assert.deepEqual(writes,[{lang:other},{lang:other}]);

    await press('#miProfile');
    await $('#profileForm').waitFor();
    await noScrollX();
    assert.equal(await $('#inpName').inputValue(),user.name);
    assert.equal(await $('#btnTheme').count(),0);
    assert.equal(await $('.appearance-card-title,#appearanceHeading,#pfCardTitleSize,#pfCardTitleFont').count(),0,'profile is account-only');
    assert.equal(await $('#profileForm > h2').count(),1);
    await press(back);
    await sectionsReady();
    await openInterface();
    await select('#cardTitleSize','14px');
    await select('#cardTitleFont','Arial, sans-serif');
    assert.equal(await page.evaluate(() => localStorage.getItem('pref_card_title_size')),'15px','Apply remains explicit');
    await press('#applyCardTitleStyle');
    await page.waitForFunction(() => document.querySelector('#cardTitleStyleStatus').textContent.trim().length>0);
    assert.equal(await page.evaluate(() => localStorage.getItem('pref_card_title_size')),'14px');
    assert.equal(await page.evaluate(() => localStorage.getItem('pref_card_title_font')),'Arial, sans-serif');
    await page.reload();
    await ready();
    assert.equal(await $('#cardTitleSize').inputValue(),'14px');
    assert.equal(await $('#cardTitleFont').inputValue(),'Arial, sans-serif');
    await page.goto('/');
    assert.deepEqual(await page.evaluate(() => {
      const css=getComputedStyle(document.documentElement);
      return [css.getPropertyValue('--card-title-size').trim(),css.getPropertyValue('--card-title-font').trim()];
    }),['14px','Arial, sans-serif']);
    await page.goto(settings);
    await sectionsReady();
    await noScrollX();
    await press('#miAgents');
    await $('#workspace').waitFor();
    await noScrollX();
    await press(back);
    await sectionsReady();
    assert.equal(await $('html').getAttribute('lang'),other);
    await openInterface();
    assert.equal(await $('#langSelect').inputValue(),other);
    assert.equal(await $('html').getAttribute('lang'),other);
    assert.equal(writes.length,2);

    session = 500;
    await page.reload();
    await $('#settingsRetry').waitFor();
    assert.ok(await $('#settingsContent').isHidden());
    session = 200;
    user.is_admin = false;
    await press('#settingsRetry');
    await ready();
    await press(back);
    await sectionsReady();
    assert.ok(await $('#btnAdmin').isHidden());
    await openInterface();

    await page.addInitScript(() => Object.defineProperty(window,'localStorage',{get() {throw new DOMException('Unavailable','SecurityError');}}));
    await page.reload();
    await ready();
    await press('#btnTheme');
    assert.ok(await $('#themeStatus').isVisible());
    assert.equal(await $('html').getAttribute('data-theme'),'light');
    await press('#glassMaterial');
    assert.ok(await $('#glassStatus').isVisible());
    assert.equal(await $('#cardTitleSize').inputValue(),'12px');
    assert.equal(await $('#cardTitleFont').inputValue(),'inherit');
    await press('#applyCardTitleStyle');
    assert.equal(await $('#cardTitleStyleStatus').getAttribute('data-t'),'app.errors.failed');
    if (admin) session = 401; else delete user.id;
    await page.reload();
    await page.waitForURL('**/web/login.html');
    assert.deepEqual(errors,[]);
    console.log('PASS settings',width,lang,admin?'admin':'member',glass?'glass':'classic',touch?'touch':'mouse');
  } catch (error) {
    console.error(width,errors);
    await shot('error');
    throw error;
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try {
    for (const config of [[1280,'ru',true,false],[900,'en',false,true],[390,'en',false,false],[320,'ru',true,true]])
      await run(browser,...config);
  } finally { await browser.close(); }
})();
