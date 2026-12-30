// Invoked only by the isolated PostgreSQL fixture.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
const [base,board,card,archive]=process.argv.slice(2);
assert.equal(new URL(base).hostname,'127.0.0.1');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BIN||'/usr/bin/chromium',args:['--no-sandbox']});
 try{
  for(const [lang,width] of [['ru',1280],['en',390]]){
   const page=await browser.newPage({viewport:{width,height:850},locale:lang,timezoneId:'Asia/Almaty',acceptDownloads:true});
   await page.addInitScript(l=>localStorage.setItem('lang',l),lang);
   await page.context().addCookies([{url:base,name:'trellolite_sess',value:process.env.TL_JOURNAL_FIXTURE_SESSION}]);
   page.setDefaultTimeout(9000);const errors=[],posts=[];page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.status()>=400)console.error('response',r.status(),new URL(r.url()).pathname)});page.on('request',r=>{if(r.method()==='POST')posts.push(r.url())});
   await page.goto(base+'/?board='+board);
   const link=page.locator('#btnWorkJournal');await link.waitFor({state:'visible'});await page.waitForFunction(()=>document.querySelector('#btnWorkJournal').href.includes('work-journal.html?board='));
   await link.click();try{await page.locator('#journalWorkspace').waitFor({state:'visible',timeout:8000});}catch(e){console.error('journal status',await page.locator('#journalStatus').textContent(),'JS',errors,'URL',page.url());throw e}
   assert.equal(await page.locator('#journalExport').isDisabled(),true);
   await page.locator('#journalCards input[data-card-id="'+card+'"]').check();
   await page.locator('#journalSearch').fill('Archived fixture');
   assert.equal(await page.locator('#journalRows article').count(),1);
   await page.locator('#journalSelect').click();
   assert.equal(await page.locator('#journalRows article').count(),2);
   assert.equal(await page.locator('#journalRows input[type=date]').first().inputValue(),'');
   await page.locator('#journalRows input[type=date]').first().fill('2026-12-30');
   await page.locator('#journalRows article').first().locator('label').nth(2).locator('input').fill('=1+2');
   await page.locator('#journalRows textarea').first().fill('Synthetic journal\nSecond line');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'no horizontal overflow');
   const resp=page.waitForResponse(r=>r.url().endsWith('/work-journal')&&r.request().method()==='POST');
   const download=page.waitForEvent('download');
   await page.locator('#journalExport').click();
   const r=await resp;assert.equal(r.status(),200);let rows=r.request().postDataJSON().rows;
   assert.deepEqual(rows.map(x=>String(x.card_id)),[card,archive]);assert.equal(rows[0].applicant,'=1+2');assert.equal(rows[0].date,'2026-12-30');
   const file=await download;const path=await file.path();const data=await fs.readFile(path);assert.equal(data.subarray(0,2).toString(),'PK');assert.ok(data.length>1000);
   if(process.env.TL_JOURNAL_DOWNLOAD_DIR)await file.saveAs(process.env.TL_JOURNAL_DOWNLOAD_DIR+'/journal-'+lang+'.xlsx');
   assert.equal(posts.length,1,'only export POST, no card mutation');assert.deepEqual(errors,[]);
   if(process.env.TL_JOURNAL_DOWNLOAD_DIR)await page.screenshot({path:process.env.TL_JOURNAL_DOWNLOAD_DIR+'/journal-'+lang+'.png',fullPage:true});
   await page.locator('#journalClear').click();assert.equal(await page.locator('#journalExport').isDisabled(),true);
   await page.close();console.log(lang,width,'board link, filter, selection, edit, XLSX download, no mutations/overflow PASS');
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
