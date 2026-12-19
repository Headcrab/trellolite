// Invoked by TestAttachmentContracts with an isolated database and a disposable session.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const [base,code]=process.argv.slice(2);
if(new URL(base).hostname!=='127.0.0.1')throw Error('local fixture required');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BIN||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
  try{
   for(const width of [320,390,1280]){
    const page=await browser.newPage({viewport:{width,height:844},locale:'ru',hasTouch:width<500});
    page.setDefaultTimeout(6500);
    const broken=[];page.on('pageerror',err=>broken.push(String(err)));
    await page.context().addCookies([{url:base,name:'trellolite_sess',value:process.env.TL_FILE_FIXTURE_SESSION}]);
    const go=()=>page.goto(base+'/?card='+code,{waitUntil:'domcontentloaded'});await go();
    const dialog=page.locator('#dlgCardView[open]');await dialog.waitFor({timeout:7000});
    const name='пиксель-'+width+'.png',data=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVQAAAABJRU5ErkJggg==','base64');
    await page.locator('#cvCardFile').setInputFiles({name,mimeType:'image/png',buffer:data});
    const list=page.locator('#cvFiles');await list.getByRole('link',{name}).waitFor();
    const cardFile=list.locator('.attachment-row').filter({has:page.getByRole('link',{name,exact:true})});
    await cardFile.locator('summary').click();await page.waitForFunction(()=>document.querySelector('#cvFiles img')?.naturalWidth===1);
    const download=page.waitForEvent('download');await list.getByRole('link',{name}).click();assert.equal((await download).suggestedFilename(),name);
    // A little PCM WAV with a known 250ms duration; a real media element must decode it.
    const wav=Buffer.alloc(44+4000);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(4000,40);
    const file=page.locator('#cvCommentFile'), composer=page.locator('#cvCommentText'), add=page.locator('#btnAddComment');
    const chip=page.locator('#cvCommentChip'), status=page.locator('#cvCommentFileStatus');
    const upload=(name,buffer,mimeType)=>file.setInputFiles({name,buffer,mimeType});
    const isStage=r=>r.request().method()==='POST'&&r.url().endsWith('/attachment-drafts');
    const isDelete=r=>r.request().method()==='DELETE'&&r.url().includes('/attachment-drafts/');
    const stage=async(name,buffer,mimeType)=>{
      const [r]=await Promise.all([page.waitForResponse(isStage),upload(name,buffer,mimeType)]);
      assert.equal(r.status(),201);
      await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('проверен'));
      return r.json();
    };
    const discard=async click=>{
      const [r]=await Promise.all([page.waitForResponse(isDelete),click()]);
      assert.equal(r.status(),204);
      return r.url();
    };
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const button=page.locator('#btnCommentFile');
    const chooser=page.waitForEvent('filechooser');await button.press('Enter');
    await (await chooser).setFiles({name:'cancel.png',mimeType:'image/png',buffer:data});
    await page.waitForFunction(()=>document.querySelector('#cvCommentThumb')?.naturalWidth===1);
    assert.equal(await chip.locator('bdi').innerText(),'cancel.png');
    const removed=await discard(()=>page.locator('#btnRemoveCommentFile').click());
    assert.ok(await chip.isHidden());
    const inaccessible=await page.request.post(removed+'/commit',{data:{body:'should not exist'}});
    assert.equal(inaccessible.status(),404);

    await stage('close.pdf',Buffer.from('%PDF-1.7'),'application/pdf');
    await discard(()=>page.locator('#btnCloseCardView').click());await dialog.waitFor({state:'hidden'});await go();await dialog.waitFor();
    await stage('reload.txt',Buffer.from('temporary'),'text/plain');
    await go();await dialog.waitFor();assert.ok(await chip.isHidden());

    const [invalid]=await Promise.all([page.waitForResponse(isStage),upload('invalid.png',Buffer.from('not image'),'image/png')]);
    assert.equal(invalid.status(),415);await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('не поддерживается'));
    assert.ok(await add.isDisabled());await page.locator('#btnRemoveCommentFile').click();
    await upload('oversize.txt',Buffer.alloc(8*1024*1024+1,65),'text/plain');
    await page.waitForFunction(()=>document.querySelector('#cvCommentFileStatus').textContent.includes('8 МиБ'));
    assert.ok(await add.isDisabled());await page.locator('#btnRemoveCommentFile').click();

    const wavName='sound-'+width+'.wav', unique='Отрывок '+width;
    await composer.fill(unique);
    const staged=await stage(wavName,wav,'audio/wav');
    assert.equal(await page.getByRole('link',{name:wavName}).count(),0);
    const commit=page.waitForResponse(r=>r.url().includes('/attachment-drafts/'+staged.id+'/commit'));
    await add.evaluate(el=>{el.click();el.click();});
    assert.equal((await commit).status(),201);
    const comments=page.locator('#cvComments li').filter({hasText:unique});
    await comments.getByRole('link',{name:wavName}).waitFor();
    assert.equal(await comments.count(),1);
    await comments.locator('summary').click();
    const audio=comments.locator('audio');
    const previewURL=await audio.getAttribute('src');
    const preview=await page.request.get(previewURL);
    assert.equal(preview.headers()['content-type'],'audio/wav');
    assert.deepEqual(await preview.body(),wav);
    // Decode the bytes with Chromium's audio decoder without relying on a
    // physical audio device or autoplay policies of the headless container.
    const decoded=await page.evaluate(async src=>{
      const data=await (await fetch(src)).arrayBuffer();
      const ctx=new OfflineAudioContext(1,8000,8000);
      return (await ctx.decodeAudioData(data)).duration;
    },previewURL);
    assert.equal(decoded,.25);

    const long='Я'.repeat(2100);
    await composer.fill(long);
    const report='report-'+width+'.txt';
    await stage(report,Buffer.from('fixture'),'text/plain');
    await add.click();
    const doc=page.locator('#cvComments li').filter({hasText:long}).filter({has:page.getByRole('link',{name:report})});
    await doc.getByRole('link',{name:report}).waitFor();
    assert.equal(await doc.locator('summary').count(),0);
    await go();await dialog.waitFor();
    await comments.getByRole('link',{name:wavName}).waitFor();
    await doc.getByRole('link',{name:report}).waitFor();
    assert.equal(await list.getByRole('link',{name:wavName}).count(),0);
    assert.deepEqual(broken,[]);console.log('Browser PASS',width,'PNG, WAV, document, Unicode, stage/remove/close/reload, limits and duplicate submission.');
    await page.close();
   }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
