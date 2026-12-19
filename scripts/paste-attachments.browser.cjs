// Run only against a test PostgreSQL/HTTP fixture, never the production app.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const [base,code]=process.argv.slice(2);
assert.equal(new URL(base).hostname,'127.0.0.1');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVQAAAABJRU5ErkJggg==';
async function run(browser,width){
  const page=await browser.newPage({viewport:{width,height:820},locale:'ru',hasTouch:width<500});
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
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
try{for(const width of [320,390,1280])await run(browser,width);}finally{await browser.close();}})().catch(err=>{console.error(err);process.exitCode=1;});
