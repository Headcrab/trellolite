// Actual dialog DOM and scrolling in Chromium, with synthetic board and comments.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'https://fixture.invalid', web = path.resolve(__dirname,'../web');

async function scenario(browser,width,lang,glass,height=780) {
  const touch = width < 500 || height < 400, edits = [], commentWrites = [], errors = [];
  const page = await browser.newPage({baseURL:origin,viewport:{width,height},hasTouch:touch,isMobile:touch,locale:lang,reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const $=selector=>page.locator(selector);
  const cdp=touch ? await page.context().newCDPSession(page) : null;
  const card={id:7,list_id:3,code:'QA-7',title:'A fairly long card title ' + 'unbroken'.repeat(19),
    description:Array.from({length:35},(_,i)=>'**Long description** '+i).join('\n\n'),description_is_md:true};
  const shortCard={id:8,list_id:3,code:'QA-8',title:'Short card',description:'One line.'};
  const board={id:1,title:'Fixture board',created_by:2};
  const comments=Array.from({length:27},(_,i)=>({id:i+1,author_name:'Fixture',created_at:'2026-12-19T12:30:00Z',body:'**Comment '+(i+1)+'** '+ 'sentence fragment '.repeat(8)}));
  const files=[
    {id:17,card_id:7,name:'fixture-board-notes.txt',size:32,type:'text/plain'},
    {id:18,card_id:7,comment_id:27,name:'fixture-comment-notes.txt',size:64,type:'text/plain'},
  ];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({lang,glass})=>{
    localStorage.setItem('lang',lang);
    localStorage.setItem('trellolite.material',glass?'glass':'classic');
  },{lang,glass});
  await page.route('**/*',route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(p==='/'||p.startsWith('/web/'))return route.fulfill({path:path.join(web,p==='/'?'index.html':p.slice(5))});
    if(req.method()==='GET'){
      if(p.endsWith('/events'))return route.fulfill({status:204});
      const fixtures={'/api/auth/me':{user:{id:2,lang}},'/api/boards':[board],
        '/api/boards/1/full':{board,lists:[{id:3,title:'Todo'}],cards:{3:[card,shortCard]}},
        '/api/card-refs/QA-7':{id:7,board_id:1,code:'QA-7'},
        '/api/boards/1/members':[{id:2,name:'Fixture User'}],
        '/api/cards/7/comments':comments,'/api/cards/7/attachments':files,
        '/api/cards/7/review':{can_request:false}};
      return route.fulfill({json:fixtures[p]??[]});
    }
    if(req.method()==='POST'&&p==='/api/cards/7/comments'){
      const {body}=req.postDataJSON();
      const comment={id:99,body,author_name:'Fixture',created_at:'2026-12-19T13:00:00Z'};
      commentWrites.push(body);
      comments.push(comment);
      return route.fulfill({status:201,json:comment});
    }
    if(req.method()==='PATCH'&&p==='/api/cards/7'){
      const edit=req.postDataJSON(); edits.push(edit);
      return route.fulfill({json:Object.assign(card,edit)});
    }
    errors.push(req.method()+' '+p);return route.abort();
  });
  const title='#dlgCardViewHeading', outer='#dlgCardView', body='#cvCardBody', cancel='#btnCloseCardView', save='#btnSaveCardView';
  const ready=()=>$(outer+'[open]').waitFor();
  const closed=()=>$(outer).waitFor({state:'hidden'});
  const activate=async selector=>touch?$(selector).tap():$(selector).click();
  const open=async(id=7)=>{
    const cardTitle=$('.card[data-id="'+id+'"] > .title');
    if(touch){await cardTitle.tap();await cardTitle.tap();}
    else await cardTitle.dblclick();
    await ready();
  };
  const geometry=()=>page.evaluate(({outer,body,title,cancel,save})=>{
    const dlg=document.querySelector(outer), scroll=document.querySelector(body)||dlg;
    const box=s=>{const b=document.querySelector(s).getBoundingClientRect();return [b.top,b.bottom,b.left,b.right];};
    return {head:box(title),titleControl:box(document.querySelector('#cvTitle').hidden ? title : '#cvTitle'),cancel:box(cancel),save:box(save),pencil:box('#btnEditCardTitle'),modal:box(outer),
      body:scroll.scrollTop,outer:dlg.scrollTop,h:scroll.clientHeight,full:scroll.scrollHeight,
      overflow:scroll.scrollWidth-scroll.clientWidth,viewport:visualViewport.height+visualViewport.offsetTop,
      viewportTop:visualViewport.offsetTop,viewportLeft:visualViewport.offsetLeft,viewportRight:visualViewport.offsetLeft+visualViewport.width,
      layoutHeight:innerHeight,visualHeight:visualViewport.height};
  },{outer,body,title,cancel,save});
  const pinned=g=>{
    for(const key of ['titleControl','pencil','cancel','save']){
      const [top,bottom,left,right]=g[key];
      assert.ok(top>=Math.max(g.viewportTop,g.modal[0])-1 && bottom<=Math.min(g.viewport,g.modal[1])+1 &&
        left>=Math.max(g.viewportLeft,g.modal[2])-1 && right<=Math.min(g.viewportRight,g.modal[3])+1,key+' clipped: '+JSON.stringify(g));
    }
    assert.equal(g.outer,0,'only the modal body scrolls in edit mode');
    assert.ok(g.overflow<=1,'the editor body must not overflow horizontally');
  };
  const keyboardViewport = async (visibleHeight,top=87) => {
    await page.evaluate(({visibleHeight,top})=>{
      const viewport=window.visualViewport;
      if(visibleHeight){
        Object.defineProperties(viewport,{
          height:{configurable:true,get:()=>visibleHeight},
          offsetTop:{configurable:true,get:()=>top}
        });
      }else{
        delete viewport.height;
        delete viewport.offsetTop;
      }
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('scroll'));
    },{visibleHeight,top});
    if(visibleHeight)
      await page.waitForFunction(h=>document.querySelector('#dlgCardView').style.getPropertyValue('--card-viewport-height')===h+'px',visibleHeight);
  };
  const scrollComments = async () => {
    await $('#cvComments > li').nth(3).scrollIntoViewIfNeeded();
    const inner=await $(body).boundingBox(), dialog=await $(outer).boundingBox();
    const top=Math.max(inner.y,dialog.y), bottom=Math.min(inner.y+inner.height,dialog.y+dialog.height);
    const x=Math.round(inner.x+inner.width*0.65), y=Math.floor(bottom-12);
    const distance=Math.min(180,Math.floor(bottom-top-24));
    assert.ok(distance>=36,JSON.stringify({inner,dialog}));
    const before=await geometry(), position=before.body+before.outer;
    if(touch){
      // Real touch input, not a programmatic change to scrollTop.
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      for(let i=1;i<=6;i++)
        await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-Math.round(distance*i/6)}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }else{
      await page.mouse.move(x,Math.round((top+bottom)/2));
      await page.mouse.wheel(0,distance);
    }
    await page.waitForFunction(previous=>{
      const body=document.querySelector('#cvCardBody'), dialog=document.querySelector('#dlgCardView');
      return body.scrollTop+dialog.scrollTop>previous+16;
    },position);
    // Touch momentum can consume the next tap until the scroll animation comes to rest.
    await page.evaluate(async()=>{
      const body=document.querySelector('#cvCardBody'), dialog=document.querySelector('#dlgCardView');
      let position=NaN, quietFrames=0;
      for(let frame=0;frame<100 && quietFrames<6;frame++){
        await new Promise(requestAnimationFrame);
        const next=body.scrollTop+dialog.scrollTop;
        quietFrames=next===position?quietFrames+1:0;
        position=next;
      }
    });
    return geometry();
  };
  const cardLayoutSettled=()=>page.waitForFunction(()=>{
    const node=document.querySelector('#dlgCardView');
    const box=node.getBoundingClientRect();
    return node.open && Math.abs(parseFloat(getComputedStyle(node).opacity)-1)<0.01 && box.height>0;
  });
  try {
    await page.goto('/?board=1');
    await open(); await $('#cvComments > li').last().waitFor({state:'attached'});
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Закрыть':'Close');
    assert.ok(await $('#cvDescription').isHidden(),'opening an existing card remains preview-first');
    await cardLayoutSettled();
    const viewing=await geometry();
    const viewingScrolled=await scrollComments();
    if(process.env.SHOTS && width===390)
      await page.screenshot({path:path.join(process.env.SHOTS, (process.env.VIEW_BASELINE?'before':'after')+'-view-after-swipe.png')});
    assert.deepEqual(viewingScrolled.head,viewing.head,'opening and swiping a card without edits must not scroll its title');
    assert.deepEqual(viewingScrolled.pencil,viewing.pencil,'the rename pencil must stay pinned in view mode');
    assert.deepEqual(viewingScrolled.cancel,viewing.cancel,'Close must stay pinned in view mode');
    assert.deepEqual(viewingScrolled.save,viewing.save,'existing actions must stay pinned in view mode');
    pinned(viewingScrolled);
    assert.ok(viewingScrolled.body>0);
    assert.equal(edits.length,0);
    // The same body retains its place when entering and leaving inline title edit.
    await activate('#btnEditCardTitle');
    await $('#cvTitle').waitFor();
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Отмена':'Cancel');
    assert.equal((await geometry()).body,viewingScrolled.body,'renaming keeps the current comment in view');
    pinned(await geometry());
    await activate('#btnEditCardTitle');
    assert.ok(await $('#cvTitle').isHidden());
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Закрыть':'Close');
    assert.equal((await geometry()).body,viewingScrolled.body,'leaving rename keeps the same scroll position');
    await activate(cancel); await closed();
    assert.equal(edits.length,0);
    await open(); await cardLayoutSettled();
    assert.equal((await geometry()).body,0,'view opens at the top again');
    pinned(await geometry());

    if(touch) await $('#btnEditCardTitle').tap();
    else await $('#btnEditCardTitle').press('Enter');
    await $('#cvTitle').waitFor();
    assert.ok(await $('#cvTitle').evaluate(el=>el===document.activeElement));
    if(touch){
      // Simulate Android's soft keyboard resizing the *visual* viewport only.
      // The previous resize test shrank the whole browser, including CSS dvh.
      const mode = height < 400 ? 'landscape' : 'portrait';
      const keyboardHeight = height < 400 ? 156 : 230;
      if(process.env.MOBILE_BASELINE!=='zoom'){
        await keyboardViewport(keyboardHeight);
        const clipped=await geometry();
        if(process.env.SHOTS && mode==='landscape')
          await page.screenshot({path:path.join(process.env.SHOTS, (process.env.MOBILE_BASELINE?'before':'after')+'-landscape-visual-viewport.png'),
            clip:{x:0,y:87,width,height:keyboardHeight}});
        assert.equal(clipped.layoutHeight,height,mode+' layout viewport must not shrink with the simulated keyboard');
        assert.equal(clipped.visualHeight,keyboardHeight);
        pinned(clipped);
        assert.ok(clipped.h>=44,mode+' title editing must leave room for the scroll body: '+JSON.stringify(clipped));
        assert.ok(await $('#cvCardBody #cvRefs').isVisible());
        assert.ok(await $('#cvCardBody #archiveCard').isVisible());
        await keyboardViewport(0);
        assert.equal(await $('#cvCardBody #cvRefs').count(),0);
      }
      if(process.env.MOBILE_BASELINE!=='overlay'){
        // Real Chromium reports a different visual viewport after pinch zoom.
        await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1.6});
        await page.waitForFunction(()=>visualViewport.scale>1.5);
        for(let i=0;i<2;i++) await page.evaluate(()=>new Promise(requestAnimationFrame));
        const zoomed=await geometry();
        assert.ok(zoomed.viewportRight<width);
        pinned(zoomed);
        await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
        await page.waitForFunction(()=>visualViewport.scale===1);
        for(let i=0;i<2;i++) await page.evaluate(()=>new Promise(requestAnimationFrame));
      }
    }
    const first=await geometry();
    pinned(await scrollComments());
    await page.evaluate(({outer,body})=>{const s=document.querySelector(body)||document.querySelector(outer);s.scrollTop=s.scrollHeight;},{outer,body});
    const last=await geometry();
    assert.ok(last.body>500,'would not prove anything without a long scroll');
    assert.deepEqual(last.head,first.head,'the title went away while scrolling comments');
    assert.deepEqual(last.save,first.save,'Save moved while scrolling comments');
    assert.deepEqual(last.cancel,first.cancel,'Cancel moved while scrolling comments');
    pinned(last);
    await $('#cvTitle').focus();
    await page.keyboard.press('Tab');
    assert.equal(await $(body).evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('PageUp');
    await page.waitForFunction(previous=>document.querySelector('#cvCardBody').scrollTop<previous,last.body);
    pinned(await geometry());
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Отмена':'Cancel');
    assert.ok(await $('#cvComments li:last-child a').isVisible());
    assert.equal(await $('#cvComments li:last-child a').getAttribute('href'),'/api/cards/7/attachments/18');
    assert.equal(await $('#cvFiles a').getAttribute('href'),'/api/cards/7/attachments/17');
    await $('#cvTitle').fill('Discard this title');
    await $(cancel).press('Enter'); await closed();
    assert.equal(edits.length,0);
    await open();
    assert.equal(await $(title).textContent(),card.title);
    assert.equal((await geometry()).outer,0);

    // Description-only edit also pins the rails. The editor remains pinned in preview while dirty.
    await $('#cvMdToggle').press('Enter');await $('#cvDescription').waitFor();
    assert.equal(await $('#cvDescription').evaluate(el=>el===document.activeElement),true);
    const savedDescription='**A saved description**\n'+ 'with many lines\n'.repeat(50);
    await $('#cvDescription').fill(savedDescription);
    await $('#cvMdToggle').press('Enter');
    assert.ok(await $('#cvDescriptionPreview strong').isVisible());
    pinned(await geometry());

    // A short viewport exercises the layout used when a phone keyboard takes up space.
    if(touch){
      await page.setViewportSize({width,height:275});
      const viewportSettled = height => page.waitForFunction(height=>{
        const dlg=document.querySelector('#dlgCardView');
        return visualViewport.height===height && dlg.style.getPropertyValue('--card-viewport-height')===height+'px';
      },height);
      await viewportSettled(275);
      pinned(await geometry());
      await $('#cvCommentText').focus();
      await page.waitForFunction(()=>{
        const a=document.querySelector('#cvCommentText').getBoundingClientRect();
        const b=document.querySelector('#cvCardBody').getBoundingClientRect();
        return a.top>=b.top-1 && a.bottom<=b.bottom+1;
      },{},{timeout:2500}).catch(async error=>{
        throw new Error(JSON.stringify({composer:await $('#cvCommentText').boundingBox(),body:await $(body).boundingBox(),layout:await geometry()}),{cause:error});
      });
      const small=await geometry();pinned(small);assert.ok(small.h>=65);
      await page.setViewportSize({width,height});
      await viewportSettled(height);
    }
    await $(save).press('Enter');await closed();
    assert.deepEqual(edits,[{description:savedDescription,description_is_md:true}]);

    // Calendar reads do not enter edit mode; changing the date still does.
    await open();
    await activate('#cvDueAt');
    await $('#dlgDateTime[open]').waitFor();
    await $('#btnDtCancel').press('Enter');
    await $('#dlgDateTime').waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement===document.querySelector('#cvDueAt'));
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Закрыть':'Close');
    pinned(await geometry());
    await $('#cvDueAt').press('Enter');
    await $('#dlgDateTime[open]').waitFor();
    await $('#dtMonth').waitFor();
    await $('#dtGrid button:not(:disabled)').first().press('Enter');
    await $('#btnDtOk').press('Enter');
    await $('#dlgDateTime').waitFor({state:'hidden'});
    assert.match(await $('#cvDueAt').inputValue(),/\d/);
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Отмена':'Cancel');
    pinned(await geometry());
    await page.keyboard.press('Escape'); await closed();
    assert.equal(edits.length,1);

    // Close a direct link and return through real browser history without leaking a draft.
    await page.goto('/web/settings.html?board=1');await $('#settingsContent').waitFor();
    await page.goto('/?card=QA-7');await ready();
    assert.ok(await $('#cvDescriptionPreview strong').isVisible());
    await $('#btnEditCardTitle').press('Enter');
    await $('#cvTitle').fill('Unsaved history visit');
    await $(cancel).press('Enter');await closed();
    await page.waitForURL('/?board=1');
    await page.goBack();await $('#settingsContent').waitFor();
    await page.goForward();await $('.card[data-id="7"]').waitFor();
    await open();assert.equal(await $(title).textContent(),card.title);
    assert.ok(await $('#cvTitle').isHidden());
    assert.equal(edits.length,1);

    // Submit a comment in view mode without turning Close into Cancel or writing the card.
    await $('#cvCommentText').fill('Comment from view mode');
    if(touch) await keyboardViewport(height<400?156:230);
    pinned(await geometry());
    if(touch) await keyboardViewport(0);
    await activate('#btnAddComment');
    await $('#cvComments li').last().getByText('Comment from view mode').waitFor();
    assert.deepEqual(commentWrites,['Comment from view mode']);
    assert.equal(edits.length,1);
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Закрыть':'Close');
    pinned(await geometry());
    await activate(cancel); await closed();
    await open(8);await cardLayoutSettled();
    assert.equal(await $(title).textContent(),shortCard.title);
    assert.equal((await geometry()).body,0);
    assert.ok(await $('#cvDescriptionPreview').isVisible());
    pinned(await geometry());
    await activate(cancel);await closed();
    await open();

    if(touch && height<400){
      await $('#btnEditCardTitle').tap();
      await $('#cvTitle').fill('Discard a compact edit');
      await keyboardViewport(156);
      pinned(await geometry());
      await $(cancel).tap(); await closed();
      await keyboardViewport(0);
      assert.equal(edits.length,1);
      await open();
      assert.equal(await $(title).textContent(),card.title);
      await $('#cvMdToggle').tap();
      await $('#cvDescription').fill('**Saved while compact**\n'+'many lines\n'.repeat(50));
      await keyboardViewport(156);
      const compactDescriptionGeometry=await geometry();
      pinned(compactDescriptionGeometry);
      await page.waitForFunction(()=>{
        const field=document.querySelector('#cvDescription');
        const a=field.getBoundingClientRect(), b=document.querySelector('#cvCardBody').getBoundingClientRect();
        return document.activeElement===field && a.top>=b.top-1 && a.bottom<=b.bottom+1;
      });
      if(process.env.SHOTS)
        await page.screenshot({path:path.join(process.env.SHOTS,'after-landscape-description-visual-viewport.png'),
          clip:{x:0,y:87,width,height:156}});
      await $(save).tap(); await closed();
      await keyboardViewport(0);
      assert.deepEqual(edits.at(-1),{description:'**Saved while compact**\n'+'many lines\n'.repeat(50),description_is_md:true});
    }
    assert.deepEqual(errors,[]);
    console.log('PASS card edit scrolling',width,lang,glass?'glass':'classic','pinned in view/edit, touch swipe or desktop wheel, long/short cards, comments, calendar, attachments, focus, visual viewport, cancel/save and history');
  } finally {await page.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try{
    const configs=process.env.VIEW_BASELINE ? [[390,'ru',true]] : process.env.MOBILE_BASELINE==='overlay'
      ? [[740,'ru',true,320]] : process.env.MOBILE_BASELINE==='zoom'
      ? [[390,'ru',true]] : [[1280,'en',false],[390,'ru',true],[320,'en',false],[740,'ru',true,320]];
    for(const spec of configs) await scenario(browser,...spec);
  }
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
