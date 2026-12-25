// Runs against local static files and a fully intercepted fixture API; no real board data.
const {chromium}=require('playwright'), assert=require('node:assert/strict'), path=require('node:path');
async function run(browser, {width,lang,touch}){
  const page=await browser.newPage({baseURL:'https://fixture.invalid',viewport:{width,height:800},locale:lang,hasTouch:touch,isMobile:touch});
  page.setDefaultTimeout(4000);
  await page.addInitScript(()=>{for(const id of [2,9])localStorage.setItem('trellolite.card-grouping.v1:'+id,'on');});
  let user=2;const writes=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  const boards=[1,2].map(id=>({id,title:'Board '+id,created_by:2}));
  const lists=[3,4].map(id=>({id,title:'Column '+id}));
  function cards(l){return [{id:l*10+1,title:'Z',created_at:'2020-01-01'},{id:l*10+2,priority:2,title:'A10',created_at:'2023-01-01'},{id:l*10+3,priority:4,title:'A2',created_at:'2021-01-01'},{id:l*10+4,priority:4,parent_id:l*10+2,title:'Child',created_at:'2025-01-01'}].map(c=>({...c,list_id:l}));}
  await page.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url()),p=u.pathname;if(u.origin!=='https://fixture.invalid')return r.abort();
    if(req.method()!=='GET'){writes.push(req.method()+' '+p);return r.fulfill({status:403});}
    if(p==='/'||p.startsWith('/web/'))return r.fulfill({path:path.resolve(__dirname,'../web',p==='/'?'index.html':p.slice(5))});
    const full=p.match(/^\/api\/boards\/(1|2)\/full$/);
    if(full)return r.fulfill({json:{board:boards[+full[1]-1],lists,cards:{3:cards(3),4:cards(4)}}});
    if(p==='/api/boards')return r.fulfill({json:boards});
    if(p==='/api/auth/me')return r.fulfill({json:{user:{id:user,lang}}});
    if(p.endsWith('/events'))return r.fulfill({status:204});
    return r.fulfill({json:[]});
  });
  const col=n=>page.locator('.list[data-id="'+n+'"]');
  const ids=n=>col(n).locator('> .cards > .card').evaluateAll(xs=>xs.map(x=>+x.dataset.id));
  const order=async(n,x)=>{await col(n).locator('> .cards > .card').first().waitFor({state:'attached'});assert.deepEqual(await ids(n),x);};
  const opts=page.getByRole('menuitemradio');
  async function show(n){
    const menu=col(n).locator('.btn-list-menu');
    // On touch a user first pans the column into view, then taps its menu.
    await menu.evaluate(el=>el.scrollIntoView({block:'nearest',inline:'center',behavior:'instant'}));
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    if(touch) await menu.tap(); else await menu.click();
  }
  async function choose(n,i){await show(n);const opt=opts.nth(i);if(touch)await opt.tap();else {await opt.focus();await page.keyboard.press('Enter');}}
  async function go(b){await page.goto('/?board='+b);await col(3).waitFor({state:'attached'});}
  try{
    await go(1);await order(3,[31,32,33]);
    await choose(3,3);await order(3,[33,32,31]);
    assert.equal(await col(3).locator('.card[data-id="34"]').evaluate(n=>n.parentElement.dataset.parentId),'32');
    await choose(3,0);await order(3,[31,32,33]);await choose(3,1);await order(3,[33,32,31]);await choose(4,2);await order(4,[42,43,41]);
    await page.reload();await order(3,[33,32,31]);await order(4,[42,43,41]);
    await show(3);assert.equal(await opts.nth(1).getAttribute('aria-checked'),'true');
    const boxes=await opts.evaluateAll(xs=>xs.map(x=>({y:x.getBoundingClientRect().top,w:x.offsetWidth,h:x.offsetHeight,title:x.title,icon:!!x.querySelector('svg')})));
    assert.equal(new Set(boxes.map(b=>b.y)).size,1);assert.ok(boxes.every(b=>b.w>=40&&b.h>=40&&b.title&&b.icon));
    await opts.nth(1).focus();await page.keyboard.press('ArrowRight');assert.ok(await opts.nth(2).evaluate(n=>n===document.activeElement));
    await page.keyboard.press('Escape');
    assert.equal(await col(3).locator('> .cards > .card[draggable=true]').count(),3);
    assert.equal(await col(3).locator('.card[data-id="34"]').evaluate(n=>n.parentElement.dataset.parentId),'32');
    user=9;await go(1);await order(3,[31,32,33]);await order(4,[41,42,43]);await choose(3,2);await order(3,[32,33,31]);
    user=2;await go(2);await order(3,[31,32,33]);await go(1);await order(3,[33,32,31]);await order(4,[42,43,41]);
    await col(3).locator('.list-sort-reset').click();await page.reload();await order(3,[31,32,33]);await order(4,[42,43,41]);
    assert.equal(await col(3).locator('> .cards > .card[draggable=true]').count(),3);
    // Ignore unrecognized saved values; gracefully degrade when storage is blocked.
    await page.evaluate(()=>localStorage.setItem('trellolite.list-sort.v1:2:1:3','unknown'));
    await go(1);await order(3,[31,32,33]);await show(3);
    assert.equal(await opts.nth(0).getAttribute('aria-checked'),'true');await page.keyboard.press('Escape');
    await page.addInitScript(()=>{
      for(const k of ['getItem','setItem','removeItem']){
        const native=Storage.prototype[k];
        Storage.prototype[k]=function(key,...args){
          if(String(key).startsWith('trellolite.list-sort.'))throw new DOMException('Blocked','SecurityError');
          return native.call(this,key,...args);
        };
      }
    });
    await go(1);await order(4,[41,42,43]);await choose(3,1);await order(3,[33,32,31]);
    await page.reload();await order(3,[31,32,33]);
    assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);console.log('PASS column sorting',width,lang);
  }finally{await page.close();}
}
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});try{for(const c of [{width:1280,lang:'en',touch:false},{width:390,lang:'ru',touch:true},{width:320,lang:'en',touch:true}])await run(b,c);}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
