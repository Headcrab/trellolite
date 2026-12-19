// Standalone UI regression: the real client, isolated fixtures, no production writes.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
const origin = 'https://fixture.invalid';
const web = path.resolve(__dirname, '../web');
const CREATED = '2026-12-17T06:05:00Z', REQUESTED = '2026-12-10T13:45:00Z';

async function scenario(browser, width, lang, glass) {
  const page = await browser.newPage({baseURL:origin, viewport:{width,height:800}, locale:lang, reducedMotion:'reduce'});
  page.setDefaultTimeout(4500);
  const cards = [{id:7, list_id:3, title:'R&D <QA>: ' + 'X'.repeat(95), code:'WEB-7', description:'**Ready**',
    created_at:CREATED, requested_at:REQUESTED, due_at:'2026-12-22T12:00:00Z'},
    {id:8,list_id:3,title:'Другой заголовок',code:'WEB-8',created_at:CREATED}];
  const board={id:1,title:'Board',created_by:2};
  const writes=[], errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({lang,glass})=>{
    localStorage.setItem('lang',lang);
    localStorage.setItem('trellolite.material',glass?'glass':'classic');
  },{lang,glass});
  await page.route('**/*', async route=>{
    const req=route.request(), url=new URL(req.url()), p=url.pathname;
    if(url.origin!==origin) return route.abort();
    if(p==='/' || p.startsWith('/web/')) return route.fulfill({path:path.join(web,p==='/'?'index.html':p.slice(5))});
    const payload={'/api/auth/me':{user:{id:2,lang}},'/api/boards':[board],'/api/boards/1/full':{board,lists:[{id:3,title:'Todo'}],cards:{3:cards}}};
    if(req.method()==='GET') return p.endsWith('/events')?route.fulfill({status:204}):route.fulfill({json:payload[p]??[]});
    const data=req.postDataJSON(); writes.push({p,data});
    if(p==='/api/cards/7' && req.method()==='PATCH') return route.fulfill({json:Object.assign(cards[0],data)});
    if(p==='/api/lists/3/cards' && req.method()==='POST') return route.fulfill({json:{id:9,...data}});
    throw Error('Unexpected write: '+p);
  });
  const $=s=>page.locator(s);
  const open=async id=>{await $('.card[data-id="'+id+'"] > .title').dblclick();await $('#dlgCardView[open]').waitFor();};
  const fits=async id=>assert.ok(await $(id).evaluate(e=>e.scrollWidth<=e.clientWidth+1),id+' overflows at '+width);
  try {
    await page.goto('/?board=1');
    await open(7);
    assert.equal(await $('#dlgCardViewHeading').textContent(),cards[0].title);
    assert.equal(await $('#cvTitle').inputValue(),cards[0].title);
    assert.equal(await $('#cvCreatedAt').getAttribute('datetime'),CREATED);
    assert.equal(await $('#cvRequestedTime').getAttribute('datetime'),REQUESTED);
    assert.ok(await $('#cvCreatedAt').isVisible() && await $('#cvRequestedTime').isVisible());
    assert.equal(await $('#cardRequestedAt,#cvRequestedAt').count(),0);
    assert.ok(await $('#cvDescriptionPreview strong').isVisible());
    assert.equal(await $('#btnEditCardTitle').getAttribute('aria-label'),lang==='ru'?'Изменить заголовок':'Edit title');
    assert.equal(await $('#cvTitle').isVisible(),false);
    await fits('#dlgCardView');
    if(process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,'card-view-'+width+'.png')});
    await $('#btnEditCardTitle').click();
    await $('#cvTitle').fill('Changed title');
    await $('#cvDueAt').click(); await $('#btnDtClear').click();
    await $('#btnSaveCardView').click(); await $('#dlgCardView').waitFor({state:'hidden'});
    assert.deepEqual(writes[0],{p:'/api/cards/7',data:{title:'Changed title',due_at:''}});
    assert.equal(cards[0].created_at,CREATED); assert.equal(cards[0].requested_at,REQUESTED);
    await open(8); assert.equal(await $('#dlgCardViewHeading').textContent(),cards[1].title);
    assert.equal(await $('#cvRequestedTime').isVisible(),false); assert.equal(await $('#cvRequestedTime').getAttribute('datetime'),null);
    await $('#btnSaveCardView').click(); await $('#dlgCardView').waitFor({state:'hidden'});
    assert.equal(writes.length,1,'viewing a historical card must not write anything');
    await $('.btn-add-card').first().click(); await $('#dlgCard[open]').waitFor();
    assert.ok(await $('#cardDescription').isVisible());
    assert.equal(await $('#dlgCard time').count(),0); await fits('#dlgCard');
    assert.ok(await page.getByRole('textbox',{name:lang==='ru'?'Заголовок':'Title',exact:true}).isVisible());
    if(process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,'card-new-'+width+'.png')});
    await $('#cardTitle').fill('New card'); await $('#formCard button[type=submit]').click();
    await $('#dlgCard').waitFor({state:'hidden'});
    assert.deepEqual(writes[1],{p:'/api/lists/3/cards',data:{title:'New card',description:'',description_is_md:true}});
    assert.deepEqual(errors,[]); console.log('PASS',width,lang,glass?'glass':'classic');
  } finally { await page.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage']});
  try {for(const config of [[1280,'en',false],[390,'ru',true],[320,'en',true]]) await scenario(browser,...config);}
  finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
