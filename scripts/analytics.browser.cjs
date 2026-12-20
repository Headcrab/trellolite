// Run only with a throwaway local server (127.0.0.1:18473) and database.
// Requires Playwright + Chromium; two verified users ru@example.invalid and
// en@example.invalid with respective languages and one empty board each.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const baseURL = 'http://127.0.0.1:18473';
let count = 0;
const check = (ok, reason) => { assert.ok(ok,reason); count++; };

async function test(browser,lang,width) {
  const touch = width < 760, en = lang === 'en';
  const page = await browser.newPage({baseURL,viewport:{width,height:920},isMobile:touch,hasTouch:touch,
    locale:lang,timezoneId:'Asia/Almaty',acceptDownloads:true});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(6500);
  const $ = s => page.locator(s);
  const click = async s => touch ? $(s).tap() : $(s).click();
  const capture = async name => {
    if (process.env.SHOTS) await page.screenshot({fullPage:true,animations:'disabled',
      path:process.env.SHOTS+'/analytics-'+lang+'-'+width+'-'+name+'.png'});
  };
  const post = async (path,data) => {
    const res = await page.request.post('/api/'+path,{data,maxRedirects:0});
    if (!res.ok()) throw Error(path+': '+res.status()+': '+await res.text());
    return res.json();
  };
  const loaded = async (what, title) => {
    try {
      await $('#report').waitFor({state:'visible'});
      if (what) await page.waitForFunction(([what,title]) => document.querySelector(what).textContent===title,[what,title]);
    } catch (err) {
      throw Error(err.message+'; '+await $('#status').textContent()+'; '+errors.join(', '));
    }
  };
  try {
    await page.addInitScript(({lang,touch})=>{
      localStorage.setItem('lang',lang);
      localStorage.setItem('theme',touch?'dark':'light');
      localStorage.setItem('trellolite.material',touch?'glass':'classic');
    },{lang,touch});
    await post('auth/login',{email:lang+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    const a = await post('boards',{title:en?'Budget':'Бюджет'});
    const b = await post('boards',{title:'=Budget-'+lang});
    const queue = await post('boards/'+a.id+'/lists',{title:'Queue'});
    const done = await post('boards/'+a.id+'/lists',{title:en?'Done':'Готово'});
    const custom = await post('boards/'+b.id+'/lists',{title:en?'Reviewed':'Принято'});
    const card = await post('lists/'+queue.id+'/cards',{title:'Plan',due_at:new Date(Date.now()-60000).toISOString()});
    await post('lists/'+done.id+'/cards',{title:'Delivered'});
    const archived = await post('lists/'+done.id+'/cards',{title:'Old archive'});
    await post('cards/'+archived.id+'/archive',{board_id:a.id});
    await post('lists/'+custom.id+'/cards',{title:'External review'});
    await page.goto('/?board='+a.id,{waitUntil:'domcontentloaded'});
    await $('#boardTitle').waitFor({state:'visible'});
    if (await $('#btnSidebarToggle').getAttribute('aria-expanded') === 'false') await click('#btnSidebarToggle');
    if(touch) await click('#mobileSidebarActions summary');
    await click('#btnAllAnalytics');
    await loaded('#created','4');
    check(await $('#boardTitle').textContent() === (en?'All accessible boards':'Все доступные доски')+' · 3','all accessible boards only');
    check(await $('#boardStats tbody tr').count()===3,'per-board subtotals');
    check(await $('#completed').textContent()==='2','archived completion and active completion');
    check(await $('#open').textContent()==='1','unknown status excluded from open');
    check(await $('#overdue').textContent()==='1','overdue');
    check(await $('#archivedCount').textContent()==='1','archive separate');
    check(await $('#unassigned').textContent()==='3','active unassigned count');
    check(await $('.task-info').count()===3,'only active tasks on Gantt');
    check(!(await $('body').innerText()).includes('Old archive'),'private archive contents absent');
    check(await $('#boardStats select:disabled').count()===1,'no completion choice for board without lists');
    check((await $('#coverage').textContent()).includes(en?'1 of 3':'1 из 3'),'partial status note');
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'no horizontal overflow');
    if(touch) {
      await page.setViewportSize({width:320,height:800});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'narrow 320px layout');
      await page.setViewportSize({width,height:920});
    }
    await capture('all');
    const row = $('#boardStats tbody tr').filter({hasText:b.title});
    await click('#column-'+b.id+'Popup');
    await click('#popupChoice [role="option"]:nth-child(2)');
    await loaded('#completed','3');
    await page.reload({waitUntil:'domcontentloaded'});
    await loaded('#completed','3');
    check(await row.locator('select').inputValue()===String(custom.id),'chosen completion persisted by board');
    await click('[data-preset="week"]');
    await loaded();
    await page.waitForFunction(()=>document.querySelectorAll('#daily tbody tr').length===7);
    check(await $('#daily tbody tr').count()===7,'seven day period');
    await page.reload({waitUntil:'domcontentloaded'});
    await loaded('#completed','3');
    check(await $('#daily tbody tr').count()===7,'reload retains week');
    await click('#conditionPopup');
    await click('#popupChoice [role="option"]:nth-child(2)');
    check(await $('.task-info').count()===1,'open filter excludes unmapped cards');
    await click('[data-schedule="'+card.id+'"]');
    const write=page.waitForRequest(r=>r.method()==='PUT' && r.url().endsWith('/schedule'));
    await click('#saveSchedule');
    check((await write).postDataJSON().board_id===a.id,'schedule update uses the card’s own board');
    await $('#schedule').waitFor({state:'hidden'});
    await loaded('#completed','3');
    const download=page.waitForEvent('download');
    await click('#export');
    const exported=await download, csv=await fs.readFile(await exported.path(),'utf8');
    check(exported.suggestedFilename().startsWith('analytics-board-all-'),'workspace file');
    check(csv.includes("'"+b.title) && csv.includes(a.title),'CSV escapes formula and includes own boards');
    check(!csv.includes('=Budget-'+(en?'ru':'en')),'CSV excludes unrelated account');
    check(csv.trim().split('\r\n').length===11,'CSV has header, seven days, three board totals');
    const link = row.getByRole('link');
    if(touch) await link.tap(); else await link.click();
    await loaded('#boardTitle',b.title);
    check(await $('#doneList').inputValue()===String(custom.id),'single board retains selected completion');
    check(await $('#daily tbody tr').count()===7,'drilldown preserves dates');
    check(await $('#created').textContent()==='1','single board totals');
    check(await $('#breakdown').isHidden(),'single board UI');
    await click('#doneListPopup');
    await click('#popupChoice [role="option"]:first-child');
    await loaded('#completed','–');
    await page.reload({waitUntil:'domcontentloaded'});
    await loaded('#completed','–');
    check(await $('#doneList').inputValue()==='0','cleared completion survives drilldown reload');
    await click('#doneListPopup');
    await click('#popupChoice [role="option"]:nth-child(2)');
    await loaded('#completed','1');
    await capture('single');
    await click('#allLink');
    await loaded('#completed','3');
    check(await $('#daily tbody tr').count()===7,'back to workspace with dates');
    await click('#column-'+b.id+'Popup');
    await click('#popupChoice [role="option"]:first-child');
    await loaded('#completed','2');
    check(await row.locator('select').inputValue()==='0','clear completion');
    check(!errors.length,'page errors: '+errors.join(', '));
  } catch(e) {
    await capture('failure');
    throw e;
  } finally { await page.close(); }
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try {
    await test(browser,'ru',1366);
    await test(browser,'en',390);
    console.log('PASS:',count,'workspace analytics checks');
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
