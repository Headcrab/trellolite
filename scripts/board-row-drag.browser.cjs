// Disposable, locally seeded Go/PostgreSQL fixture only. Real mouse / CDP touch.
const assert=require('node:assert/strict'),{chromium}=require('playwright');
const baseURL=process.env.TL_FOLDER_FIXTURE||'http://127.0.0.1:18327';
assert.equal(new URL(baseURL).hostname,'127.0.0.1');
const password=process.env.TL_FIXTURE_PASSWORD;assert.ok(password);
const post=async(ctx,path,data)=>{const r=await ctx.request.post('/api/'+path,{data});assert.ok(r.ok(),path+': '+r.status());return r.status()===204?null:r.json();};
async function gesture(p,from,to,frac,touch,cancel=false){
  const a=await from.boundingBox(),b=await to.boundingBox(),x=a.x+a.width*.6,y=a.y+a.height*.5,X=b.x+b.width*.5,Y=b.y+b.height*frac;
  if(!touch){await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(X,Y,{steps:12});if(cancel)await p.keyboard.press('Escape');await p.mouse.up();return;}
  const s=await p.context().newCDPSession(p),dispatch=(type,x,y)=>s.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y}]});
  await dispatch('touchStart',x,y);await p.waitForTimeout(230);
  for(let i=1;i<=8;i++)await dispatch('touchMove',x+(X-x)*i/8,y+(Y-y)*i/8);
  await dispatch(cancel?'touchCancel':'touchEnd');await s.detach();
}
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox']});
try{for(const touch of [false,true]){
  const user=touch?'ru390':'en960',other=touch?'en320':'ru1280';
  const ctx=await browser.newContext({baseURL,viewport:{width:touch?390:1280,height:840},isMobile:touch,hasTouch:touch}), peer=await browser.newContext({baseURL});
  await post(ctx,'auth/login',{email:user+'@example.invalid',password});await post(peer,'auth/login',{email:other+'@example.invalid',password});
  const u=await (await ctx.request.get('/api/auth/me')).json();
  const a=(await post(ctx,'boards',{title:'Selected '+user})).id,b=(await post(ctx,'boards',{title:'Inactive '+user})).id;
  const c=(await post(peer,'boards',{title:'Shared '+other})).id,g=(await post(peer,'groups',{name:'Test share '+user})).id;
  await post(peer,'groups/'+g+'/users',{user_id:u.id??u.user?.id});await post(peer,'boards/'+c+'/groups',{group_id:g});
  const page=await ctx.newPage();page.setDefaultTimeout(3500);const writes=[];
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname)});
  const row=i=>page.locator('#boards .board-item[data-id="'+i+'"]'),part=(i,cls='.t')=>row(i).locator(cls);
  const show=async()=>{if(!await page.locator('#boardNav').isVisible())await page.locator('#btnSidebarToggle').click()};
  await page.goto('/?board='+a);await show();await part(c).waitFor();
  const wait=async(expected)=>{await page.waitForFunction(v=>JSON.stringify([...document.querySelectorAll('#boards .board-item')].map(x=>+x.dataset.id).filter(id=>v.includes(id)))===JSON.stringify(v),expected);await page.waitForFunction(title=>document.querySelector('#boardTitle').textContent===title,'Selected '+user);};
    await gesture(page,part(b),row(a),.15,touch);await wait([b,a,c]);await page.reload();await show();await wait([b,a,c]);
    console.log('PASS inactive owned board, flat list',user);
    await gesture(page,part(c),row(b),.15,touch);await wait([c,b,a]);await page.reload();await show();await wait([c,b,a]);
    assert.ok(!writes.includes('/api/boards/'+c+'/move'));assert.equal((await ctx.request.post('/api/boards/'+c+'/move',{data:{anchor_id:b}})).status(),403);
    console.log('PASS inactive shared board, personal order, owner ACL',user);
  await post(ctx,'me/board-folders',{board_ids:[b,c],name:'Pair'});
  const toggleFolders=async()=>{
    if(touch)await page.locator('#mobileSidebarActions summary').tap();
    await page.locator('#btnBoardFolders').click();
    if(touch)await page.locator('#mobileSidebarActions summary').tap();
  };
  await toggleFolders();await page.locator('.folder-heading[data-folder="Pair"]').waitFor();
  const members=()=>page.locator('#boards .board-item').evaluateAll((xs,ids)=>xs.map(x=>+x.dataset.id).filter(x=>ids.includes(x)),[b,c]);
  const [top,bottom]=await members();await gesture(page,part(bottom),row(top),.12,touch);
  await page.waitForFunction(([x,y])=>document.querySelector('#boards [data-id="'+x+'"]').nextElementSibling===document.querySelector('#boards [data-id="'+y+'"]'),[bottom,top]);
  await page.reload();await show();await page.locator('.folder-heading[data-folder="Pair"]').waitFor();assert.deepEqual(await members(),[bottom,top]);
  await page.waitForFunction(title=>document.querySelector('#boardTitle').textContent===title,'Selected '+user);
  await part(bottom).press('Alt+ArrowDown');assert.deepEqual(await members(),[top,bottom]);
  await part(bottom).press('Alt+ArrowUp');assert.deepEqual(await members(),[bottom,top]);
  const loose=page.locator('#boards .folder-heading[data-folder=""]');
  await gesture(page,part(c,'.ico'),loose,.5,touch,true);
  const getFolders=async()=> (await ctx.request.get('/api/me/board-folders')).json();
  assert.deepEqual(await getFolders(),{[b]:'Pair',[c]:'Pair'});
  await gesture(page,part(c,'.ico'),loose,.5,touch);await page.waitForFunction(id=>document.activeElement?.closest('[data-id]')?.dataset.id===String(id),c);
  assert.deepEqual(await getFolders(),{[b]:'Pair'});await page.waitForFunction(title=>document.querySelector('#boardTitle').textContent===title,'Selected '+user);
  // Shared-board reordering is local presentation only; hiding a board
  // during search must not drop it from saved order when the filter clears.
  await toggleFolders();await wait([c,b,a]);
  await page.locator('#q').fill(user);await row(c).waitFor({state:'detached'});
  await page.locator('#q').fill('');await wait([c,b,a]);
  const serverOrder=await (await ctx.request.get('/api/boards?scope=all')).json();
  assert.deepEqual(serverOrder.map(x=>x.id).filter(x=>[a,b,c].includes(x)),[b,a,c]);
  const acl=await (await peer.request.get('/api/boards/'+c+'/groups')).json();assert.ok(JSON.stringify(acl).includes('Test share '+user)); await ctx.close();await peer.close();console.log('PASS named folder, cancel, move out, reload and selection',user);
}}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1;});
