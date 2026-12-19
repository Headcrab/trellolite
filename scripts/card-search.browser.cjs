// Invoked by TestCardSearchPreview with a per-run loopback server and disposable session.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
(async()=>{
  const base = new URL(process.env.TL_PREVIEW_URL);
  assert.equal(base.hostname,'127.0.0.1');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined, headless:true, args:['--no-sandbox','--disable-dev-shm-usage']});
  try{
    const context = await browser.newContext({locale:'en',baseURL:base.href});
    await context.addCookies([{name:process.env.TL_PREVIEW_COOKIE,value:process.env.TL_PREVIEW_SESSION,url:base.href}]);
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors=[],terms=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{ const u=new URL(r.url()); if(u.pathname==='/api/card-search') terms.push(u.searchParams.get('q')); });
    // Delay only the delivery of a real response to the controller. Browsers
    // may already have resolved fetch when a later input calls abort().
    await page.addInitScript(()=>{
      const original=window.fetch;
      window.fetch=async function(resource,options){
        const res=await original(resource,options);
        if(typeof resource==='string' && resource.startsWith('/api/card-search?') && new URL(resource,location.origin).searchParams.get('q')==='Visible group'){
          const data=await res.json();
          await new Promise(resolve=>{window.releaseOldSearch=resolve});
          return new Response(JSON.stringify(data),{status:200});
        }
        return res;
      };
    });
    await page.goto('/');
    const q=page.getByRole('combobox',{name:'Search boards and cards'});
    const results=page.locator('#cardSuggestions [role=option]');
    const until=(fn,arg)=>page.waitForFunction(fn,arg);
    await page.locator('.card').first().waitFor();
    await q.fill('N');await q.fill('Ne');await q.fill('Needle');
    await until(()=>document.querySelectorAll('#cardSuggestions li').length===4);
    assert.deepEqual(terms,['Needle']);
    assert.equal(await q.getAttribute('aria-expanded'),'true');
    assert.match(await results.allTextContents().then(v=>v.join('\n')),/Comment: needle in comment/);
    await q.press('ArrowDown');
    assert.equal(await q.getAttribute('aria-activedescendant'),await results.nth(0).getAttribute('id'));
    assert.equal(await results.nth(0).getAttribute('aria-selected'),'true');
    await q.press('ArrowUp');
    assert.equal(await results.nth(3).getAttribute('aria-selected'),'true');
    await q.press('Escape');
    assert.equal(await q.inputValue(),'');assert.equal(await q.getAttribute('aria-expanded'),'false');
    await q.fill('Visible group');
    await until(()=>typeof window.releaseOldSearch==='function');
    await q.fill('in comment');
    await until(()=>document.querySelector('#cardSuggestions')?.textContent.includes('Visible project'));
    await page.evaluate(()=>window.releaseOldSearch());
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await results.count(),1);assert.match(await results.first().innerText(),/Visible project/);
    await q.fill('My board');
    await until(()=>document.getElementById('cardSearchStatus').textContent==='No matching cards');
    await q.press('Enter');
    assert.equal(await page.locator(':focus').textContent(),'My board');
    await q.fill('hiddenphrase');
    await until(()=>document.getElementById('cardSearchStatus').textContent==='No matching cards');
    assert.equal(await results.count(),0);
    await q.press('Enter');
    const notice=page.locator('#cardRefError');
    await notice.waitFor();assert.equal(await notice.textContent(),'No matching cards');
    await notice.waitFor({state:'hidden',timeout:6500});
    await q.fill('Needle title');
    await results.first().waitFor();await q.press('ArrowDown');await q.press('Enter');
    await page.locator('#dlgCardView[open]').waitFor();
    assert.equal(await page.locator('#dlgCardViewHeading').textContent(),'Needle title');
    assert.equal(new URL(page.url()).searchParams.get('card'),process.env.TL_PREVIEW_CODE);
    await page.locator('#btnCloseCardView').click();
    await page.setViewportSize({width:390,height:844});
    await q.fill('archiveneedle');await results.first().waitFor();
    assert.match(await results.first().innerText(),/Archived/);await results.first().click();
    await page.waitForURL('**/web/archive.html?**');
    assert.equal(new URL(page.url()).searchParams.get('card'),process.env.TL_PREVIEW_ARCHIVE);
    await page.goto('/?card=ZZ-99999999');
    await notice.waitFor();assert.notEqual(await notice.textContent(),'');
    await notice.waitFor({state:'hidden',timeout:6500});
    assert.deepEqual(errors,[]);
    console.log('PASS: debounce, literal comment preview, keyboard wrap & focus, stale response race, empty/denied, timed errors, board fallback, open card, mobile archive link, failed deep link');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
