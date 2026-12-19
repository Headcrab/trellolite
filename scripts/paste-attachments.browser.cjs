// Run only against a test PostgreSQL/HTTP fixture, never the production app.
const assert=require('node:assert/strict');
const {chromium,devices}=require('playwright');
const [base,code]=process.argv.slice(2);
assert.equal(new URL(base).hostname,'127.0.0.1');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVQAAAABJRU5ErkJggg==';
async function run(browser,width){
  const page=await browser.newPage({viewport:{width,height:820},locale:'ru',hasTouch:width<500,reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const $=selector=>page.locator(selector), uploads=[], errors=[];
  const isCard=r=>r.request().method()==='POST'&&r.url().endsWith('/attachments');
  const isStage=r=>r.request().method()==='POST'&&r.url().endsWith('/attachment-drafts');
  const isDelete=r=>r.request().method()==='DELETE'&&r.url().includes('/attachment-drafts/');
  page.on('request',r=>{if(r.method()==='POST'&&/\/(attachments|attachment-drafts)$/.test(r.url()))uploads.push(r.url());});
  page.on('pageerror',err=>errors.push(err.message));
  await page.context().addCookies([{url:base,name:'trellolite_sess',value:process.env.TL_FILE_FIXTURE_SESSION}]);
  const go=()=>page.goto(base+'/?card='+code);
  const dialog=$('#dlgCardView[open]'), composer=$('#cvCommentText');
  const hitArea=async selector=>{
    await $(selector).scrollIntoViewIfNeeded();
    await $(selector).waitFor({state:'visible'});
    await page.waitForFunction(selector=>{
      const el=document.querySelector(selector), b=el.getBoundingClientRect();
      return el.offsetWidth>=36&&el.offsetHeight>=36&&
        [[.2,.5],[.8,.5],[.5,.2],[.5,.8]].every(([x,y])=>el.contains(document.elementFromPoint(b.left+x*b.width,b.top+y*b.height)));
    },selector,{timeout:2500});
  };
  const paste=(selector,options={})=>$(selector).evaluate((el,{png,options})=>{
    const transfer=new DataTransfer();
    if(options.text)transfer.setData('text/plain','Paste ordinary text');
    else if(options.html)transfer.setData('text/html','<b>Paste rich text</b>');
    else {
      const bytes=options.size?new Uint8Array(options.size):Uint8Array.from(atob(png),c=>c.charCodeAt(0));
      transfer.items.add(new File([bytes],options.name??'',{type:options.type??'image/png'}));
    }
    const send=()=>el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
    return options.twice?[send(),send()]:send();
  },{png,options});
  const previewReady=(id)=>page.waitForFunction(id=>document.querySelector(id)?.naturalWidth===1,id);
  const draftReady=()=>page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('проверен'));
  try{
    await go();await dialog.waitFor();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'attachments do not widen the card dialog');
    for(const action of ['#btnCardFile','#btnCardPaste','#btnCommentFile','#btnCommentPaste'])await hitArea(action);
    for(const stem of ['Card','Comment']){
      const file=$('#btn'+stem+'File'), pasteButton=$('#btn'+stem+'Paste');
      await file.focus();await page.keyboard.press('Tab');
      assert.ok(await pasteButton.evaluate(el=>el===document.activeElement),'clipboard follows file in keyboard order');
      assert.equal((await pasteButton.innerText()).trim(),'','clipboard must be icon only');
      const href=await pasteButton.locator('svg[aria-hidden="true"] use').getAttribute('href');
      assert.equal(href,'#i-clipboard');assert.equal(await page.locator('symbol'+href).count(),1);
      assert.ok((await pasteButton.getAttribute('aria-label'))?.length);
      assert.equal(await pasteButton.getAttribute('title'),await pasteButton.getAttribute('aria-label'));
      const geometry=el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return [r.width,r.height,r.top,s.border,s.borderRadius,s.padding,s.backgroundColor];};
      assert.deepEqual(await pasteButton.evaluate(geometry),await file.evaluate(geometry),'clipboard and paperclip share geometry, border and fill');
    }
    // Focus an actual field in the edit dialog. Text/HTML-only pastes
    // never cancel native behavior, and a pasted non-image File is ignored.
    await $('#btnEditCardTitle').press('Enter');
    const edit='#cvTitle';
    await $(edit).focus();assert.ok(await $(edit).isVisible());
    for(const selector of [edit,'#cvCommentText']){
      assert.equal(await paste(selector,{text:true}),true);
      assert.equal(await paste(selector,{html:true}),true);
      assert.equal(await paste(selector,{type:'application/pdf'}),true);
    }
    assert.equal(await paste('#dlgCardViewHeading',{type:'text/plain'}),true);
    assert.equal(uploads.length,0);
    if(width===1280){
      await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
      await page.evaluate(()=>navigator.clipboard.writeText('Обычный текст'));
      await composer.focus();await composer.press('Control+v');
      assert.equal(await composer.inputValue(),'Обычный текст');
      await composer.fill('');
      await page.evaluate(async()=>{
        const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
        canvas.getContext('2d').fillRect(0,0,1,1);
        const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        await navigator.clipboard.write([new ClipboardItem({'image/png':image})]);
      });
    }
    const reply=page.waitForResponse(isCard);
    if(width===1280)await $(edit).press('Control+v');
    else assert.deepEqual(await paste(edit,{twice:true}),[false,true],'a pending card upload must suppress a second write');
    const card=await reply;assert.equal(card.status(),201);
    const uploaded=await card.json();
    assert.match(uploaded.name,/^screenshot-\d+\.png$/);
    assert.equal(uploaded.comment_id,undefined);
    await previewReady('#cvCardFileThumb');
    const direct=$('#cvFiles').getByRole('link',{name:uploaded.name,exact:true});
    await direct.waitFor();
    const bytes=await (await page.request.get(new URL(await direct.getAttribute('href'),base).href)).body();
    // Chromium may re-encode an image written to the native clipboard.
    assert.deepEqual(width===1280?bytes.subarray(0,8):bytes,Buffer.from(png,'base64').subarray(0,width===1280?8:undefined));
    assert.equal(uploads.length,1);
    if(width===320){
      assert.equal(await paste(edit,{size:8*1024*1024+1}),false);
      await page.waitForFunction(()=>document.querySelector('#cvCardFileStatus').textContent.includes('8 МиБ'));
      assert.equal(await paste('#cvCommentText',{size:8*1024*1024+1}),false);
      await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('8 МиБ'));
      assert.ok(await $('#btnAddComment').isDisabled());
      await $('#btnRemoveCommentFile').click();
      assert.equal(uploads.length,1);
    }
    if(width===390){
      const [bad]=await Promise.all([page.waitForResponse(isStage),paste('#cvCommentText',{type:'image/svg+xml'})]);
      assert.equal(bad.status(),415);
      await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('не поддерживается'));
      await $('#btnRemoveCommentFile').click();
    }

    const firstWrite=page.waitForResponse(isStage);
    if(width===1280)await composer.press('Control+v');
    else assert.equal(await paste('#cvCommentText'),false);
    const first=await firstWrite;assert.equal(first.status(),201);
    const f=await first.json();await draftReady();await previewReady('#cvCommentThumb');
    assert.equal(await $('#cvFiles').getByRole('link',{name:f.name,exact:true}).count(),0);
    const [replaced,removed]=await Promise.all([page.waitForResponse(isStage),page.waitForResponse(isDelete),paste('#btnCommentFile')]);
    assert.equal(removed.status(),204);assert.equal(replaced.status(),201);
    const g=await replaced.json();await draftReady();assert.notEqual(f.id,g.id);
    const cm='Скриншот в комментарии '+width;
    await composer.fill(cm);
    const [committed]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/attachment-drafts/'+g.id+'/commit')),$('#btnAddComment').click()]);
    assert.equal(committed.status(),201);
    const file=$('#cvComments li').filter({hasText:cm}).getByRole('link',{name:g.name,exact:true});await file.waitFor();
    assert.equal(await $('#cvFiles').getByRole('link',{name:g.name,exact:true}).count(),0);

    const [discard]=await Promise.all([page.waitForResponse(isStage),paste('#cvCommentText')]);
    assert.equal(discard.status(),201);await draftReady();
    const [deleted]=await Promise.all([page.waitForResponse(isDelete),$('#btnCloseCardView').click()]);assert.equal(deleted.status(),204);
    await dialog.waitFor({state:'hidden'});
    const before=uploads.length;
    assert.equal(await paste('body'),true);assert.equal(uploads.length,before);
    await go();await dialog.waitFor();await file.waitFor();await direct.waitFor();
    assert.ok(await $('#cvCommentChip').isHidden());
    assert.deepEqual(errors,[]);
    console.log('PASS paste screenshot',width,'card+comment routes, no text interception, same limits, retry/replacement and close cleanup');
  }finally{await page.close();}
}
// Android viewport, UA and touch events on desktop Chromium, not a physical keyboard/device.
async function mobile(browser){
  const context=await browser.newContext({...devices['Pixel 7'],locale:'ru'});
  await context.addInitScript(()=>{
    window.clipboardReadCalls=0;
    const clipboard=navigator.clipboard;
    if(typeof clipboard?.read==='function'){
      const original=clipboard.read.bind(clipboard);
      Object.defineProperty(clipboard,'read',{configurable:true,value:()=>{
        window.clipboardReadCalls++;return original();
      }});
    }
  });
  const page=await context.newPage();
  const $=s=>page.locator(s), dialog=$('#dlgCardView[open]'), comment=$('#cvCommentText');
  const writes=[], errors=[];
  page.on('request',r=>{if(r.method()==='POST'&&/\/(attachments|attachment-drafts)$/.test(r.url()))writes.push(r.url());});
  page.on('pageerror',err=>errors.push(err.message));
  const response=path=>page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(path));
  const go=async()=>{await page.goto(base+'/?card='+code);await dialog.waitFor();};
  await context.addCookies([{url:base,name:'trellolite_sess',value:process.env.TL_FILE_FIXTURE_SESSION}]);
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
  try{
    await go();
    // Some mobile IMEs/native menus don't dispatch an image File to a textarea.
    await comment.tap();
    assert.equal(await comment.evaluate(el=>el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:new DataTransfer()}))),true);
    assert.equal(writes.length,0);
    // IME path: dispatch the native beforeinput data shape with no preceding
    // paste event. The clipboard/keyboard itself cannot be emulated by Android UA.
    const consumed=await comment.evaluate((el,png)=>{
      const data=new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(png),ch=>ch.charCodeAt(0))],'ime.png',{type:'image/png'}));
      const emit=kind=>el.dispatchEvent(new InputEvent('beforeinput',{inputType:kind,bubbles:true,cancelable:true,dataTransfer:data}));
      return [emit('insertText'),emit('insertFromPaste'),emit('insertFromPaste')];
    },png);
    assert.deepEqual(consumed,[true,false,false],'image-only beforeinput must stage once; ordinary input is untouched');
    await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('проверен'));
    assert.equal(writes.length,1);
    const [purged]=await Promise.all([page.waitForResponse(r=>r.request().method()==='DELETE'&&r.url().includes('/attachment-drafts/')),$('#btnRemoveCommentFile').tap()]);
    assert.equal(purged.status(),204);writes.length=0;
    assert.equal(await page.evaluate(()=>window.clipboardReadCalls),0,'no background reads');
    const putImage=()=>page.evaluate(async()=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
      canvas.getContext('2d').fillRect(0,0,1,1);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
    });
    const cardPaste=$('#btnCardPaste'), commentPaste=$('#btnCommentPaste');
    assert.equal(await cardPaste.count(),1,'no explicit touch paste when Android does not deliver an image File');
    await cardPaste.evaluate(el=>el.click());
    assert.equal(await page.evaluate(()=>window.clipboardReadCalls),0,'no read on scripted click');
    await putImage();
    const [attached]=await Promise.all([response('/attachments'),cardPaste.tap()]);
    assert.equal(attached.status(),201);
    const cardFile=await attached.json();assert.equal(cardFile.comment_id,undefined);
    await $('#cvFiles').getByRole('link',{name:cardFile.name,exact:true}).waitFor();
    const [drafted]=await Promise.all([response('/attachment-drafts'),commentPaste.tap()]);
    assert.equal(drafted.status(),201);const draft=await drafted.json();
    await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('проверен'));
    assert.equal(await $('#cvComments').getByRole('link',{name:draft.name}).count(),0);
    // With no image, the user's existing draft and text must remain unchanged.
    await page.evaluate(()=>navigator.clipboard.writeText('not an image'));
    await comment.fill('Подпись с Android');
    await commentPaste.tap();
    await page.waitForFunction(()=>document.querySelector('#cvCommentPasteHint').textContent.includes('скрепк'));
    assert.equal(await $('#cvCommentFilename').textContent(),draft.name);
    assert.equal(await comment.inputValue(),'Подпись с Android');
    assert.equal(writes.length,2);
    const [saved]=await Promise.all([response('/attachment-drafts/'+draft.id+'/commit'),$('#btnAddComment').tap()]);
    assert.equal(saved.status(),201);
    const published=$('#cvComments li').filter({hasText:'Подпись с Android'}).getByRole('link',{name:draft.name,exact:true});
    await published.waitFor();await go();await published.waitFor();

    // Browser/OS refusal: no native permission bypass; a real tap can open the existing picker instead.
    const cdp=await context.newCDPSession(page);
    const {targetInfo}=await cdp.send('Target.getTargetInfo');
    const permission={permission:{name:'clipboard-read'},origin:base,browserContextId:targetInfo.browserContextId};
    await cdp.send('Browser.setPermission',{...permission,setting:'denied'});
    assert.equal(await page.evaluate(async()=>(await navigator.permissions.query({name:'clipboard-read'})).state),'denied');
    await cardPaste.tap();
    await page.waitForFunction(()=>document.querySelector('#cvCardPasteHint').textContent.includes('скрепк'));
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),$('#btnCardFile').tap()]);
    assert.equal(await chooser.element().getAttribute('id'),'cvCardFile');
    await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'read',{configurable:true,value:undefined}));
    await commentPaste.tap();
    await page.waitForFunction(()=>document.querySelector('#cvCommentPasteHint').textContent.includes('скрепк'));
    assert.equal(writes.length,2);

    // A delayed read can't upload to a different/reopened card or duplicate a second tap.
    await cdp.send('Browser.setPermission',{...permission,setting:'granted'});
    await putImage();
    await page.evaluate(()=>{
      const original=Object.getPrototypeOf(navigator.clipboard).read.bind(navigator.clipboard);
      window.clipCalls=0;
      Object.defineProperty(navigator.clipboard,'read',{configurable:true,value:()=>{
        window.clipCalls++;const data=original();return new Promise(r=>{window.finishRead=()=>r(data);});
      }});
    });
    await cardPaste.tap();
    assert.ok(await cardPaste.isDisabled());
    const box=await cardPaste.boundingBox();await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
    assert.equal(await page.evaluate(()=>window.clipCalls),1);
    await $('#btnCloseCardView').tap();
    await page.evaluate(()=>window.finishRead());
    await page.evaluate(()=>new Promise(r=>setTimeout(r,100)));
    assert.equal(writes.length,2);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile touch clipboard: direct, staged, text-only, OS denied, unsupported, file chooser, repeat tap, close in flight');
  }finally{await context.close();}
}
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
try{for(const width of [320,390,1280])await run(browser,width);await mobile(browser);}finally{await browser.close();}})().catch(err=>{console.error(err);process.exitCode=1;});
