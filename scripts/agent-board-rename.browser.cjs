// Offline UI fixture: no credentials, no real TrelloLite origin or writes.
// CHROMIUM_BIN=/path/to/chromium node scripts/agent-board-rename.browser.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const web = path.resolve(__dirname, '../web');
const origin = 'http://trellolite.invalid';
const mime = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.json':'application/json', '.png':'image/png', '.svg':'image/svg+xml' };
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN});
  try {
    for (const [locale, width] of [['en',1280], ['ru',390]]) {
      const ctx = await browser.newContext({locale, viewport:{width,height:800}});
      const page = await ctx.newPage();
      const failures = [];
      page.on('pageerror', e => failures.push(e.message));
      const board = {id:11, title:'Before', created_by:5};
      let snapshots = 0;
      await page.addInitScript(() => {
        window.EventSource = class {
          constructor(url){ if(url === "/api/boards/11/events") window.fixtureEvents = this; }
          close(){}
        };
      });
      await page.route('**/*', async route => {
        const url = new URL(route.request().url()), u = url.pathname;
        if(url.origin !== origin) return route.abort();
        if(u.startsWith('/api/')){
          assert.equal(route.request().method(),'GET');
          let data;
          if(u === '/api/auth/me') data = {user:{id:5,name:'Fixture',lang:locale}};
          else if(u === '/api/boards') data = [board];
          else if(u === '/api/boards/11/full'){ snapshots++; data = {board,lists:[],cards:{}}; }
          else if(u === '/api/me/board-folders') data = {};
          else data = [];
          return route.fulfill({json:data});
        }
        const file = u === '/' ? path.join(web,'index.html') : path.resolve(web, '.'+u.slice(4));
        if((u !== '/' && !u.startsWith('/web/')) || !file.startsWith(web+path.sep)) return route.abort();
        try { return await route.fulfill({body:await fs.readFile(file),contentType:mime[path.extname(file)] || 'application/octet-stream'}); }
        catch { return route.fulfill({status:404,body:''}); }
      });
      await page.goto(origin+'/?board=11');
      await page.waitForFunction(() => window.fixtureEvents?.onmessage && document.querySelector('#boardTitle')?.textContent === 'Before', null, {timeout:30000});
      const original = snapshots;
      board.title = 'Project <2>';
      await page.evaluate(() => window.fixtureEvents.onmessage({data:JSON.stringify({type:'board.updated',board_id:11,payload:{id:11}})}));
      await page.waitForFunction(name => ['#boardTitle','#boards [data-id="11"] .t'].every(selector => {
        const node = document.querySelector(selector);
        return node?.textContent === name && node.title === name;
      }),board.title,{timeout:6000});
      assert.equal(snapshots, original, 'should not refetch/reset the active board cards');
      assert.deepEqual(failures, []);
      await ctx.close();
      console.log('PASS remote rename refreshes sidebar and active heading:',locale,width);
    }
  } finally { await browser.close(); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
