const assert = require('node:assert/strict');
const { chromium } = require('playwright');
(async () => {
 const [origin, code]=process.argv.slice(2);
 assert.equal(new URL(origin).hostname,'127.0.0.1');
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
   const ctx=await browser.newContext({locale:'en',viewport:{width:390,height:844}});
   await ctx.addCookies([{name:'trellolite_sess',value:process.env.TL_REVIEW_LOCAL_TEST_SESSION,url:origin}]);
   await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
   const page=await ctx.newPage();await page.goto(origin+'/?card='+encodeURIComponent(code),{waitUntil:'domcontentloaded'});
   const dialog=page.locator('#dlgCardView');await dialog.waitFor();
   const button=dialog.locator('#requestCardReview');await button.waitFor();
   assert.equal(await dialog.locator('#cardCreator').textContent(),'Author');
   assert.ok(await button.getAttribute('type')==='button');
   await button.focus();await page.keyboard.press('Enter');
   await page.waitForFunction(()=>document.querySelector('#reviewStatus').textContent.includes('Author'));
   assert.equal(await button.isVisible(),false);
   assert.equal(await dialog.locator('#cvAssigneeValue').textContent(),'Worker');
   await dialog.locator('#btnCloseCardView').click();
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('.task-meta')).some(e=>e.textContent.includes('Author')&&e.textContent.includes('Worker')));
   await page.reload({waitUntil:'domcontentloaded'});console.log('PASS real card: creator, keyboard handoff, reviewer badge, assignee preserved');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
