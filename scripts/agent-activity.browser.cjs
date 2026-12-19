// Real browser and navigation, with an isolated HTTP fixture for the account and audit API.
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {readFile} = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');
const web = path.resolve(__dirname, '../web');
const types = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.json':'application/json', '.png':'image/png'};
const agent = 'Agent-' + 'longname'.repeat(14);
const board = 'Board-' + 'longname'.repeat(14);
const events = [
  {name:'Fixture Fox', agent_id:9, action:'card.updated', resource_id:225, board_id:82, created_at:'2026-12-19T11:20:00Z'},
  {name:agent, agent_id:12, action:'card.updated', resource_id:228, board_id:82, created_at:'2026-12-19T11:10:00Z'},
];

async function scenario(browser, width, lang, theme) {
  let audit = events;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
    if(p === '/api/auth/me') return json({user:{id:2, name:'Fixture', lang, email_verified:true}});
    if(p === '/api/boards') return json([{id:82, title:board}]);
    if(p === '/api/me/agents/audit') return json(audit);
    if(p.startsWith('/api/')) return json([]);
    const file = path.resolve(web, p.startsWith('/web/') ? p.slice(5) : 'index.html');
    if(!file.startsWith(web + path.sep)) { res.writeHead(404).end(); return; }
    try {
      const contents = await readFile(file);
      res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
      res.end(contents);
    } catch { res.writeHead(404).end(); }
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const baseURL = 'http://127.0.0.1:' + server.address().port;
  const touch = width < 500;
  let page;
  try {
    page = await browser.newPage({baseURL, locale:lang, viewport:{width,height:760}, isMobile:touch, hasTouch:touch, reducedMotion:'reduce'});
    page.setDefaultTimeout(6000);
    await page.addInitScript(theme => {
      if(theme === 'glass') localStorage.setItem('trellolite.material', 'glass');
      addEventListener('pageshow', event => { window.auditTestPageRestored = event.persisted; });
    }, theme);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const $ = selector => page.locator(selector);
    const trigger = $('#auditPanel > summary');
    const setup = async () => {
      await $('#workspace').waitFor({state:'visible'});
      assert.equal(await $('#auditPanel').count(),1,'the activity is not a native disclosure');
    };
    const expanded = () => $('#auditPanel').evaluate(el=>el.open);
    const checkWidth = async () => {
      const geometry = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const main = document.querySelector('main').getBoundingClientRect();
        const audit = document.querySelector('#auditPanel').getBoundingClientRect();
        const grid = document.querySelector('.overview').getBoundingClientRect();
        const form = document.querySelector('#agentForm').getBoundingClientRect();
        return {overflow, left:Math.abs(main.left-audit.left), right:Math.abs(main.right-audit.right), twoColumns:grid.left > form.left};
      });
      assert.ok(geometry.overflow<=1 && geometry.left<=1 && geometry.right<=1, JSON.stringify(geometry));
      assert.equal(geometry.twoColumns,width>=830,'existing other panels keep the original layout');
    };
    await page.goto('/web/agents.html?board=82');
    await setup();
    assert.equal((await trigger.textContent()).trim(), lang==='ru'?'Последние действия':'Recent activity');
    assert.equal(await expanded(),false);
    assert.equal(await $('#audit li').count(),2,'existing loaded history is retained');
    assert.ok(await $('#audit li').first().isHidden());
    assert.ok(await $('#importForm').isHidden(),'the other disclosure is unchanged');
    assert.ok(await $('#agentProfiles').isVisible());
    assert.ok(await $('#setupTitle').isVisible());
    await checkWidth();
    const chevron = () => trigger.evaluate(el=>getComputedStyle(el,'::after').transform);
    const closedChevron = await chevron();
    assert.notEqual(closedChevron,'none','the panel has a visible state indicator');
    await trigger.focus();
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    assert.ok(await trigger.evaluate(el=>getComputedStyle(el).outlineStyle!=='none'),'keyboard focus remains visible');
    await page.keyboard.press('Enter');
    assert.equal(await expanded(),true);
    assert.notEqual(await chevron(),closedChevron,'the indicator reflects the expanded state');
    await $('#audit li').first().waitFor();
    assert.equal(await $('#audit li').first().locator('strong').textContent(),'Fixture Fox · #9');
    assert.match(await $('#audit li').first().locator('span').textContent(), lang==='ru'?/изменение карточки #225/:/updated card #225/);
    assert.ok((await $('#audit li').last().textContent()).includes(board));
    await checkWidth(); // Unbroken agent and board names must fit at phone widths.
    await page.keyboard.press('Space');
    assert.equal(await expanded(),false);
    if(touch) await trigger.tap();
    else await trigger.click();
    assert.equal(await expanded(),true);
    const back = $('header a[href="/web/settings.html?board=82"]');
    await back.press('Enter');
    await $('#settingsContent').waitFor();
    assert.equal(new URL(page.url()).search,'?board=82');
    await page.goBack({waitUntil:'commit'});
    await setup();
    assert.equal(await expanded(),false,'browser Back must not restore open activity');
    const usedPageCache = await page.evaluate(()=>window.auditTestPageRestored);
    if(!usedPageCache){
      await trigger.press('Enter');
      assert.equal(await expanded(),true);
      await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
      assert.equal(await expanded(),false,'a cached page restoration resets the disclosure too');
    }
    await trigger.press('Enter');
    await back.press('Enter');
    await $('#settingsContent').waitFor();
    await $('#miAgents').press('Enter');
    await setup();
    assert.equal(await expanded(),false,'re-entering from Settings must start collapsed');
    await trigger.press('Space');
    audit = [];
    await $('#refresh').press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('#audit li').length===1);
    assert.equal(await expanded(),true,'refresh updates the active panel without closing it');
    assert.equal((await $('#audit li').textContent()).trim(),lang==='ru'
      ? 'Здесь появятся изменения, которые агенты внесут на доски.'
      : 'Changes agents make to your boards will appear here.');
    await page.reload();
    await setup();
    assert.equal(await expanded(),false,'reload starts the panel collapsed');
    assert.deepEqual(errors,[]);
    console.log('PASS agent activity', width, lang, theme, 'collapsed/open, full width, keyboard, touch/click, navigation, refresh, reload; bfcache=' + usedPageCache);
  } finally {
    await page?.close();
    await new Promise(resolve=>{ server.close(resolve); server.closeAllConnections(); });
  }
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--disable-dev-shm-usage'],ignoreDefaultArgs:['--disable-back-forward-cache']});
  try {
    for(const [width,lang,theme] of [[1280,'ru','classic'],[390,'en','glass'],[320,'ru','classic']]) await scenario(browser,width,lang,theme);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
