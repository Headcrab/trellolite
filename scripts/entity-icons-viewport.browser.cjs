// Exercised by TestEntityIcons against the real, disposable HTTP/DB fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');

module.exports=async function viewportCases(browser,f,outDir){
  const base=new URL(f.url);assert.equal(base.hostname,'127.0.0.1');
  for(const [width,height,locale,theme] of [[390,700,'ru','dark'],[360,520,'en','light'],[320,320,'ru','light'],[740,360,'en','dark']]){
    const ctx=await browser.newContext({baseURL:f.url,viewport:{width,height},isMobile:true,hasTouch:true,locale,colorScheme:theme});
    try{
      await ctx.route('**/*',r=>new URL(r.request().url()).origin===base.origin?r.continue():r.abort());
      await ctx.addCookies([{name:f.cookie,value:f.owner,url:f.url}]);
      const p=await ctx.newPage();p.setDefaultTimeout(12000);
      await p.goto('/?board='+f.board);await p.locator(`.card[data-id="${f.card}"]`).waitFor({state:'attached'});
      await p.waitForFunction(()=>typeof catalogSSE!=='undefined'&&catalogSSE?.readyState===1);
      const open=p.locator('#btnBoardIcon');
      await open.click();await p.locator('#objectIconPicker[open]').waitFor();
      assert.equal(await p.locator('#objectIconHeading').textContent(),locale==='ru'?'Пиктограмма доски: Legacy board':'Board icon: Legacy board');

      const geo=async()=>p.evaluate(()=>{
        function rect(el){
          const {x,y,right,bottom,width,height}=el.getBoundingClientRect();
          return {x,y,right,bottom,width,height,hit:el.contains(document.elementFromPoint(x+width/2,y+height/2))};
        }
        const dialog=document.querySelector('#objectIconPicker');
        return {heading:rect(dialog.querySelector('h2')),save:rect(dialog.querySelector('#objectIconSave')),
          cancel:rect([...dialog.querySelectorAll('.icon-footer button')].find(b=>b.id!=='objectIconSave'&&b.id!=='objectIconReset')),
          dialog:rect(dialog),scroll:dialog.scrollTop,focus:document.activeElement.id,
          screen:{w:innerWidth,h:visualViewport.height,top:visualViewport.offsetTop}};
      });
      async function expectReachable(expectsTouchFocus=false){
        await p.waitForTimeout(180);
        const g=await geo(),{save,cancel,heading,screen}=g;
        assert.ok(Math.abs(cancel.y-save.y)<1,'primary and cancel should not wrap apart '+JSON.stringify(g));
        for(const el of [save,cancel,heading]){
          assert.ok(el.x>=0&&el.right<=screen.w+1&&el.y>=screen.top-1&&el.bottom<=screen.top+screen.h+1&&el.hit,'clipped/covered control '+JSON.stringify(g));
        }
        assert.ok(save.height>=44&&cancel.height>=44);
        assert.equal(g.scroll,0,'only content may scroll');
        if(expectsTouchFocus)assert.equal(g.focus,'objectIconHeading','opening the picker must not immediately open a keyboard');
        return g;
      }
      const initial=await expectReachable(true);
      if(outDir){await fs.mkdir(outDir,{recursive:true});await p.screenshot({path:path.join(outDir,`picker-${width}x${height}-${locale}-${theme}.png`)})}
      const v=await p.evaluate(async()=>{
        const c=document.querySelector('.icon-picker-content'),g=document.querySelector('#objectIconGrid');
        g.scrollTop=g.scrollHeight;const gridScrolled=g.scrollTop;g.scrollTop=0;
        c.scrollTop=c.scrollHeight;return {gridScrolled,gridHeight:g.clientHeight,contentScrolled:c.scrollTop,contentOverflow:c.scrollHeight-c.clientHeight};
      });assert.ok(v.gridScrolled>0&&v.gridHeight>=56,'catalog needs at least one usable row');
      if(v.contentOverflow>1)assert.ok(v.contentScrolled>0,'overflowing content should scroll independently');
      await expectReachable();
      const search=p.locator('#objectIconSearch');await search.tap();await search.fill('plc');
      assert.ok(Math.abs((await expectReachable()).save.y-initial.save.y)<1,'filtering must not move the action bar');
      // Active search; simulate a mobile browser which relayouts for its IME.
      await p.setViewportSize({width,height:Math.min(height,300)});
      await expectReachable();await p.locator('#objectIconGrid button[data-icon=plc]').tap();
      await p.locator('.icon-swatch[data-tint="#16a34a"]').tap();
      const g=await expectReachable();
      await p.touchscreen.tap(g.save.x+g.save.width/2,g.save.y+g.save.height/2);
      await p.locator('#objectIconPicker').waitFor({state:'detached'});
      const read=async()=>(await (await p.request.get('/api/boards/'+f.board+'/full')).json()).board;
      await p.waitForFunction(()=>document.querySelector('#boardTitle > .object-glyph[data-icon=plc]'));
      assert.equal((await read()).icon,'plc');assert.equal((await read()).icon_color,'#16a34a');
      await p.setViewportSize({width,height});await open.click();await expectReachable(true);
      // Chromium on desktop cannot present an Android keyboard. Exercise the
      // visual-only resize/scroll contract separately while CSS layout is tall.
      const original=await p.evaluate(()=>innerHeight);
      await p.evaluate(()=>{Object.defineProperty(visualViewport,'height',{configurable:true,value:270});Object.defineProperty(visualViewport,'offsetTop',{configurable:true,value:18});visualViewport.dispatchEvent(new Event('resize'));visualViewport.dispatchEvent(new Event('scroll'));});
      assert.equal(await p.evaluate(()=>innerHeight),original);
      await expectReachable();
      await p.evaluate(()=>{delete visualViewport.height;delete visualViewport.offsetTop;visualViewport.dispatchEvent(new Event('resize'));});
      const session=await ctx.newCDPSession(p);
      await session.send('Emulation.setPageScaleFactor',{pageScaleFactor:1.5});
      await p.waitForFunction(()=>visualViewport.scale>1.1&&!document.querySelector('#objectIconPicker').style.getPropertyValue('--icon-vh'));
      await session.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
      await expectReachable();
      // Cancel must leave persisted data untouched; reset must still work.
      await p.locator('#objectIconGrid button[data-icon=clock]').tap();
      await p.locator('.icon-footer button:not(#objectIconSave)').tap();
      await p.locator('#objectIconPicker').waitFor({state:'detached'});assert.equal((await read()).icon,'plc');
      await open.click();await p.locator('#objectIconReset').tap();await p.locator('#objectIconPicker').waitFor({state:'detached'});
      await p.waitForFunction(()=>!document.querySelector('#boardTitle > .object-glyph')); assert.ok(!(await read()).icon);
      // Long literal titles remain accessible and cannot push actions out of
      // a short viewport, nor can title text become markup.
      const longTitle='<img src=x onerror=alert(1)> '+('Long title / длинный заголовок ').repeat(20);
      await p.evaluate(title=>{void objectIcons.choose({id:999,code:'TEST-999',title},'card')},longTitle);
      const expected=(locale==='ru'?'Пиктограмма карточки: ':'Card icon: ')+'TEST-999 · '+longTitle;
      assert.equal(await p.locator('#objectIconHeading').textContent(),expected);
      assert.equal(await p.locator('#objectIconHeading').getAttribute('title'),expected);
      assert.equal(await p.locator('#objectIconHeading img').count(),0);
      await expectReachable(true);
      await p.locator('.icon-footer button:not(#objectIconSave)').tap();
      await p.locator('#objectIconPicker').waitFor({state:'detached'});
      console.log(`PASS picker ${width}x${height}, ${locale}/${theme}: visible title and two 44px+ actions, scroll, keyboard-height and visual-only resize, browser zoom, touch save/re-read, cancel/reset`);
    }finally{await ctx.close()}
  }
};
