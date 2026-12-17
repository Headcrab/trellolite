// Run against a disposable local TrelloLite + PostgreSQL fixture only, never live.
// Requires Playwright/Chromium, and two verified test accounts (ru and en
// @example.invalid with respective language settings) in that fixture.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const baseURL='http://127.0.0.1:18327';
const draft='  # Plan\n**bold** and *italic* & <text>\n- [Link](https://example.org/a_b?x=1&y=2)\n> note\n`code`\n';
const check = (state,note) => { assert.ok(state,note); ++n; };
let n=0;
async function run(browser, width, height, lang, glass, touch) {
  const theme=glass?'light':'dark', tag=[width,height,lang,glass?'glass':'classic',touch?'touch':'mouse'].join('-');
  const page=await browser.newPage({baseURL,viewport:{width,height},hasTouch:touch,isMobile:touch,locale:lang});
  const errors=[], patches=[];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.method()==='PATCH') patches.push(r.postDataJSON()); });
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s);
  const click=async s=>touch ? $(s).tap() : $(s).click();
  const visible=async s=>$(s).waitFor({state:'visible'});
  const hidden=async s=>$(s).waitFor({state:'hidden'});
  const shot=async name=>{ if(process.env.SHOTS) await page.screenshot({path:process.env.SHOTS+'/'+tag+'-'+name+'.png'}); };
  try {
    await page.addInitScript(({theme,glass})=>{
      localStorage.setItem('theme',theme);
      localStorage.setItem('trellolite.material', glass?'glass':'classic');
    },{theme,glass});
    const post=async (path,data)=>{
      const r=await page.request.post('/api/'+path,{data,maxRedirects:0});
      if(!r.ok()) throw Error('POST '+path+' '+r.status()+': '+await r.text());
      return r.json();
    };
    const get=async path=>(await page.request.get('/api/'+path)).json();
    await post('auth/login',{email:lang+'@example.invalid',password:process.env.TL_FIXTURE_PASSWORD});
    const b=await post('boards',{title:'Markdown '+tag});
    const l=await post('boards/'+b.id+'/lists',{title:'Work'});
    const old=await post('lists/'+l.id+'/cards',{title:'Legacy',description:'**legacy** & text  ',description_is_md:false});
    const empty=await post('lists/'+l.id+'/cards',{title:'Empty',description:''});
    const cards=async()=>get('lists/'+l.id+'/cards');
    const lookup=async id=>(await cards()).find(c=>c.id===id);
    const open=async c=>{
      const title='.card[data-id="'+c.id+'"] > .title';
      if(touch){ await click(title); await click(title); } else await $(title).dblclick();
      await visible('#cvDescriptionPreview');
      await page.waitForFunction(()=>!document.getElementById('cvAssigneeTrigger').disabled);
      await page.waitForTimeout(200); // allow opening animation to settle before measuring
    };
    const inspectGuide=async pfx=>{
      const tip=pfx+' .md-tip', info=pfx+' .md-info';
      if(touch) await click(info); else await $(info).hover();
      await visible(tip);
      check(await $(tip+' code').count()===8, 'eight examples');
      check((await $(tip).textContent()).includes(lang==='ru'?'Курсив':'Italic'),'translated examples');
      const bounds=await $(tip).boundingBox();
      check(bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=width+1 && bounds.y+bounds.height<=height+1,'guide in viewport: '+JSON.stringify(bounds));
      check(await $(tip).evaluate(e=>e.scrollWidth<=e.clientWidth+1),'no overflow');
      check(await $(info).getAttribute('aria-describedby')===await $(tip).getAttribute('id'),'tooltip linked');
      await shot(pfx.slice(1)+'-help');
      if(touch) { await click(info); await hidden(tip); }
      else {
        await page.mouse.move(1,1); await hidden(tip);
        await $(pfx+' .md-toggle').focus(); await page.keyboard.press('Tab'); await visible(tip);
        await page.keyboard.press('Escape'); await hidden(tip);
        check(await $(pfx).isVisible(),'Escape dismisses only the hint');
      }
    };
    await page.goto('/?board='+b.id);
    await open(old);
    check(await $('html').getAttribute('lang')===lang,'correct language');
    check((await $('html').getAttribute('data-material')==='glass')===glass,'correct material');
    check(await $('#cvDescription').isHidden(),'legacy defaults to preview');
    check(await $('#cvDescriptionPreview strong').textContent()==='legacy','legacy rendered');
    check(await $('#cvDescriptionPreview').textContent()==='legacy & text  ','no double escaping');
    check(await $('#cvMdToggle').getAttribute('aria-label')===(lang==='ru'?'Редактировать описание':'Edit description'),'edit action');
    await inspectGuide('#dlgCardView');
    const before=await $('#cvMdToggle').boundingBox();
    await click('#cvMdToggle'); await visible('#cvDescription');
    if(!touch) await page.mouse.move(1,1);
    await page.waitForTimeout(260); // compare at rest, outside the Liquid Glass press effect
    const after=await $('#cvMdToggle').boundingBox();
    check(Math.abs(before.y-after.y)<1 && Math.abs(before.x-after.x)<1,'stable button position '+JSON.stringify({before,after}));
    check(await $('#cvDescription').inputValue()===old.description,'raw source');
    check(await $('#cvDescription').evaluate(e=>document.activeElement===e),'editor focused');
    await click('#btnSaveCardView'); await hidden('#dlgCardView');
    check(patches.length===0,'switching does not rewrite legacy markdown flag');
    await open(old);
    await click('#cvMdToggle');
    await $('#cvDescription').fill(draft);
    await click('#cvMdToggle'); await visible('#cvDescriptionPreview');
    check(await $('#cvDescriptionPreview h1').textContent()==='Plan','heading');
    check(await $('#cvDescriptionPreview a').getAttribute('href')==='https://example.org/a_b?x=1&y=2','link');
    check(await $('#cvDescriptionPreview text').count()===0,'raw HTML is inert');
    await shot('preview');
    await click('#cvMdToggle');
    check(await $('#cvDescription').inputValue()===draft,'draft preserved');
    await click('#btnSaveCardView'); await hidden('#dlgCardView');
    check(patches.length===1 && patches[0].description===draft && patches[0].description_is_md,'saved in edit mode');
    const saved=await lookup(old.id);
    check(saved.description===draft && saved.description_is_md,'stored source unchanged');
    await page.goto('/?card='+old.code); await visible('#cvDescriptionPreview');
    check(await $('#cvDescriptionPreview em').textContent()==='italic','deep link reopens as preview');
    await click('#cvMdToggle'); await $('#cvDescription').fill('discard');
    await click('#btnCloseCardView');
    await open(empty);
    check((await $('#cvDescriptionPreview').textContent()) ===(lang==='ru'?'Нет описания':'No description'),'empty card preview');
    await click('#cvMdToggle');
    check(await $('#cvDescription').inputValue()==='','no stale draft');
    await $('#cvDescription').fill('**Late note**'); await click('#cvMdToggle'); await click('#btnSaveCardView');
    await hidden('#dlgCardView');
    check((await lookup(empty.id)).description==='**Late note**','save from preview');
    await click('.btn-add-card'); await visible('#cardDescription');
    check(await $('#cardDescription').inputValue()==='' && await $('#cardDescriptionPreview').isHidden(),'new starts editing');
    check(await $('#cardMdToggle').getAttribute('title')===(lang==='ru'?'Предпросмотр Markdown':'Preview Markdown'),'preview action');
    await $('#cardTitle').fill('New');
    await $('#cardDescription').fill(draft);
    await inspectGuide('#dlgCard');
    await click('#cardMdToggle'); await visible('#cardDescriptionPreview');
    check(await $('#cardDescriptionPreview blockquote').textContent()==='note','new preview');
    await click('#formCard button[type=submit]'); await hidden('#dlgCard');
    const added=(await cards()).find(c=>c.title==='New');
    check(added.description===draft && added.description_is_md,'new saved from preview');
    await open(added); await click('#btnCloseCardView');
    await click('.btn-add-card'); await visible('#cardDescription');
    check(await $('#cardDescription').inputValue()==='','new reopened clean');
    await $('#cardTitle').fill('Next'); await $('#cardDescription').fill('*draft*');
    await click('#formCard button[type=submit]'); await hidden('#dlgCard');
    check((await cards()).find(c=>c.title==='Next').description_is_md,'new saved from edit');
    const share=await post('cards/'+added.id+'/share',{});
    await page.goto('/share/'+encodeURIComponent(share.token));
    check(await $('.desc strong').textContent()==='bold','shared card renders saved Markdown');
    check(errors.length===0,'page errors: '+JSON.stringify(errors));
    console.log('PASS',tag,'assertions so far',n);
  } catch (e) {
    console.error('FAIL',tag,errors);
    await shot('fail');
    throw e;
  } finally { await page.close(); }
}

(async()=>{
  assert.ok(process.env.TL_FIXTURE_PASSWORD,'Set TL_FIXTURE_PASSWORD for local test users.');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN, args:['--disable-dev-shm-usage','--disable-gpu']});
  try {
    for(const config of [[1280,900,'ru',false,false],[1024,720,'en',true,false],[390,844,'ru',true,true],[320,568,'en',false,true]]){
      await run(browser,...config);
    }
    console.log('Passed',n,'checks using',browser.version());
  } finally { await browser.close(); }
})();
