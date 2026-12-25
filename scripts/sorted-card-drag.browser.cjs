// Isolated stand: real Chromium pointer/HTML drag events; intercepted app API with durable fixture state.
const { chromium }=require('playwright'), assert=require('node:assert/strict'), path=require('node:path');
async function run(browser,{touch,source,dest}){
 const page=await browser.newPage({baseURL:'https://board.test',viewport:{width:1100,height:740},hasTouch:touch,isMobile:touch,locale:'en'});
 const board={id:1,title:'Board',created_by:1}, lists=[3,4].map(id=>({id,title:'Column '+id}));
 const cards={3:[[31,'B'],[32,'A'],[33,'C']],4:[[41,'Z'],[42,'D']]};
 const errors=[],moves=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6000);page.setDefaultNavigationTimeout(40000);
 const full=()=>({board,lists,cards:Object.fromEntries(Object.entries(cards).map(([k,arr])=>[k,arr.map(([id,title],pos)=>({id,title,pos,priority:({31:2,32:2,33:4,41:3,42:1}[id]||0),list_id:+k,created_at:new Date(Date.UTC(2020,0,id)).toISOString()}))]))});
 await page.route('**/*',async r=>{
   const {origin,pathname:p}=new URL(r.request().url());if(origin!=='https://board.test')return r.abort();
   if(p==='/'||p.startsWith('/web/'))return r.fulfill({path:path.resolve(__dirname,'../web',p==='/'?'index.html':p.slice(5))});
   if(r.request().method()!=='GET'){
     if(p==='/api/cards/31/move'&&r.request().method()==='POST'){
       const body=r.request().postDataJSON();moves.push(body);
       const from=Object.values(cards).find(a=>a.some(c=>c[0]===31)),ix=from.findIndex(c=>c[0]===31);
       const [card]=from.splice(ix,1);cards[body.target_list_id].splice(body.new_index,0,card);
       return r.fulfill({json:{ok:true}});
     }
     errors.push('Unexpected write: '+p);return r.fulfill({status:403});
   }
   if(p==='/api/boards/1/full')return r.fulfill({json:full()});
   if(p==='/api/boards')return r.fulfill({json:[board]});if(p==='/api/auth/me')return r.fulfill({json:{user:{id:1,lang:'en'}}});
   if(p.endsWith('/events'))return r.fulfill({status:204});return r.fulfill({json:[]});
 });
 const $=s=>page.locator(s),menu=$('.ctx-menu'),card=id=>$('.card[data-id="'+id+'"]');
 const ids=list=>$('.cards[data-list-id="'+list+'"] > .card').evaluateAll(es=>es.map(e=>+e.dataset.id));
 await page.addInitScript(({source,dest})=>{
   localStorage.setItem('sidebarCollapsed','true');
   for(const [list,mode] of [[3,source],[4,dest]])if(mode!=='manual')localStorage.setItem('trellolite.list-sort.v1:1:1:'+list,mode);
 },{source,dest});
 const coord=async (loc,rx=.5,ry=.5)=>{const b=await loc.boundingBox();return {x:b.x+b.width*rx,y:b.y+b.height*ry};};
 let cdp;const send=(type,p)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:p?[p]:[]});
 async function start(){
   const handle=card(31).locator(touch?'> .card-dot':'> .title');const p=await coord(handle);
   if(touch){await send('touchStart',p);
     // Android may emit a native contextmenu on the handle before movement.
     // A stationary press on the card body is tested separately, not vetoed globally.
     await handle.dispatchEvent('contextmenu',{clientX:p.x,clientY:p.y});assert.ok(!await menu.isVisible(),'reserved drag handle opened a menu');
     await send('touchMove',{x:p.x+12,y:p.y+1});
   }else{await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x+14,p.y,{steps:5});}
   await $('#lists.card-dragging').waitFor();
 }
 async function drop(p){if(touch){await send('touchMove',p);await send('touchMove',{x:p.x+1,y:p.y});await send('touchEnd');}
   else{await page.mouse.move(p.x,p.y,{steps:10});await page.mouse.move(p.x+1,p.y);await page.mouse.up();}
   await $('#lists.card-dragging').waitFor({state:'hidden'});assert.ok(!await menu.isVisible(),'drag opened a menu');
 }
 try{
   await page.goto('/?board=1',{waitUntil:'domcontentloaded'});await card(31).waitFor();
   const title=card(31).locator('> .title');
   // The ordinary card context menu remains available.
   if(touch){cdp=await page.context().newCDPSession(page);await title.dispatchEvent('contextmenu',await coord(title));}
   else await title.click({button:'right'});
   await menu.waitFor();await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
   if(source!=='manual'){
     await start();await drop(await coord($('.list[data-id="3"] > .cards'),.70,.88));
     assert.deepEqual(moves,[],'sorted same-parent drop must not modify shared order');
   }
   await start();
   // Near the top of the first card, not in its central nesting target.
   const first=$('.list[data-id="4"] > .cards > .card').first();
   await drop(await coord(first,.5,.02));await $('.list[data-id="4"] .card[data-id="31"]').waitFor();
   assert.deepEqual(moves,[{target_list_id:4,new_index:dest==='manual'?0:2}]);
   await page.reload({waitUntil:'domcontentloaded'});await card(31).waitFor();
   assert.deepEqual(await ids(4),dest==='manual'?[31,41,42]:dest==='title'?[31,42,41]:dest==='priority'?[41,31,42]:[42,41,31]);
   assert.deepEqual(await ids(3),(source==='newest'||source==='priority')?[33,32]:[32,33]);
   if(dest!=='manual'){
     await $('.list[data-id="4"] .list-sort-reset').click();assert.deepEqual(await ids(4),[41,42,31]);
   }
   assert.deepEqual(errors,[]);console.log('PASS',touch?'touch':'mouse',source,'->',dest);
 }finally{await cdp?.detach();await page.close();}
}
(async()=>{const b=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
try{let errors=0;for(const touch of [false,true])for(const [source,dest] of [['title','newest'],['newest','manual'],['manual','title'],['manual','manual'],['priority','priority']]){
try{await run(b,{touch,source,dest});}catch(e){errors++;console.error('FAIL',touch?'touch':'mouse',source,'->',dest,e.message);}
}if(errors)process.exitCode=1;}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
