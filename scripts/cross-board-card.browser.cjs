// Run with TRELLOLITE_MOVE_BROWSER=1 go test -v ./server -run '^TestBoardContracts$'
// and TRELLOLITE_TEST_PORT pointing to a throwaway PostgreSQL cluster.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
(async () => {
  const [origin,...args] = process.argv.slice(2);
  assert.equal(new URL(origin).hostname,'127.0.0.1');
  const [src,dst,to,srcOnly,both] = args.map(Number);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const ctx = await browser.newContext({baseURL:origin,locale:'en',viewport:{width:1280,height:850}});
    await ctx.addCookies([{name:'trellolite_sess',value:process.env.TL_MOVE_FIXTURE_SESSION,url:origin}]);
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    let page = await ctx.newPage();
    const observer = await ctx.newPage();
    ctx.setDefaultTimeout(5000);
    const errors=[], writes=[];
    const observe=p=>{
      p.on('pageerror',e=>errors.push(e.message));
      p.on('request',r=>{if(r.method()==='POST' && /\/move$/.test(r.url())) writes.push(r.postDataJSON());});
    };
    observe(page);
    const req = async(method,path,data) => {
      const res=await ctx.request.fetch('/api/'+path,{method,data});
      assert.ok(res.ok(),method+' '+path+': '+await res.text());
      return res.json();
    };
    const post=(p,d)=>req('POST',p,d), get=p=>req('GET',p);
    const all=b=>get('boards/'+b+'/full'), add=(l,d)=>post('lists/'+l+'/cards',d);
    const {id:from}=await post('boards/'+src+'/lists',{title:'Browser fixture source'});
    const root=await add(from,{title:'Keep this card',description:'Fixture description',assignee_id:both,due_at:'2027-03-02T09:00:00Z'});
    const child=await add(from,{title:'Nested task',parent_id:root.id});
    const empty=await post('boards',{title:'No columns'});
    const extra=await post('boards/'+dst+'/lists',{title:'Second target'});
    const comment=await post('cards/'+root.id+'/comments',{body:'Keep this comment'});
    const attachment=await ctx.request.post('/api/cards/'+root.id+'/attachments',{multipart:{file:{name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('card attachment')}}});
    assert.ok(attachment.ok(),await attachment.text());
    const files=await get('cards/'+root.id+'/attachments');
    assert.equal(files.length,1);
    const history=()=>get('cards/'+root.id+'/history');
    const before=await history();
    const card=id=>'.card[data-id="'+id+'"]';
    const board=id=>'#boards li[data-id="'+id+'"]';
    let box=page.locator('#dlgSelect'), select=page.locator('#selectControl');
    const choose=async id=>{
      await box.waitFor();
      const name=await select.locator('option[value=\"'+id+'\"]').textContent();
      await page.locator('#selectControlPopup').click();
      await page.locator('#popupChoice').getByText(name,{exact:true}).click();
      await box.locator('button[value=ok]').click();
    };
    const cancel=async()=>{await page.keyboard.press('Escape');await box.waitFor({state:'hidden'});};
    const load=async(p,b)=>{await p.goto('/?board='+b,{waitUntil:'domcontentloaded'});await p.locator('section.list').first().waitFor();};
    await load(page,src);await load(observer,src);
    await page.locator(card(root.id)).waitFor();await observer.locator(card(root.id)).waitFor();
    const beginDrag=async()=>{
      const a=await page.locator(card(root.id)+' > .title').boundingBox();
      const x=a.x+a.width/2,y=a.y+a.height/2;
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+12,y,{steps:4});
    };
    const over=async sel=>{
      const b=await page.locator(sel).boundingBox(), x=b.x+b.width/2,y=b.y+b.height/2;
      await page.mouse.move(x,y,{steps:12});await page.mouse.move(x+1,y);
    };
    const target=async id=>{
      const actual=()=>page.locator('#boards .card-drop-target').evaluateAll(rows=>rows.map(r=>Number(r.dataset.id)));
      const expected=id?[id]:[];
      try {await page.waitForFunction(expected=>JSON.stringify([...document.querySelectorAll('#boards .card-drop-target')].map(r=>Number(r.dataset.id)))===JSON.stringify(expected),expected,{timeout:1200});}
      catch(e){assert.deepEqual(await actual(),expected,'The destination row under the pointer must be the only highlighted row');}
    };
    const rowStyle=id=>page.locator(board(id)).evaluate(el=>{
      const css=getComputedStyle(el), rect=el.getBoundingClientRect();
      return {bg:css.backgroundColor,outline:css.outlineStyle,width:css.outlineWidth,color:css.outlineColor,box:[rect.x,rect.y,rect.width,rect.height]};
    });
    const assertVisible=async (id,idle)=>{
      const highlighted=await rowStyle(id);
      assert.equal(highlighted.outline,'solid');
      assert.equal(highlighted.width,'2px');
      assert.notEqual(highlighted.bg,idle.bg);
      assert.deepEqual(highlighted.box,idle.box,'The highlight must not shift the drop target');
    };
    const idle=await rowStyle(dst);
    await beginDrag();await over(board(dst)+' .t');await target(dst);await assertVisible(dst,idle);
    // Moving between children of a row must keep its indication.
    await over(board(dst)+' .ico');await target(dst);
    await over(board(empty.id)+' .t');await target(empty.id);
    await over(board(src)+' .t');await target(0); // dropping on the source is a no-op
    await over(board(dst)+' .t');await target(dst);
    await over('.topbar .brand');await target(0);
    await over(board(dst)+' .t');await target(dst);
    await page.keyboard.press('Escape');
    await target(0);await page.mouse.up();
    assert.equal(writes.length,0);

    // Verify the same visual cue in Glass with the dark palette.
    await page.evaluate(()=>{
      localStorage.setItem('trellolite.material','glass');
      localStorage.setItem('theme','dark');
    });
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator(card(root.id)).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-material'),'glass');
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    const glassIdle=await rowStyle(dst);
    const drag=async linger=>{
      await beginDrag();await over(board(dst)+' .t');await target(dst);await assertVisible(dst,glassIdle);
      if(linger) await page.waitForTimeout(650); // exceeds the former hover-navigation delay
      if(linger && process.env.TL_MOVE_SHOTS) await page.screenshot({path:process.env.TL_MOVE_SHOTS+'/tl231-target-glass.png'});
      await target(dst);await page.mouse.up();await target(0);
    };
    await drag(true);
    try {await box.waitFor({timeout:2500});}
    catch(e){throw Error('No destination column picker after board drop. Visible board: '+await page.locator('#boardTitle').textContent()+'; move POSTs: '+writes.length+'; card in source: '+((await all(src)).cards[from] || []).some(c=>c.id===root.id));}
    assert.equal(await page.locator(board(src)).getAttribute('class').then(s=>s.includes('active')),true);
    assert.equal(await select.locator('option').count(),2);
    await cancel();assert.equal(writes.length,0);
    await drag(false);await choose(extra.id);
    await page.locator('.list[data-id="'+extra.id+'"] '+card(root.id)).waitFor();
    await observer.locator(card(root.id)).waitFor({state:'detached',timeout:4000}); // source SSE
    assert.equal(writes.length,1);assert.equal(writes[0].target_list_id,extra.id);
    assert.ok(!((await all(src)).cards[from] || []).some(c=>c.id===root.id||c.id===child.id));
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('.list[data-id="'+extra.id+'"] '+card(root.id)).waitFor();
    const moved=(await all(dst)).cards[extra.id], r=moved.find(c=>c.id===root.id);
    assert.equal(r.code,root.code);assert.equal(r.description,root.description);assert.equal(r.assignee_id,both);assert.equal(r.due_at,root.due_at);
    assert.ok(moved.some(c=>c.id===child.id && c.code===child.code && c.parent_id===root.id));
    assert.equal((await get('cards/'+r.id+'/comments'))[0].id,comment.id);
    assert.deepEqual(await get('cards/'+r.id+'/attachments'),files);
    const after=await history();
    assert.ok(after.events.some(x=>x.kind==='import' && x.from_board_id===src && x.to_board_id===dst && x.from_list_id===from && x.to_list_id===extra.id));
    assert.ok(before.events.every(old=>after.events.some(x=>x.id===old.id)));
    const ref=await get('card-refs/'+root.code);assert.equal(ref.board_id,dst);assert.equal(ref.id,r.id);
    console.log('PASS board highlight (Classic/Glass, transition, exit, Escape, drop); desktop board drop, delayed hover, cancel, source SSE, subtree, assignment, deadline, comments, attachment, history and permanent code');
    const mobile=await browser.newContext({baseURL:origin,storageState:await ctx.storageState(),locale:'en',viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
    await mobile.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    mobile.setDefaultTimeout(5000);
    page=await mobile.newPage();observe(page);box=page.locator('#dlgSelect');select=page.locator('#selectControl');
    await load(page,dst);
    const menu=async id=>{
      const button=page.locator(card(id)+' > .btn-card-menu');
      await button.scrollIntoViewIfNeeded();
      // Wait for a narrow board to finish snapping before opening its menu.
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await button.tap();
      await page.getByRole('menuitem',{name:/^(Move|Переместить)/}).tap();
    };
    await menu(root.id);await choose(empty.id);assert.equal(writes.length,1);
    await page.getByRole('status').filter({hasText:/no columns|нет колонок/i}).waitFor();
    await menu(root.id);await choose(dst);
    const sameBoardCommit=page.waitForResponse(r=>r.url().endsWith('/'+root.id+'/move'));
    await choose(to);assert.equal((await sameBoardCommit).status(),200);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('.list[data-id="'+to+'"] '+card(root.id)).waitFor({state:'attached'});
    await menu(root.id);await choose(src);await choose(from);await page.locator('.list[data-id="'+from+'"] '+card(root.id)).waitFor();
    assert.equal(writes.length,3);
    const blocked=await add(from,{title:'Conflict parent'});await add(from,{title:'Ineligible nested assignee',parent_id:blocked.id,assignee_id:srcOnly});
    await load(page,src);await menu(blocked.id);await choose(dst);
    const rejected=page.waitForResponse(r=>r.url().endsWith('/'+blocked.id+'/move'));await choose(to);assert.equal((await rejected).status(),409);
    assert.equal((await get('card-refs/'+blocked.code)).board_id,src);
    assert.ok(((await all(src)).cards[from] || []).some(c=>c.parent_id===blocked.id && c.assignee_id===srcOnly));
    assert.equal(await page.locator(board(src)).evaluate(n=>n.classList.contains('active')),true);
    assert.deepEqual(errors,[]);console.log('PASS mobile menu, empty destination, same-board move, cross-board return, ineligible assignee rollback');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
