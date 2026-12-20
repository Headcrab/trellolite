// Real local HTTP/SSE/DB, isolated fixtures only. Same test accounts as workspace.browser.cjs.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
async function run(browser,w,h,lang,touch,glass){
  const page=await browser.newPage({baseURL:'http://127.0.0.1:18327',viewport:{width:w,height:h},locale:lang,hasTouch:touch,isMobile:touch,reducedMotion:'reduce'});
  page.setDefaultTimeout(7000);
  const $=s=>page.locator(s), errors=[], writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(!['GET','OPTIONS'].includes(r.method()))writes.push(new URL(r.url()).pathname)});
  const req=async(method,path,data)=>{
    const res=await page.request.fetch('/api/'+path,{method,data,maxRedirects:0});
    assert.ok(res.ok(),method+' '+path+': '+res.status());
    return res.status()===204?null:res.json();
  };
  const post=(p,d)=>req('POST',p,d);
  const scrolled=(sel)=>$(sel).evaluate(n=>n.scrollTop);
  try{
    await page.addInitScript(on=>{localStorage.setItem('sidebarCollapsed','true');localStorage.setItem('trellolite.material',on?'glass':'classic');},glass);
    await post('auth/login',{email:lang+w+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    const me=await req('GET','auth/me');
    await page.addInitScript(id=>localStorage.setItem('trellolite.card-grouping.v1:'+id,'on'),me.user.id);
    const board=await post('boards',{title:'Column flows '+w});
    const lists=[];
    for(const title of ['Long','Empty','Another long']) lists.push(await post('boards/'+board.id+'/lists',{title}));
    const [long,empty,other]=lists;
    const cards=[];
    for(let i=0;i<24;i++)cards.push(await post('lists/'+long.id+'/cards',{title:'Task '+(i%2 ? (i+1)/2 : 24-i/2)}));
    const child=await post('lists/'+long.id+'/cards',{title:'Child',parent_id:cards[0].id});
    for(let i=0;i<12;i++)await post('lists/'+other.id+'/cards',{title:'Other '+i});
    const L='.list[data-id="'+long.id+'"]', E='.list[data-id="'+empty.id+'"]', O='.list[data-id="'+other.id+'"]';
    const Z=L+' > .cards', OZ=O+' > .cards', header=L+' > header', menu=L+' .btn-list-menu';
    const ids=()=>$(Z+' > .card').evaluateAll(a=>a.map(n=>Number(n.dataset.id)));
    await page.goto('/?board='+board.id);
    await $(Z+' > .card').last().waitFor();
    const original=cards.map(c=>c.id);
    assert.deepEqual(await ids(),original);
    const initial=await $(header).boundingBox();
    assert.ok(await $(Z).evaluate(n=>n.scrollHeight>n.clientHeight+300),'column must independently scroll');
    if(touch){
      const swipe=await page.context().newCDPSession(page);
      const box=await $(Z).boundingBox(), x=box.x+box.width/2, y=box.y+box.height*.75;
      await swipe.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      for(let i=1;i<=7;i++)await swipe.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-i*20}]});
      await swipe.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await swipe.detach();
    }else{
      await $(Z).hover();await page.mouse.wheel(0,470);
    }
    await page.waitForFunction(s=>document.querySelector(s).scrollTop>50,Z);
    assert.equal(await scrolled(OZ),0);assert.equal(await scrolled('#lists'),0);
    const now=await $(header).boundingBox();assert.equal(Math.round(initial.y),Math.round(now.y));
    await $(Z).evaluate(n=>n.scrollTop=n.scrollHeight);
    const saved=await scrolled(Z);
    assert.ok(saved>500);
    await req('PATCH','lists/'+long.id,{title:'New header'});
    await page.waitForFunction(s=>document.querySelector(s)?.textContent==='New header',L+' h3');
    assert.equal(await scrolled(Z),saved,'SSE must not return the reader to the top');
    await $(menu).click();
    const radios=page.getByRole('menuitemradio');
    assert.equal(await radios.count(),3);
    assert.equal(await radios.nth(0).getAttribute('aria-checked'),'true');
    const beforeSort=writes.length;
    await radios.nth(1).focus();await page.keyboard.press('Enter');
    assert.deepEqual(await ids(),[...cards].sort((a,b)=>Number(a.title.split(' ')[1])-Number(b.title.split(' ')[1])).map(c=>c.id));
    assert.equal(await $(Z+' .card[data-id="'+child.id+'"]').evaluate(n=>Number(n.parentElement.dataset.parentId)),cards[0].id);
    assert.equal(await $(Z+' > .card[draggable="true"]').count(),24);
    await $(menu).click();assert.equal(await radios.nth(1).getAttribute('aria-checked'),'true');
    await radios.nth(2).click();assert.deepEqual(await ids(),original.toReversed());
    assert.ok(await $(L+' .list-sort-reset').isVisible());
    await $(L+' .list-sort-reset').click();
    assert.deepEqual(await ids(),original);assert.equal(writes.length,beforeSort);
    assert.equal(await $(Z+' > .card[draggable="true"]').count(),24);
    // Drag while stationary at the bottom edge; native mouse or real CDP touch,
    // then transfer near the foot of the otherwise short/empty neighbouring list.
    await $(Z).evaluate(n=>n.scrollTop=0);
    const cardId=cards[0].id;
    const dot=await $('.card[data-id="'+cardId+'"] > .card-dot').boundingBox();
    const box=await $(Z).boundingBox();
    const x=dot.x+dot.width/2,y=dot.y+dot.height/2, edgeY=Math.min(h-4,box.y+box.height-4);
    let move,end,session;
    if(touch){
      session=await page.context().newCDPSession(page);
      const dispatch=(type,p=[])=>session.send('Input.dispatchTouchEvent',{type,touchPoints:p});
      await dispatch('touchStart',[{x,y}]);move=(x,y)=>dispatch('touchMove',[{x,y}]);end=()=>dispatch('touchEnd');
    }else{
      await page.mouse.move(x,y);await page.mouse.down();move=(x,y)=>page.mouse.move(x,y,{steps:4});end=()=>page.mouse.up();
    }
    await move(x+10,y+10);await move(box.x+box.width/2,edgeY);
    await $('#lists.card-dragging').waitFor();
    await page.waitForFunction(s=>document.querySelector(s).scrollTop>=160,Z);
    if(touch){
      // Keep the edge active until the empty list is reachable. No page scrolling.
      await move(w-4,edgeY);
      await page.waitForFunction(s=>{const r=document.querySelector(s).getBoundingClientRect();return r.left<innerWidth/2&&r.right>innerWidth/2},E);
    }
    const dest=await $(E+' .cards').boundingBox();
    const dx=Math.max(3,Math.min(w-4,dest.x+dest.width/2)), dy=dest.y+dest.height*.84;
    await move(dx,dy);await move(dx,dy-1);
    const committed=page.waitForResponse(r=>r.url().endsWith('/api/cards/'+cardId+'/move')&&r.request().method()==='POST');
    await end();assert.ok((await committed).ok());if(session)await session.detach();
    await $(E+' .card[data-id="'+cardId+'"]').waitFor();
    const full=await req('GET','boards/'+board.id+'/full');
    assert.ok(full.cards[empty.id].some(c=>c.id===cardId));
    assert.ok(full.cards[empty.id].some(c=>c.id===child.id&&c.parent_id===cardId));
    assert.equal(await scrolled('#lists'),0);assert.deepEqual(errors,[]);
    console.log('PASS column flow',w,lang,touch?'touch':'mouse',glass?'glass':'classic');
  }finally{await page.close();}
}
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
try{for(const c of [[1280,800,'ru',false,false],[390,844,'ru',true,true],[320,650,'en',true,false]])await run(b,...c);}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1});
