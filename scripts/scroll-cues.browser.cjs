// Regression for off-screen columns at start, midpoint and end of the canvas.
// Run against an isolated app on 127.0.0.1:18327 and verified test users only.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

async function run(browser, mode){
  const {w,h,lang,touch,glass}=mode;
  const page=await browser.newPage({baseURL:'http://127.0.0.1:18327',
    viewport:{width:w,height:h},locale:lang,hasTouch:touch,isMobile:touch,
    colorScheme:glass?'dark':'light',reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s);
  const L='#listScrollLeft', R='#listScrollRight';
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const snap=async tag=>{if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/scroll-cues-'+w+'-'+tag+'.png'});};
  async function request(method,path,data){
    const res=await page.request.fetch('/api/'+path,{method,data,maxRedirects:0});
    assert.ok(res.ok(),path+': '+res.status());
    return res.status()===204?null:res.json();
  }
  const post=(path,data)=>request('POST',path,data);
  const click=s=>touch?$(s).tap():$(s).click();
  const cues=(left,right)=>page.waitForFunction(([l,r])=>{
    return !document.querySelector('#listScrollLeft').hidden===l &&
           !document.querySelector('#listScrollRight').hidden===r;
  },[left,right]);
  const position=()=>$('#lists').evaluate(n=>n.scrollLeft);
  try{
    await page.addInitScript(glass=>{
      localStorage.setItem('sidebarCollapsed','true');
      localStorage.setItem('trellolite.material',glass?'glass':'classic');
    },glass);
    await post('auth/login',{email:mode.account+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    const b=await post('boards',{title:'Scroll cues test'});
    const ids=[];
    ids.push((await post('boards/'+b.id+'/lists',{title:'One'})).id);
    await page.goto('/?board='+b.id);
    await $('.list').first().waitFor();
    await cues(false,false);
    // Trigger SSE, not a reload: the observer must see lists added while open.
    for(const title of ['Two','Three','Four','Five','Six','Seven'])
      ids.push((await post('boards/'+b.id+'/lists',{title})).id);
    await page.waitForFunction(()=>document.querySelectorAll('#lists > .list').length===7);
    await cues(false,true);
    assert.equal(await $(R).getAttribute('title'),lang==='ru'?'Колонки справа':'Columns to the right');
    await snap('start');
    const boardTitle=await $('.list > header').first().boundingBox(), arrow=await $(R).boundingBox();
    assert.ok(arrow.y>boardTitle.y+boardTitle.height && arrow.width>=32 && arrow.x+arrow.width<=w);
    if(touch) await click(R);
    else {await $(R).focus();await page.keyboard.press('Enter');}
    await cues(true,true);
    assert.ok(await position()>100);
    await snap('both');
    await $('#lists').evaluate(n=>n.scrollLeft=n.scrollWidth);
    await cues(true,false);
    assert.equal(await $(R).isVisible(),false);
    if(!touch) assert.equal(await $('#lists').evaluate(n=>n===document.activeElement),true);
    await snap('end');
    const end=await position();
    await click(L);
    await cues(true,true);
    assert.ok(await position()<end-50);
    // A resize can change overflow with no columns added or removed.
    if(!touch){
      await page.setViewportSize({width:2400,height:h});
      await cues(false,false);
      await page.setViewportSize({width:w,height:h});
      await cues(false,true);
    }
    // Reproduce the first owner screenshot: 4 whole columns fit visually,
    // but a fifth lies just across the viewport edge so the cue still shows.
    if(!touch){
      for(const id of ids.slice(5)) await request('DELETE','lists/'+id);
      await page.waitForFunction(()=>document.querySelectorAll('#lists > .list').length===5);
      await page.setViewportSize({width:1158,height:h});
      await $('#lists').evaluate(n=>n.scrollLeft=0);
      const [fourthRight,fifthLeft,canvasRight]=await $('#lists').evaluate(n=>[
        n.children[3].getBoundingClientRect().right,n.children[4].getBoundingClientRect().left,n.getBoundingClientRect().right
      ]);
      assert.ok(fourthRight<=canvasRight && fifthLeft>=canvasRight);
      await cues(false,true);
      await snap('fifth-hidden');
      await request('DELETE','lists/'+ids[4]);
      await page.waitForFunction(()=>document.querySelectorAll('#lists > .list').length===4);
      await page.setViewportSize({width:1200,height:h});
      await cues(false,false);
      await snap('all-fit');
    }
    // A card/column gesture owns the edges; the button cannot capture a drop.
    await page.setViewportSize({width:w,height:h});
    await $('#lists').evaluate(n=>{n.scrollLeft=0;n.classList.add('card-dragging');});
    assert.equal(await $(R).isVisible(),false);
    await $('#lists').evaluate(n=>n.classList.remove('card-dragging'));
    await $('#lists').evaluate(n=>n.scrollLeft=0);
    if(await $(R).evaluate(n=>!n.hidden)) assert.equal(await $(R).isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log('PASS',w,glass?'glass dark':'classic light',touch?'touch':'mouse and keyboard',lang);
  }finally{await page.close();}
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || undefined,args:['--no-sandbox']});
  try{
    for(const mode of [
      {w:1280,h:854,touch:false,glass:true,lang:'ru',account:'ru1280'},
      {w:960,h:800,touch:false,glass:false,lang:'en',account:'en960'},
      {w:390,h:844,touch:true,glass:false,lang:'ru',account:'ru390'},
      {w:320,h:670,touch:true,glass:true,lang:'en',account:'en320'}
    ])await run(browser,mode);
    console.log('Scroll cues: 4/4 configurations');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
