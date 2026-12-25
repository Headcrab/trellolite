// Real browser, HTTP SSE and isolated PostgreSQL launched by TestCardPriorities.
// Static screenshots are optional; no real workspace, user data or network.
const {chromium}=require('playwright'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'), path=require('node:path');
(async()=>{
 let data='';for await(const chunk of process.stdin)data+=chunk;
 const f=JSON.parse(data), origin=new URL(f.url).origin;assert.equal(new URL(origin).hostname,'127.0.0.1');
 const b=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox']});const errors=[];
 async function open(token,width,locale){
   const ctx=await b.newContext({viewport:{width,height:width<500?812:900},hasTouch:width<500,isMobile:width<500,locale,colorScheme:locale==='ru'?'dark':'light',baseURL:f.url,reducedMotion:'reduce'});
   await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
   await ctx.addCookies([{name:f.cookie,value:token,url:f.url}]);
   await ctx.addInitScript(lang=>localStorage.setItem('lang',lang),locale);
   const page=await ctx.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(String(e)));
   await page.goto('/?board='+f.board);await page.locator('.card[data-id="'+f.legacy+'"]').waitFor({state:'attached'});
   await page.waitForFunction(()=>typeof sse!=='undefined' && sse?.readyState===1);
   await page.evaluate(locale=>i18n.setLang(locale),locale);
   return {ctx,page};
 }
 const badge=(p,id,n)=>p.locator('.card[data-id="'+id+'"] > .task-meta > .priority-badge[data-priority="'+n+'"]');
 const selectMode=async(p,mode)=>{await p.locator('.btn-list-menu').first().click();await p.locator('.ctx-menu [data-sort-mode="'+mode+'"]').click();};
 const order=async(p,ids)=>p.waitForFunction(ids=>JSON.stringify([...document.querySelectorAll('.list .cards > .card')].map(c=>+c.dataset.id))===JSON.stringify(ids),ids);
 const snap=async(p,name)=>{const dir=process.env.TRELLOLITE_PRIORITY_SCREENSHOTS;if(dir){await fs.mkdir(dir,{recursive:true});await p.screenshot({path:path.join(dir,name+'.png')});}};
 try{
 const {page:a}=await open(f.owner,1280,'en'),{ctx:bc,page:m}=await open(f.second,390,'ru');
 const field=a.locator('#cardPriority');
 await a.locator('.btn-add-card').first().click();assert.equal(await field.inputValue(),'0');assert.equal(await field.locator('option').count(),5);
 assert.equal(await a.locator('#dlgCard').getByLabel('Task priority',{exact:true}).inputValue(),'0');
 await a.locator('#cardTitle').fill('QA attached urgent');await field.selectOption('4');
 await a.locator('#newCardFile').setInputFiles({name:'note.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')});
 await a.locator('#formCard button[type=submit]').click();await a.locator('#dlgCard').waitFor({state:'hidden'});
 const created=a.locator('.card').filter({has:a.locator('.title',{hasText:'QA attached urgent'})});await created.waitFor();
 const id=Number(await created.getAttribute('data-id'));assert.equal(await badge(a,id,4).textContent(),'Critical');
 console.log('PASS attached create, English priority badge');await badge(m,id,4).waitFor();assert.equal(await badge(m,id,4).textContent(),'Критический');
 const manual=await a.locator('.list .cards > .card').evaluateAll(nodes=>nodes.map(n=>+n.dataset.id));
 await selectMode(a,'priority');await order(a,[id,f.normal,f.low,f.legacy]);await a.reload();await order(a,[id,f.normal,f.low,f.legacy]);
 await snap(a,'priority-ordered-desktop');console.log('PASS descending order survives reload');
 // Second client changes only priority using native touch UI; existing edits and icon unchanged.
 await m.locator('.card[data-id="'+f.legacy+'"] > .btn-card-menu').tap();await m.getByRole('menuitem',{name:'Открыть карточку',exact:true}).tap();await m.locator('#dlgCardView[open]').waitFor();
 const edit=m.locator('#dlgCardView').getByLabel('Приоритет задачи',{exact:true});assert.equal(await edit.inputValue(),'0');await edit.selectOption('4');
 await snap(m,'priority-edit-mobile');await m.locator('#btnSaveCardView').click();await m.locator('#dlgCardView').waitFor({state:'hidden'});
 await badge(a,f.legacy,4).waitFor();await order(a,[f.legacy,id,f.normal,f.low]);
 assert.equal(await a.locator('.card[data-id="'+f.legacy+'"] > .card-dot .object-glyph').getAttribute('data-icon'),'star');
 console.log('PASS mobile edit, icon preserved, equal-priority order after SSE');await selectMode(a,'manual');await order(a,manual);
 await m.reload();await badge(m,f.legacy,4).waitFor();
 await m.locator('.btn-list-menu').first().click();assert.equal(await m.locator('[data-sort-mode=manual]').getAttribute('aria-checked'),'true');await m.locator('[data-sort-mode=priority]').tap();await order(m,[f.legacy,id,f.normal,f.low]);
 // Simulate a dropped connection. Page resume must retrieve a change made while offline.
 await bc.setOffline(true);
 await a.locator('.card[data-id="'+id+'"] > .title').press('Enter');await a.locator('#cvPriority').selectOption('3');await a.locator('#btnSaveCardView').click();await badge(a,id,3).waitFor();
 await bc.setOffline(false);await m.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));await badge(m,id,3).waitFor();await order(m,[f.legacy,id,f.normal,f.low]);
 console.log('PASS recovered after offline/resume');
 // Duplication must copy priority without editing the original.
 await a.locator('.card[data-id="'+id+'"] > .btn-card-menu').click();
 await a.locator('.ctx-menu [role=menuitem]').filter({hasText:/duplicat/i}).first().click();
 await a.waitForFunction(()=>[...document.querySelectorAll('.card .priority-badge[data-priority="3"]')].length===2);
 // Explicit reset, then reopen and verify persistence; an unset card has no badge.
 await a.locator('.card[data-id="'+id+'"] > .title').press('Enter');await a.locator('#cvPriority').selectOption('0');await a.locator('#btnSaveCardView').click();
 await a.reload();await a.locator('.card[data-id="'+id+'"] > .title').press('Enter');assert.equal(await a.locator('#cvPriority').inputValue(),'0');
 assert.deepEqual(errors,[]);console.log('PASS: desktop EN/mobile RU (390px touch), real priority-bearing attachment create, edit/clear, duplicate, stable sort and restored manual order, SSE across two clients, resume and reload.');
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exit(1)});
