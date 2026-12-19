// Actual dialog DOM and scrolling in Chromium, with synthetic board and comments.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'https://fixture.invalid', web = path.resolve(__dirname,'../web');

async function scenario(browser,width,lang,glass) {
  const touch = width < 500, edits = [], errors = [];
  const page = await browser.newPage({baseURL:origin,viewport:{width,height:780},hasTouch:touch,isMobile:touch,locale:lang,reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const $=selector=>page.locator(selector);
  const card={id:7,list_id:3,code:'QA-7',title:'A fairly long card title ' + 'unbroken'.repeat(19),
    description:Array.from({length:35},(_,i)=>'**Long description** '+i).join('\n\n'),description_is_md:true};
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
        '/api/boards/1/full':{board,lists:[{id:3,title:'Todo'}],cards:{3:[card]}},
        '/api/card-refs/QA-7':{id:7,board_id:1,code:'QA-7'},
        '/api/boards/1/members':[{id:2,name:'Fixture User'}],
        '/api/cards/7/comments':comments,'/api/cards/7/attachments':files,
        '/api/cards/7/review':{can_request:false}};
      return route.fulfill({json:fixtures[p]??[]});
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
  const open=async()=>{await $('.card[data-id="7"] > .title').press('Enter');await ready();};
  const geometry=()=>page.evaluate(({outer,body,title,cancel,save})=>{
    const dlg=document.querySelector(outer), scroll=document.querySelector(body)||dlg;
    const box=s=>{const b=document.querySelector(s).getBoundingClientRect();return [b.top,b.bottom,b.left,b.right];};
    return {head:box(title),cancel:box(cancel),save:box(save),modal:box(outer),
      body:scroll.scrollTop,outer:dlg.scrollTop,h:scroll.clientHeight,full:scroll.scrollHeight,
      overflow:scroll.scrollWidth-scroll.clientWidth,viewport:visualViewport.height+visualViewport.offsetTop};
  },{outer,body,title,cancel,save});
  const pinned=g=>{
    for(const key of ['head','cancel','save']){
      const [top,bottom,left,right]=g[key];
      assert.ok(top>=Math.max(0,g.modal[0])-1 && bottom<=Math.min(g.viewport,g.modal[1])+1 &&
        left>=g.modal[2]-1 && right<=g.modal[3]+1,key+' clipped: '+JSON.stringify(g));
    }
    assert.equal(g.outer,0,'only the modal body scrolls in edit mode');
    assert.ok(g.overflow<=1,'the editor body must not overflow horizontally');
  };
  try {
    await page.goto('/?board=1');
    await open(); await $('#cvComments > li').last().waitFor({state:'attached'});
    assert.equal(await $(cancel).textContent(),lang==='ru'?'Закрыть':'Close');
    assert.ok(await $('#cvDescription').isHidden(),'opening an existing card remains preview-first');
    // In ordinary view the parent scroll behavior is unchanged.
    await $(outer).evaluate(el=>{el.scrollTop=260;});
    assert.ok((await geometry()).outer>0);
    await $(outer).evaluate(el=>{el.scrollTop=0;});

    await $('#btnEditCardTitle').press('Enter');
    await $('#cvTitle').waitFor();
    assert.ok(await $('#cvTitle').evaluate(el=>el===document.activeElement));
    const first=await geometry();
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
      await page.setViewportSize({width,height:780});
      await viewportSettled(780);
    }
    await $(save).press('Enter');await closed();
    assert.deepEqual(edits,[{description:savedDescription,description_is_md:true}]);

    // Property-only changes use the same pinned editor; cancel must not clear the existing due date inadvertently.
    await open();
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
    assert.deepEqual(errors,[]);
    console.log('PASS card edit scrolling',width,lang,glass?'glass':'classic','fixed rails, long comments/files, keyboard focus, short viewport, cancel/save and history');
  } finally {await page.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try{for(const spec of [[1280,'en',false],[390,'ru',true],[320,'en',false]])await scenario(browser,...spec);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
