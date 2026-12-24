// Invoked by TestBoardCatalog against a completely isolated local HTTP server.
// Fixture credentials arrive through stdin, never in arguments or output.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async ()=>{
  let raw='';
  for await (const chunk of process.stdin) raw+=chunk;
  const f=JSON.parse(raw), base=new URL(f.url);
  assert.equal(base.hostname,'127.0.0.1');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN});
  const errors=[];
  const row = (p,id) => p.locator(`#boards [data-id="${id}"] .t`);
  async function equalTitle(p, id, name){
    await p.waitForFunction(({id,name})=>document.querySelector(`#boards [data-id="${id}"] .t`)?.textContent===name,{id,name},{timeout:15000});
  }
  async function view(credential,selected,width=1280){
    const ctx=await browser.newContext({baseURL:f.url,viewport:{width,height:800}});
    await ctx.route('**/*',r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
    await ctx.addCookies([{name:f.cookie,value:credential,url:f.url}]);
    const p=await ctx.newPage(), requests={list:0,full:0};
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',req=>{
      const u=new URL(req.url()), s=u.pathname;
      if(s==='/api/boards') requests.list++;
      if(s.endsWith('/full')) requests.full++;
    });
    await p.addInitScript(()=>{
      const Native=window.EventSource;
      class Watched extends Native {
        constructor(url,...opts){
          super(url,...opts);
          if(url==='/api/boards/events') {
            window.catalogObserved={opened:0, received:0, errors:0};
            window.fixtureCatalog=this;
            this.addEventListener('open',()=>window.catalogObserved.opened++);
            this.addEventListener('message',()=>window.catalogObserved.received++);
            this.addEventListener('error',()=>window.catalogObserved.errors++);
          } else if(/^\/api\/boards\/\d+\/events$/.test(url)){
            window.selectedObserved??={opened:0};
            this.addEventListener('open',()=>window.selectedObserved.opened++);
          }
        }
      }
      window.EventSource=Watched;
    });
    await p.goto(f.url+(selected?`/?board=${selected}`:'/'));
    if(selected){
      await p.waitForFunction(id=>document.querySelector(`#boards [data-id="${id}"]`)?.classList.contains('active'),selected,{timeout:30000});
    }
    return {ctx,p,requests,selected};
  }
  async function patch(title){
    const resp=await fetch(base.origin+`/api/v1/boards/${f.board}`,{
      method:'PATCH',headers:{Authorization:'Bearer '+f.token,'Content-Type':'application/json','Idempotency-Key':'ui-catalog-agent-'+title},body:JSON.stringify({title})
    });
    assert.equal(resp.status,200);
  }
  try{
    const [source, same, different, member, stranger, empty]=await Promise.all([
      view(f.owner,f.board), view(f.second,f.board), view(f.different,f.other),
      view(f.member,f.memberBoard,390),view(f.outsider,f.foreignBoard),view(f.empty,null)
    ]);
    for(const c of [source,same,different,member,stranger,empty]){
      await c.p.waitForFunction(()=>window.catalogObserved?.opened>=1,null,{timeout:15000});
    }
    for (const c of [source,same,different,member]) await equalTitle(c.p,f.board,'Browser before');
    // Selected SSE now performs one initial catch-up snapshot. Await it
    // before measuring whether unrelated catalog metadata reloads cards.
    await different.p.waitForFunction(()=>window.selectedObserved?.opened>=1&&boardRequest>=2);
    const unchangedHeading=await different.p.locator('#boardTitle').textContent(), fullBefore=different.requests.full;
    const selectedOpenedBefore=await different.p.evaluate(()=>window.selectedObserved.opened);
    const foreignBefore=await stranger.p.evaluate(()=>window.catalogObserved.received);
    const emptyBefore=await empty.p.evaluate(()=>window.catalogObserved.received);
    const all=[source,same,different,member];

    console.log('All six catalog streams connected');
    // Owner uses the actual in-place title editor.
    await source.p.locator('#boardTitle').press('F2');
    await source.p.locator('.title-editor').fill('Browser from user');
    await source.p.locator('.title-editor').press('Enter');
    for (const c of all) await equalTitle(c.p,f.board,'Browser from user');
    await same.p.waitForFunction(()=>document.querySelector('#boardTitle')?.textContent==='Browser from user');

    console.log('PASS user rename across open boards');
    // Agent REST route reaches the same open browser tabs, even when another
    // board is selected or when the account only has shared access.
    await patch('BrowserAgent');
    for (const c of all) await equalTitle(c.p,f.board,'BrowserAgent');
    await same.p.waitForFunction(()=>document.querySelector('#boardTitle')?.textContent==='BrowserAgent');

    assert.equal(different.requests.full,fullBefore,'catalog-only rename must not reload another selected board');
    console.log('PASS agent rename across open boards');
    // Offline clients catch up automatically when the stream reconnects.
    const before=await different.p.evaluate(()=>window.catalogObserved.opened);
    await different.ctx.setOffline(true);
    const drop=await fetch(base.origin+'/fixture/disconnect-catalog',{
      method:'POST',headers:{Cookie:`${f.cookie}=${f.different}`}
    });
    assert.equal(drop.status,204);
    await different.p.waitForFunction(()=>window.catalogObserved.errors>0,null,{timeout:12000});
    await patch('WhileOffline');
    for(const c of [source,same,member]) await equalTitle(c.p,f.board,'WhileOffline');
    await different.ctx.setOffline(false);
    await different.p.waitForFunction(n=>window.catalogObserved.opened>n,before,{timeout:20000});
    await equalTitle(different.p,f.board,'WhileOffline');

    assert.equal(await different.p.locator('#boardTitle').textContent(),unchangedHeading);
    const selectedOpens=await different.p.evaluate(()=>window.selectedObserved.opened);
    assert.equal(different.requests.full-fullBefore,selectedOpens-selectedOpenedBefore,'only a real selected-board SSE reconnect may refresh its snapshot');
    assert.equal(await different.p.locator(`.card[data-id="${f.card}"]`).count(),1);
    assert.equal(await stranger.p.evaluate(()=>window.catalogObserved.received),foreignBefore);
    assert.equal(await empty.p.evaluate(()=>window.catalogObserved.received),emptyBefore);
    assert.equal(await row(stranger.p,f.board).count(),0);
    assert.equal(await row(empty.p,f.board).count(),0);
    assert.deepEqual(errors,[]);
    await Promise.all([source,same,different,member,stranger,empty].map(c=>c.ctx.close()));
    console.log('PASS 6 independent client tabs: user rename, agent rename, shared access, reconnect, no foreign broadcasts/card reload');
  }finally{await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
