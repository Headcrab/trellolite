// Invoked by TestAttachmentContracts with an isolated database and a disposable session.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const [base,code]=process.argv.slice(2);
if(new URL(base).hostname!=='127.0.0.1')throw Error('local fixture required');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BIN||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},locale:'ru'});
    const broken=[];page.on('pageerror',err=>broken.push(String(err)));
    await page.context().addCookies([{url:base,name:'trellolite_sess',value:process.env.TL_FILE_FIXTURE_SESSION}]);
    const go=()=>page.goto(base+'/?card='+code,{waitUntil:'domcontentloaded'});await go();
    const dialog=page.locator('#dlgCardView[open]');await dialog.waitFor({timeout:7000});
    const name='пиксель.png',data=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVQAAAABJRU5ErkJggg==','base64');
    await page.locator('#cvCardFile').setInputFiles({name,mimeType:'image/png',buffer:data});
    const list=page.locator('#cvFiles');await list.getByRole('link',{name}).waitFor();
    await list.locator('summary').click();await page.waitForFunction(()=>document.querySelector('#cvFiles img')?.naturalWidth===1);
    const download=page.waitForEvent('download');await list.getByRole('link',{name}).click();assert.equal((await download).suggestedFilename(),name);
    // A little PCM WAV with a known 250ms duration; a real media element must decode it.
    const wav=Buffer.alloc(44+4000);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(4000,40);
    await page.locator('#cvCommentText').fill('Отрывок для прослушивания');
    await page.locator('#cvCommentFile').setInputFiles({name:'sound.wav',mimeType:'audio/wav',buffer:wav});
    await page.locator('#btnAddComment').click();const cm=page.locator('#cvComments li').filter({hasText:'Отрывок для прослушивания'});await cm.getByRole('link',{name:'sound.wav'}).waitFor();
    await cm.locator('summary').click();
    const duration=await cm.locator('audio').evaluate(async el=>{el.muted=true;await el.play();return el.duration;});assert.equal(duration,.25);
    await go();await dialog.waitFor();await list.getByRole('link',{name}).waitFor();await cm.getByRole('link',{name:'sound.wav'}).waitFor();
    assert.equal(await list.getByRole('link',{name:'sound.wav'}).count(),0);
    assert.deepEqual(broken,[]);console.log('Browser PASS: authenticated card, upload, decoded PNG, download, atomic comment, decoded/played WAV, reload and ownership of UI sections.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
