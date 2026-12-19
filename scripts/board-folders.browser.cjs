// Run on a disposable local PostgreSQL/application fixture only (not production).
// Fixture users ru1280 / en320 @example.invalid; optional baseline serves previous UI.
const assert=require('node:assert/strict'),{chromium}=require('playwright');
const baseURL=process.env.TL_FOLDER_FIXTURE||'http://127.0.0.1:18339';
const before=process.env.TL_FOLDER_BASELINE;
for(const u of [baseURL,before].filter(Boolean))assert.equal(new URL(u).hostname,'127.0.0.1');
const password=process.env.TL_FIXTURE_PASSWORD;
assert.ok(password,'set TL_FIXTURE_PASSWORD for a disposable test database');
async function gesture(page,source,dest,touch){
  const point=async loc=>{const b=await loc.boundingBox();assert.ok(b);return {x:b.x+b.width/2,y:b.y+b.height/2};};
  const a=await point(source),b=await point(dest);
  if(touch){
    const s=await page.context().newCDPSession(page);
    await s.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[a]});
    for(let i=1;i<=7;i++)await s.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:a.x+(b.x-a.x)*i/7,y:a.y+(b.y-a.y)*i/7}]});
    await s.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await s.detach();
  }else{
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:12});await page.mouse.up();
  }
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox'],headless:true});
 try{
   if(before){const baseline=await browser.newPage();await baseline.goto(before);assert.equal(await baseline.locator('#btnBoardFolders').count(),0);await baseline.close();console.log('Baseline: dedicated grouping UI absent');}
   let otherBoard;
   for(const touch of [false,true]){
     const user=touch?'en320':'ru1280',ctx=await browser.newContext({baseURL,viewport:{width:touch?320:1280,height:touch?700:900},isMobile:touch,hasTouch:touch});
     const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(5500);
     page.on('pageerror',e=>errors.push(e.message));
     const get=async path=>(await page.request.get(path)).json();
     const post=(path,data)=>page.request.post(path,{data});
     assert.equal((await page.request.get('/api/me/board-folders')).status(),401);
     assert.ok((await post('/api/auth/login',{email:user+'@example.invalid',password})).ok());
     const ids=[];
     for(const name of ['A','B','C']){
       const b=await post('/api/boards',{title:'Folder test '+name});assert.ok(b.ok());ids.push((await b.json()).id);
     }
     const [a,b,c]=ids,row=id=>page.locator('#boards .board-item[data-id="'+id+'"]');
     const folders='/api/me/board-folders', title=touch?'Touch folder':'Рабочие <планы>';
     // Invalid pair must fail atomically even when the first element is accessible.
     assert.equal((await post(folders,{board_ids:[a,999999],name:'no'})).status(),403);
     assert.equal((await post(folders,{board_ids:[a,a],name:'no'})).status(),400);
     assert.equal((await post(folders,{board_ids:[a],name:'Ф'.repeat(81)})).status(),400);
     if(otherBoard)assert.equal((await post(folders,{board_ids:[otherBoard],name:'no'})).status(),403);
     assert.deepEqual(await get(folders),{});
     await page.goto('/?board='+a);await row(a).waitFor({state:'attached'});
     async function sidebar(){if(!await page.locator('#boardNav').isVisible())await page.locator('#btnSidebarToggle').click();}
     await sidebar();
     const btn=page.locator('#btnBoardFolders');await btn.click();
     const h=id=>row(id).locator('.folder-handle');
     await h(a).waitFor();
     const group=(name)=>page.locator('#boards .folder-heading').filter({hasText:name});
     const source=()=>touch?h(a):row(a).locator('.t');
     const doDrop=()=>gesture(page,source(),row(b).locator('.t'),touch);
     await doDrop();await page.locator('#dlgInput[open]').waitFor();
     await page.locator('#dlgInput button[value="cancel"]').click();assert.deepEqual(await get(folders),{});
     await doDrop();await page.locator('#inputValue').fill(title);await page.locator('#dlgInput button[value="ok"]').click();
     await group(title).waitFor();assert.deepEqual(await get(folders),{[a]:title,[b]:title});
     // Add third board to an existing folder directly; no naming prompt.
     await gesture(page,h(c),group(title),touch);
     await page.waitForFunction(id=>document.querySelector('#boards .folder-heading')?.nextElementSibling?.parentNode.querySelector('[data-id="'+id+'"] .folder-handle')===document.activeElement,c);
     assert.deepEqual(await get(folders),{[a]:title,[b]:title,[c]:title});
     await page.reload();await sidebar();await group(title).waitFor();assert.equal(await btn.getAttribute('aria-pressed'),'true');
     // Non-drag keyboard equivalent can move it back, including on a touch-sized viewport.
     await h(c).press('Enter');await page.locator('#dlgSelect[open]').waitFor();
     await page.locator('#selectControl').selectOption('out',{force:true});await page.locator('#dlgSelect button[value="ok"]').click();
     await page.waitForFunction(id=>document.activeElement?.closest('[data-id]')?.dataset.id===String(id),c);
     assert.deepEqual(await get(folders),{[a]:title,[b]:title});
     await page.locator('#q').fill('Folder test B');await row(a).waitFor({state:'detached'});await group(title).waitFor();
     await page.locator('#q').fill('');await h(a).waitFor();
     await btn.click();await h(a).waitFor({state:'detached'});assert.ok(await row(a).evaluate(n=>n.classList.contains('can-reorder')));
     assert.equal(await btn.getAttribute('aria-pressed'),'false');assert.deepEqual(await get(folders),{[a]:title,[b]:title});
     assert.deepEqual(errors,[]);await ctx.close();otherBoard=a;
     console.log(user+': drag, cancellation, named pair, add, keyboard remove, reload, filter, ordinary reorder and ACL/atomic checks passed');
   }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
