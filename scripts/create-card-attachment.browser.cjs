// Invoked by TestCreateCardWithAttachment. Never accepts a non-fixture origin.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const [base,board]=process.argv.slice(2);
assert.equal(new URL(base).hostname,'127.0.0.1');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVQAAAABJRU5ErkJggg==','base64');
async function run(browser,width){
  const page=await browser.newPage({viewport:{width,height:810},locale:'ru',hasTouch:width<500,reducedMotion:'reduce'});
  page.setDefaultTimeout(7000);
  await page.addInitScript(mode=>localStorage.setItem('trellolite.material',mode),width===390?'glass':'classic');
  const $=s=>page.locator(s), keys=[], errors=[], writes=[];
  await page.context().addCookies([{url:base,name:'trellolite_sess',value:process.env.TL_FILE_FIXTURE_SESSION}]);
  page.on('pageerror',e=>errors.push(e.message));
  const isCreate=r=>r.method()==='POST'&&/\/api\/lists\/\d+\/cards$/.test(new URL(r.url()).pathname);
  page.on('request',r=>{if(isCreate(r))keys.push(r.headers()['idempotency-key']);if(r.method()==='POST'&&/\/(attachments|attachment-drafts)$/.test(new URL(r.url()).pathname))writes.push(r.url());});
  const go=()=>page.goto(base+'/?board='+board);
  const form=$('#formCard'), dialog=$('#dlgCard'), title=$('#cardTitle'), attach=$('#btnNewCardFile'), save=form.locator('button[type=submit]');
  const paste=$('#btnNewCardPaste'), hint=$('#newCardPasteHint');
  const writeImage=async()=>page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    await navigator.clipboard.write([new ClipboardItem({'image/png':image})]);
  });
  const clipName=async()=>{
    await page.waitForFunction(()=>document.querySelector('#newCardFileThumb')?.naturalWidth===1);
    const name=await $('#newCardFilename').innerText();assert.match(name,/^screenshot-\d+\.png$/);
    return name;
  };
  const open=async()=>{await $('.btn-add-card').first().press('Enter');await dialog.waitFor();};
  const choose=async(name,mimeType,buffer)=>{
    const chooser=page.waitForEvent('filechooser');
    if(width===390)await attach.tap();else await attach.press('Enter');
    await (await chooser).setFiles({name,mimeType,buffer});
  };
  const pngName='образец-длинное-имя-файла-снимка-экрана-'+width+'.png', cardTitle='Новая с файлом '+width;
  async function pendingThumb(){
    await page.waitForFunction(()=>document.querySelector('#newCardFileThumb')?.naturalWidth===1);
    assert.match(await $('#newCardFileThumb').getAttribute('src'),/^blob:/);
    assert.equal(await $('#newCardFilename').innerText(),pngName);
  }
  try{
    await go();await open();
    const geometry=loc=>loc.evaluate(el=>{
      const css=getComputedStyle(el), b=el.getBoundingClientRect(), icon=el.querySelector('svg')?.getBoundingClientRect();
      if(icon && (Math.abs((b.left+b.right-icon.left-icon.right)/2)>1 || Math.abs((b.top+b.bottom-icon.top-icon.bottom)/2)>1)) throw Error('off-center icon');
      return [el.offsetWidth,el.offsetHeight,css.borderTopWidth,css.borderRadius];
    });
    assert.equal(await paste.count(),1,'new-card form must expose the clipboard action');
    const newGeometry=await geometry(attach);
    assert.deepEqual(await geometry(paste),newGeometry);
    assert.equal(await paste.locator('use').getAttribute('href'),'#i-clipboard');
    assert.equal(await paste.getAttribute('title'),await paste.getAttribute('aria-label'));
    assert.ok((await paste.getAttribute('aria-label')).length);
    const pb=await paste.boundingBox(), ab=await attach.boundingBox();
    assert.ok(Math.abs(pb.y-ab.y)<1&&pb.x>ab.x&&pb.x-ab.x-ab.width<10,'actions must be adjacent');
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:base});
    await page.evaluate(()=>navigator.clipboard.writeText('Обычный текст'));
    await title.focus();await title.press('Control+v');assert.equal(await title.inputValue(),'Обычный текст');
    await paste.press('Enter');await page.waitForFunction(()=>document.getElementById('newCardPasteHint').textContent.length>0);
    assert.ok(await $('#newCardFileChip').isHidden());
    assert.equal(await title.evaluate(el=>{const d=new DataTransfer();d.setData('text/html','<b>x</b>');return el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:d}));}),true);
    await writeImage();await title.press('Control+v');await clipName();
    await $('#btnRemoveNewCardFile').press('Enter');
    if(width===390){
      const real=await page.evaluateHandle(()=>navigator.clipboard.read.bind(navigator.clipboard));
      await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'read',{configurable:true,value:()=>{throw new DOMException('Denied','NotAllowedError')}}));
      await paste.tap();await hint.waitFor();assert.ok((await hint.innerText()).includes('скрепк'));
      await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'read',{value:undefined,configurable:true}));
      await paste.tap();assert.ok((await hint.innerText()).includes('скрепк'));
      await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'read',{configurable:true,value:()=>new Promise(resolve=>{window.finishRead=resolve;window.reads=(window.reads||0)+1;})}));
      await paste.evaluate(el=>el.click());assert.equal(await page.evaluate(()=>window.reads||0),0,'synthetic click cannot read');
      await paste.tap();assert.ok(await save.isDisabled());assert.ok(await paste.isDisabled());
      await form.evaluate(form=>form.requestSubmit());assert.equal(keys.length,0);
      await $('#btnCancelCardDialog').tap();await page.waitForFunction(()=>!document.querySelector('#formCard').dataset.listId);await open();
      await page.evaluate(()=>window.finishRead([{types:['image/png'],getType:async()=>new Blob(['x'],{type:'image/png'})}]));
      assert.ok(await $('#newCardFileChip').isHidden(),'stale read cannot cross drafts');
      await page.evaluate(real=>Object.defineProperty(navigator.clipboard,'read',{configurable:true,value:real}),real);
      await real.dispose();
    }
    assert.equal(newGeometry[0],newGeometry[1],'attachment trigger must stay square, not inherit footer min-width');
    assert.ok(newGeometry[0]>=32 && newGeometry[0]<=44);
    assert.equal(await $('.new-card-attachment .attachment-label').innerText(),'Вложения');
    assert.ok(await $('#newCardFile').isHidden());
    assert.equal(await attach.locator('use').getAttribute('href'),await $('#btnCardFile use').getAttribute('href'));
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await title.fill('Не создавать '+width);
    await choose(pngName,'image/png',png);await pendingThumb();
    assert.equal(keys.length,0,'selecting a file must stay local');
    const remove=$('#btnRemoveNewCardFile');
    assert.deepEqual(await geometry(remove),newGeometry,'remove and attach have the same compact button frame');
    assert.ok(await $('#newCardFileChip').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'long filename does not push removal outside chip');
    assert.ok(await $('.new-card-attachment').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await attach.focus();await page.keyboard.press('Tab');assert.ok(await paste.evaluate(el=>document.activeElement===el));
    await page.keyboard.press('Tab');assert.ok(await remove.evaluate(el=>document.activeElement===el));
    await $('#btnRemoveNewCardFile').press('Enter');assert.ok(await $('#newCardFileChip').isHidden());
    assert.ok(await attach.evaluate(el=>document.activeElement===el),'focus returns to the picker after removal');
    if(width===320){
      await $('#newCardFile').evaluate(el=>{
        const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(8*1024*1024+1)],'too-large.txt',{type:'text/plain'}));
        el.files=dt.files;el.dispatchEvent(new Event('change'));
      });
      await page.waitForFunction(()=>document.getElementById('newCardFileStatus').textContent.includes('8 МиБ'));
      await save.press('Enter');assert.equal(keys.length,0);
      await $('#btnRemoveNewCardFile').press('Enter');
    }
    if(width===390)await paste.tap();else await paste.press('Enter');await clipName();
    if(width===390)await title.press('Escape');else await $('#btnCancelCardDialog').press('Enter');
    await dialog.waitFor({state:'hidden'});
    // The close event runs asynchronously and clears dataset.listId. Wait for
    // teardown before reopening, or that handler can clear the new form.
    await page.waitForFunction(()=>!document.querySelector('#formCard').dataset.listId);
    assert.equal(keys.length,0,'cancel must not create a file or card');
    assert.equal(await page.getByText('Не создавать '+width,{exact:true}).count(),0);
    await open();assert.ok(await $('#newCardFileChip').isHidden());
    await title.fill(cardTitle);
    if(width===1280){
      await choose('bad.png','image/png',Buffer.from('not an image'));
      await page.waitForFunction(()=>document.querySelector('#newCardFilename').textContent==='bad.png');
      const [response]=await Promise.all([page.waitForResponse(r=>isCreate(r.request())),save.press('Enter')]);
      assert.equal(response.status(),415);
      await page.waitForFunction(()=>document.getElementById('cardFormStatus').textContent.includes('не поддерживается'));
      assert.ok(await dialog.isVisible());
    }
    let saved=pngName;
    if(width===390||width===1280){await writeImage();if(width===390)await paste.tap();else await paste.press('Enter');saved=await clipName();}
    else {await choose(pngName,'image/png',png);await pendingThumb();}
    assert.deepEqual(writes,[],'nothing sent to attachment endpoints');
    let lost=false;
    await page.route('**/api/lists/*/cards',async route=>{
      if(!isCreate(route.request())||lost)return route.continue();
      lost=true;
      const result=await route.fetch();
      assert.equal(result.status(),201,'server created both before response was lost');
      return route.abort('failed');
    });
    await save.evaluate(el=>{el.click();el.click()});
    await page.waitForFunction(()=>document.getElementById('cardFormStatus').textContent.includes('Повтор'));
    assert.ok(await title.evaluate(el=>!!el.closest('[inert]')));
    const [replay]=await Promise.all([page.waitForResponse(r=>isCreate(r.request())&&r.status()===204),save.press('Enter')]);
    assert.equal(replay.headers()['idempotency-replayed'],'true');
    assert.equal(keys.at(-1),keys.at(-2));assert.ok(keys.at(-1));
    assert.equal(keys.length,width===1280?3:2,'double click must not post twice');
    await dialog.waitFor({state:'hidden'});
    await go();const created=$('.card > .title').filter({hasText:cardTitle});
    await created.waitFor();assert.equal(await created.count(),1);
    await created.press('Enter');await $('#dlgCardView[open]').waitFor();
    assert.deepEqual(newGeometry,await geometry($('#btnCardFile')),'new and existing card use the same attachment button');
    const file=$('#cvFiles').getByRole('link',{name:saved,exact:true});await file.waitFor();
    const bytes=await (await page.request.get(new URL(await file.getAttribute('href'),base).href)).body();
    assert.deepEqual(saved===pngName?bytes:bytes.subarray(0,8),saved===pngName?png:png.subarray(0,8));
    assert.deepEqual(errors,[]);
    console.log('PASS new card attachment',width,'local thumbnail, removal/cancel, confirm-safe retry and private file read-back');
  }finally{await page.close();}
}
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
try{for(const width of [320,390,1280])await run(browser,width);}finally{await browser.close();}})().catch(err=>{console.error(err);process.exitCode=1;});
