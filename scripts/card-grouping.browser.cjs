// Authenticated, disposable local fixture only. Seed ru1280/en320@example.invalid.
const {chromium}=require('playwright'), assert=require('node:assert/strict');
const baseURL=process.env.TL_GROUPING_FIXTURE || 'http://127.0.0.1:18444';
assert.equal(new URL(baseURL).hostname,'127.0.0.1');
assert.ok(process.env.TL_FIXTURE_PASSWORD);
async function run(browser,touch){
  const user=touch?'en320':'ru1280';
  const ctx=await browser.newContext({baseURL,viewport:{width:touch?320:1280,height:800},
    locale:touch?'en':'ru',hasTouch:touch,isMobile:touch,reducedMotion:'reduce'});
  const p=await ctx.newPage(),s=await ctx.newPage(),errors=[],writes=[];
  for(const page of [p,s]){
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(!['GET','HEAD','OPTIONS'].includes(r.method()))writes.push([r.method(),new URL(r.url()).pathname]);});
  }
  const api=async(method,path,data)=>{const r=await ctx.request.fetch('/api/'+path,{method,data});assert.ok(r.ok(),method+' '+path+' '+r.status());return r.status()===204?null:r.json()};
  const post=(path,data)=>api('POST',path,data);
  try {
    await post('auth/login',{email:user+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    const board=(await post('boards',{title:'Card grouping fixture'})).id;
    const list=(await post('boards/'+board+'/lists',{title:'Work'})).id;
    const other=(await post('boards/'+board+'/lists',{title:'Review'})).id;
    const add=(title,parent_id)=>post('lists/'+list+'/cards',{title,parent_id});
    const root=await add('Root'), child=await add('Child',root.id),leaf=await add('Leaf',child.id),loose=await add('Loose');
    const all=async()=>(await api('GET','boards/'+board+'/full')).cards;
    const snapshot=async()=>Object.values(await all()).flat().filter(Boolean).map(c=>[c.id,c.list_id,c.parent_id||0,c.pos,c.title]).sort((a,b)=>a[0]-b[0]);
    const before=await snapshot();
    const col='.cards[data-list-id="'+list+'"]',card=id=>'.card[data-id="'+id+'"]';
    const tap=async l=>touch?l.tap():l.click();
    const checkFlat=async()=>{await p.waitForFunction(([sel,n])=>document.querySelectorAll(sel+' > .card').length===n,[col,4]);assert.equal(await p.locator(col+' .children, '+col+' .btn-collapse').count(),0);};
    const grouped=()=>p.locator(card(child.id)+' > .children > '+card(leaf.id)).waitFor({state:'attached'});
    const pref=s.locator('#cardGrouping');
    await p.goto('/?board='+board,{waitUntil:'domcontentloaded'});
    await s.goto('/web/interface.html?board='+board,{waitUntil:'domcontentloaded'});await s.locator('#settingsContent').waitFor();
    await checkFlat();assert.equal(await pref.isChecked(),false);
    await tap(pref);await grouped();assert.equal(await pref.isChecked(),true);
    await tap(p.locator(card(root.id)+' > .btn-collapse'));
    await p.locator(card(child.id)).waitFor();
    await tap(p.locator(card(child.id)+' > .btn-collapse'));await p.locator(card(leaf.id)).waitFor();
    await p.reload({waitUntil:'domcontentloaded'});await p.locator(card(leaf.id)).waitFor();
    await tap(pref);await checkFlat();await p.reload({waitUntil:'domcontentloaded'});await checkFlat();
    assert.deepEqual(await snapshot(),before,'toggle/reload must not change links, positions or lists');
    assert.deepEqual(writes,[],'toggle must not write board data');
    // Reorder a hidden child by dropping onto the centre of a different card. Never nest it or detach it.
    const src=p.locator(card(child.id)+(touch?' > .card-dot':' > .title')),dst=p.locator(card(loose.id));
    const box=await src.boundingBox(),dest=await dst.boundingBox();assert.ok(box&&dest);
    const a={x:box.x+box.width/2,y:box.y+box.height/2},b={x:dest.x+dest.width/2,y:dest.y+dest.height*.55};
    const moved=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/cards/'+child.id+'/move')&&r.ok());
    if(touch){
      const cdp=await ctx.newCDPSession(p);const send=(type,q)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:q?[q]:[]});
      await send('touchStart',a);await send('touchMove',{x:a.x+15,y:a.y});await p.locator('#lists.card-dragging').waitFor();
      await send('touchMove',b);await send('touchMove',{x:b.x+1,y:b.y});await send('touchEnd');await cdp.detach();
    }else{
      await p.mouse.move(a.x,a.y);await p.mouse.down();await p.mouse.move(a.x+15,a.y,{steps:4});await p.locator('#lists.card-dragging').waitFor();
      await p.mouse.move(b.x,b.y,{steps:10});await p.mouse.move(b.x+1,b.y);await p.mouse.up();
    }
    await moved;assert.deepEqual(writes,[['POST','/api/cards/'+child.id+'/move']]);await checkFlat();
    const after=(await all())[list];assert.equal(after.find(c=>c.id===child.id).parent_id,root.id);
    assert.equal(after.find(c=>c.id===leaf.id).parent_id,child.id);
    assert.notDeepEqual(after.map(c=>c.id),[root.id,child.id,leaf.id,loose.id]);
    // Edit a previously nested card while flat. Restore grouping and its remembered expand state.
    await p.locator(card(leaf.id)+' > .title').focus();await p.keyboard.press('Enter');
    await tap(p.locator('#btnEditCardTitle'));await p.locator('#cvTitle').fill('Edited leaf');
    await tap(p.locator('#btnSaveCardView'));await p.waitForFunction(([id])=>document.querySelector('.card[data-id="'+id+'"] > .title')?.textContent==='Edited leaf',[leaf.id]);
    await tap(pref);await grouped();await p.reload({waitUntil:'domcontentloaded'});await p.locator(card(leaf.id)).waitFor();
    assert.equal((await all())[list].find(c=>c.id===leaf.id).title,'Edited leaf');
    await api('POST','cards/'+root.id+'/move',{target_list_id:other,new_index:0});
    await p.reload({waitUntil:'domcontentloaded'});await grouped();
    assert.equal((await all())[other].length,3);
    const peer=touch?'ru1280':'en320';
    await post('auth/login',{email:peer+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    await s.reload({waitUntil:'domcontentloaded'});await s.locator('#settingsContent').waitFor();assert.equal(await pref.isChecked(),false);
    assert.deepEqual(errors,[]);console.log('PASS',user,'flat default, nested toggle, reload, no board writes, reorder, edit, subtree transfer, account isolation');
  } finally {await ctx.close();}
}
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
try{for(const touch of [false,true]) await run(b,touch);}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
