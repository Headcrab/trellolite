import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { connect } from './demo.mjs';

const token = 'tla_' + randomBytes(32).toString('base64url');
const script = fileURLToPath(new URL('./trellolite.mjs', import.meta.url));
const demo = fileURLToPath(new URL('./demo.mjs', import.meta.url));

async function fixture(t, handle) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    seen.push([req.method, req.url, req.headers['idempotency-key'], raw ? JSON.parse(raw) : null]);
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer ' + token || req.headers.cookie) {
      res.writeHead(401).end('{}');
      return;
    }
    res.end(JSON.stringify(handle(req, res)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const env = { TRELLOLITE_TOKEN: token, TRELLOLITE_URL: 'http://127.0.0.1:' + server.address().port };
  return { seen, env };
}

function run(env, file, args, input = '') {
  return new Promise(resolve => {
    const child = execFile(process.execPath, [file, ...args], { env, timeout: 8000 }, (error, stdout, stderr) =>
      resolve({ exit: error?.code ?? 0, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('legacy stdio: all routes, arguments, idempotency and errors', async t => {
  const { seen, env } = await fixture(t, req => req.url === '/api/v1/boards' && req.method === 'GET' ? [] : { id: 7 });
  const mcp = connect(env);
  t.after(mcp.close);
  await mcp.start();
  const { tools } = await mcp.request('tools/list');
  assert.equal(tools.length, 22);
  for (const { inputSchema, annotations } of tools) {
    assert.equal(inputSchema.additionalProperties, false);
    assert.equal(inputSchema.required.includes('request_id'), !annotations.readOnlyHint);
    assert.equal(annotations.idempotentHint, true);
  }
  const key = 'run-1234';
  const write = (name, args) => mcp.call(name, { ...args, request_id: key + '-' + name });
  await mcp.call('whoami');
  assert.deepEqual(await mcp.call('list_boards'), { boards: [] });
  await mcp.call('get_board', { board_id: 1 });
  await mcp.call('list_members', { board_id: 1 });
  await mcp.call('list_agents', { board_id: 1 });
  await mcp.call('search_cards', { board_id: 1, q: 'A & B', limit: 5, after: 2 });
  await mcp.call('resolve_card_code', { code: 'TL-3' });
  await mcp.call('get_card', { card_id: 3 });
  await mcp.call('list_comments', { card_id: 3 });
  await write('create_board', { title: 'Доска', lists: ['A', 'B'] });
  await write('create_list', { board_id: 1, title: 'C' });
  await write('rename_list', { list_id: 2, title: 'X' });
  await write('create_card', { list_id: 2, title: 'Task', description: 'Тест', priority: 4, assignee_agent_id: 3, requested_at: '2026-12-14T14:13:38+05:00' });
  await write('update_card', { card_id: 3, due_at: '', priority: 0, assignee_id: 0, requested_at: '' });
  await write('move_card', { card_id: 3, target_list_id: 4, expected_list_id: 2, new_index: 0 });
  await write('add_comment', { card_id: 3, body: 'OK' });
  const paths = ['/me', '/boards', '/boards/1', '/boards/1/members', '/boards/1/agents', '/boards/1/cards?q=A+%26+B&limit=5&after=2', '/card-refs/TL-3', '/cards/3', '/cards/3/comments'];
  assert.deepEqual(seen, [
    ...paths.map(path => ['GET', '/api/v1' + path, undefined, null]),
    ['POST', '/api/v1/boards', key + '-create_board', { title: 'Доска', lists: ['A', 'B'] }],
    ['POST', '/api/v1/boards/1/lists', key + '-create_list', { title: 'C' }],
    ['PATCH', '/api/v1/lists/2', key + '-rename_list', { title: 'X' }],
    ['POST', '/api/v1/lists/2/cards', key + '-create_card', { title: 'Task', description: 'Тест', priority: 4, assignee_agent_id: 3, requested_at: '2026-12-14T14:13:38+05:00' }],
    ['PATCH', '/api/v1/cards/3', key + '-update_card', { due_at: '', priority: 0, assignee_id: 0, requested_at: '' }],
    ['POST', '/api/v1/cards/3/move', key + '-move_card', { target_list_id: 4, expected_list_id: 2, new_index: 0 }],
    ['POST', '/api/v1/cards/3/comments', key + '-add_comment', { body: 'OK' }],
  ]);
  await assert.rejects(mcp.call('create_board', { title: 'No key' }), /invalid_arguments/);
  await assert.rejects(write('move_card', { card_id: 3, target_list_id: 4 }), /invalid_arguments/);
  for (const priority of [-1, 5, 0.5, null, true, '3']) await assert.rejects(write('update_card', {card_id:3,priority}), /invalid_arguments/);
  await assert.rejects(write('update_card', { card_id: 3 }), /invalid_arguments/);
  await assert.rejects(mcp.call('search_cards', { board_id: 1, limit: 101 }), /invalid_arguments/);
  await assert.rejects(mcp.call('get_card', { card_id: -1 }), /invalid_arguments/);
  await assert.rejects(mcp.call('whoami', { url: 'override' }), /invalid_arguments/);
  await assert.rejects(mcp.call('delete_board', {}), /Unknown tool/);
  for (const code of ['abcde-1','A-0','TL-98/other','TL-1?x','/','',98]) {
    await assert.rejects(mcp.call('resolve_card_code', { code }), /invalid_arguments/);
  }
  await assert.rejects(write('update_card', { card_id: 3, code: 'ABC-42' }), /invalid_arguments/);
  await assert.rejects(write('update_card', { card_id: 3, assignee_id: 1, assignee_agent_id: 1 }), /invalid_arguments/);
  await assert.rejects(write('create_card', { title: 'Task', list_id: 1, assignee_agent_id: -1 }), /invalid_arguments/);
  await assert.rejects(write('update_card', { card_id: 3, requested_at: 1234 }), /invalid_arguments/);
  await assert.rejects(write('update_card', { card_id: 3, email: 'person@example.invalid' }), /invalid_arguments/);
  assert.equal(seen.length, 16);
});

test('MCP/CLI: board, list and card colors keep exact payloads and strict validation', async t => {
  const { seen, env } = await fixture(t, (req, res) => {
    if (req.headers['idempotency-key'] === 'clear-list-color') {
      res.setHeader('Idempotency-Replayed', 'true');
      return { id: 2 };
    }
    return { id: Number(req.url.split('/').pop()) };
  });
  const mcp = connect(env);
  t.after(mcp.close);
  await mcp.start();
  const { tools } = await mcp.request('tools/list');
  const openapi = JSON.parse(await readFile(new URL('../../web/openapi.json', import.meta.url), 'utf8'));
  const declared = openapi.components.schemas.WriteColor;
  const calls = [
    ['set_board_color', 'board_id', 'boards', 1, '#AbcDEF', 'set-board-color'],
    ['update_list', 'list_id', 'lists', 2, '', 'clear-list-color'],
    ['update_card', 'card_id', 'cards', 3, '#ef4444', 'set-card-color'],
  ];
  for (const [name, id, path, number, color, request_id] of calls) {
    const { inputSchema } = tools.find(t => t.name === name);
    assert.equal(inputSchema.properties.color.pattern, declared.pattern);
    assert.equal(inputSchema.properties.color.maxLength, declared.maxLength);
    assert.ok(openapi.paths['/' + path + '/{id}'].patch);
    const result = await mcp.call(name, { [id]: number, color, request_id });
    assert.equal(result.id, number);
    assert.equal(result.replayed, request_id === 'clear-list-color' ? true : undefined);
  }
  assert.deepEqual(seen, calls.map(([, , path, number, color, request_id]) =>
    ['PATCH', '/api/v1/' + path + '/' + number, request_id, { color }]));
  for (const [name, id, , number] of calls) {
    for (const color of [null, 123456, 'red', '#aBc', '#12345678', '#ú23456', ' #123ab4', ' ', '\n', '#123ab4\n', '#123ab_']) {
      await assert.rejects(mcp.call(name, { [id]: number, color, request_id: 'invalid-color' }), /invalid_arguments/);
    }
    await assert.rejects(mcp.call(name, { [id]: number, request_id: 'missing-change' }), /invalid_arguments/);
  }
  await assert.rejects(mcp.call('set_board_color', { board_id: 1, color: '', title: 'Rename', request_id: 'no-rename' }), /invalid_arguments/);
  assert.equal(seen.length, 3);

  await mcp.call('update_list', { list_id: 2, title: 'Column', color: '#f59e0b', request_id: 'color-and-title' });
  assert.deepEqual(seen.at(-1), ['PATCH', '/api/v1/lists/2', 'color-and-title', { title: 'Column', color: '#f59e0b' }]);
  const update = (p, request_id = 'rename-board') => mcp.call('update_board', { board_id: 1, request_id, ...p });
  const boardSchema = openapi.components.schemas.BoardChanges;
  assert.equal(openapi.paths['/boards/{id}'].patch.requestBody.content['application/json'].schema.$ref, '#/components/schemas/BoardChanges');
  assert.equal(boardSchema.minProperties, 1);
  assert.equal(boardSchema.additionalProperties, false);
  assert.equal(tools.find(t => t.name === 'update_board').inputSchema.properties.title.maxLength, boardSchema.properties.title.maxLength);
  const beforeInvalid = seen.length;
  for (const bad of [{}, { title: '   ' }, { title: 42 }, { title: 'я'.repeat(201) }, { title: null, color: '' }]) {
    await assert.rejects(update(bad), /invalid_arguments/);
  }
  assert.equal(seen.length, beforeInvalid);
  await update({ title: 'Проект' });
  assert.deepEqual(seen.at(-1), ['PATCH', '/api/v1/boards/1', 'rename-board', { title: 'Проект' }]);
  await update({ title: 'Project', color: '#3b82f6' }, 'update-board');
  assert.deepEqual(seen.at(-1), ['PATCH', '/api/v1/boards/1', 'update-board', { title: 'Project', color: '#3b82f6' }]);
  const cli = await run(env, script, ['--call', 'set_board_color'], JSON.stringify({ board_id: 1, color: '', request_id: 'clear-board-color' }));
  assert.equal(cli.exit, 0);
  assert.deepEqual(JSON.parse(cli.stdout), { id: 1 });
  assert.deepEqual(seen.at(-1), ['PATCH', '/api/v1/boards/1', 'clear-board-color', { color: '' }]);
});

test('comment author mode is explicit, scoped, and never silently retried as someone else', async t => {
  const path = '/api/v1/cards/7/comments';
  const { seen, env } = await fixture(t, (req, res) => {
    if (req.url === '/api/v1/me') return { allow_owner_comments: true };
    if (req.headers['idempotency-key'] === 'owner-denied') {
      res.statusCode = 403;
      return { code: 'owner_comments_disabled', error: 'Not allowed for this key.' };
    }
    if (req.headers['idempotency-key'] === 'owner-comment') {
      return { id: 40, author: 'Alex', author_mode: 'owner', author_agent: 'Fuks' };
    }
    return { id: 41, author: 'Fuks', author_mode: 'agent' };
  });
  const mcp = connect(env);
  t.after(mcp.close);
  await mcp.start();
  const { tools } = await mcp.request('tools/list');
  const option = tools.find(tool => tool.name === 'add_comment').inputSchema.properties.author_mode;
  const openapi = JSON.parse(await readFile(new URL('../../web/openapi.json', import.meta.url), 'utf8'));
  assert.deepEqual(option.enum, openapi.components.schemas.NewComment.properties.author_mode.enum);
  assert.equal(option.default, 'agent');
  assert.equal((await mcp.call('whoami')).allow_owner_comments, true);
  const base = {card_id: 7, body: 'Test note'};
  const self = await mcp.call('add_comment', { ...base, request_id: 'agent-comment' });
  assert.equal(self.author, 'Fuks');
  assert.equal(self.author_mode, 'agent');
  const owner = await run(env, script, ['--call','add_comment'], JSON.stringify({
    ...base, author_mode: 'owner', request_id: 'owner-comment',
  }));
  assert.equal(owner.exit, 0);
  assert.deepEqual(JSON.parse(owner.stdout), { id:40, author:'Alex', author_mode:'owner', author_agent:'Fuks' });
  await assert.rejects(mcp.call('add_comment', {
    ...base, author_mode: 'owner', request_id: 'owner-denied',
  }), /owner_comments_disabled/);
  for (const author_mode of ['OWNER','',null,false,1,'human','owner\n']) {
    await assert.rejects(mcp.call('add_comment', {
      ...base, author_mode, request_id: 'bad-comment',
    }), /invalid_arguments/);
  }
  await assert.rejects(mcp.call('add_comment', {
    ...base, author:'Another user', request_id:'bad-comment',
  }), /invalid_arguments/);
  await mcp.call('add_comment',{...base,author_mode:'agent',request_id:'explicit-agent'});
  assert.deepEqual(seen, [
    ['GET','/api/v1/me',undefined,null],
    ['POST',path,'agent-comment',{body:'Test note'}],
    ['POST',path,'owner-comment',{body:'Test note',author_mode:'owner'}],
    ['POST',path,'owner-denied',{body:'Test note',author_mode:'owner'}],
    ['POST',path,'explicit-agent',{body:'Test note',author_mode:'agent'}],
  ]);
});

test('modern stdio: discovery, protocol errors and conflict returned as tool error', async t => {
  const { seen, env } = await fixture(t, (_, res) => {
    res.statusCode = 409;
    return { error: 'List changed', code: 'conflict' };
  });
  const mcp = connect(env);
  t.after(mcp.close);
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
  const info = await mcp.request('server/discover', { _meta });
  assert.deepEqual(info.supportedVersions, ['2026-07-28']);
  assert.equal((await mcp.request('tools/list', { _meta })).resultType, 'complete');
  const result = await mcp.request('tools/call', { _meta, name: 'move_card',
    arguments: { card_id: 3, target_list_id: 7, expected_list_id: 6, request_id: 'move:1234' } });
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.status, 409);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  _meta['io.modelcontextprotocol/protocolVersion'] = '2000-01-01';
  await assert.rejects(mcp.request('tools/list', { _meta }), /Unsupported protocol version/);
  assert.equal(seen.length, 1);
});

test('CLI: no insecure origin, no redirect, no reflected credential, no raw error body', async t => {
  const { seen, env } = await fixture(t, (_, res) => {
    if (seen.length === 1) res.writeHead(302, { Location: '/other' });
    return { token };
  });
  for (const url of ['http://example.org', env.TRELLOLITE_URL + '/api', env.TRELLOLITE_URL + '?x=y']) {
    const r = await run({ ...env, TRELLOLITE_URL: url }, script, ['--call', 'whoami']);
    assert.equal(JSON.parse(r.stdout).code, 'configuration');
  }
  assert.equal(seen.length, 0);
  for (const code of ['transport', 'invalid_response']) {
    const r = await run(env, script, ['--call', 'whoami']);
    assert.equal(r.exit, 1);
    assert.equal(JSON.parse(r.stdout).code, code);
    assert.equal((r.stdout + r.stderr).includes(token), false);
  }
  assert.equal(seen.length, 2);
});

test('demo requires explicit opt-in, verifies a fresh snapshot and reuses keys', async t => {
  const { seen, env } = await fixture(t, (req, res) => {
    if (seen.length > 6 && req.method === 'POST') res.setHeader('Idempotency-Replayed', 'true');
    return {
      '/api/v1/me': { permissions: ['read', 'write', 'create_boards'] },
      '/api/v1/boards': { board: { id: 1, title: 'Agent demo qa-01' }, lists: [{ id: 2, title: 'Очередь' }] },
      '/api/v1/boards/1/lists': { id: 3, title: 'В работе' },
      '/api/v1/lists/2/cards': { id: 4 },
      '/api/v1/cards/4/move': { id: 4, list_id: 3 },
      '/api/v1/boards/1': { cards: { 3: [{ id: 4, list_id: 3 }] } },
    }[req.url];
  });
  assert.equal((await run(env, demo, [])).exit, 2);
  assert.equal(seen.length, 0);
  for (const replayed of [false, true]) {
    const r = await run(env, demo, ['--apply', 'qa-01']);
    assert.equal(r.exit, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { board_id: 1, board: 'Agent demo qa-01', list_id: 3, list: 'В работе',
      card_id: 4, verified: true, replayed });
  }
  assert.deepEqual(seen.slice(0, 6), seen.slice(6));
});

test('CLI: stable code resolves to a card location; unknown cards stay unavailable', async t => {
  const ref = {id:98, code:'TL-98', board_id:11, list_id:3, archived:false};
  const { seen, env } = await fixture(t, (req, res) => {
    if (req.url === '/api/v1/card-refs/tl-98') return ref;
    res.statusCode = 404;
    return { code:'not_found', error:'Not found' };
  });
  const lookup = code => run(env, script, ['--call', 'resolve_card_code'], JSON.stringify({code}));
  assert.deepEqual(JSON.parse((await lookup('tl-98')).stdout), ref);
  const missing = await lookup('TL-9');
  assert.equal(missing.exit, 1);
  assert.equal(JSON.parse(missing.stdout).status, 404);
  assert.equal(seen.length, 2);
});

test('Smart folders are read-only, scoped queries with exact parameters', async t => {
  const {seen,env}=await fixture(t,()=>({cards:[],total:0,unknown_age:0,offset:0,limit:50}));
  const mcp=connect(env);t.after(mcp.close);await mcp.start();
  await mcp.call('list_smart_presets');
  await mcp.call('smart_folder_options');
  await mcp.call('query_smart_folder',{preset:'my_work',limit:10,offset:20});
  await mcp.call('query_smart_folder',{filters:JSON.stringify({assignee:'me',status:'review',list_ids:[7,9]})});
  assert.deepEqual(seen.slice(0,3),[
    ['GET','/api/v1/smart-folders',undefined,null],
    ['GET','/api/v1/smart-folders/options',undefined,null],
    ['GET','/api/v1/smart-folders/cards?preset=my_work&limit=10&offset=20',undefined,null]
  ]);
  assert.deepEqual(JSON.parse(new URL('https://example.invalid'+seen[3][1]).searchParams.get('filters')),{assignee:'me',status:'review',list_ids:[7,9]});
  for (const args of [{preset:'mine',filters:'{}'},{preset:'unknown'},{filters:'[]'},{filters:'{broken'},{offset:-1},{limit:101},{request_id:'no-write-allowed'}]){
    await assert.rejects(mcp.call('query_smart_folder',args),/invalid_arguments/);
  }
  assert.equal(seen.length,4);
});

test('Glyph shape and tint are independent across the existing patch tools', async t => {
  const {seen,env}=await fixture(t,()=>({id:1,icon:'check',icon_color:'#00aa00'}));
  const mcp=connect(env);t.after(mcp.close);await mcp.start();
  const {tools}=await mcp.request('tools/list');
  const spec=JSON.parse(await readFile(new URL('../../web/openapi.json',import.meta.url),'utf8'));
  const shape=spec.components.schemas.WriteIcon.enum;
  assert.equal(shape.length,133); // Empty reset + 132 glyphs.
  assert.equal(new Set(shape).size,shape.length);
  for(const slug of ['plc','sensor','calibration','survey','quarry','translate','film','map','camera','brain','music-band','phone','alarm','weighbridge','resume','domain','graduation-cap']) assert.ok(shape.includes(slug));
  const tint=spec.components.schemas.WriteIconColor.pattern;
  for (const [name,id,route] of [['update_board','board_id','boards'],['update_list','list_id','lists'],['update_card','card_id','cards']]){
    const {inputSchema}=tools.find(x=>x.name===name);
    assert.deepEqual(inputSchema.properties.icon.enum,shape);
    assert.equal(inputSchema.properties.icon_color.pattern,tint);
    await mcp.call(name,{[id]:1,icon:'check',icon_color:'#00Aa00',request_id:'check-green'});
    assert.deepEqual(seen.at(-1),['PATCH','/api/v1/'+route+'/1','check-green',{icon:'check',icon_color:'#00Aa00'}]);
    const newShape={boards:'plc',lists:'weighbridge',cards:'graduation-cap'}[route];
    await mcp.call(name,{[id]:1,icon:newShape,request_id:'expanded-shape'});
    assert.deepEqual(seen.at(-1),['PATCH','/api/v1/'+route+'/1','expanded-shape',{icon:newShape}]);
    await mcp.call(name,{[id]:1,icon_color:'#bb0000',request_id:'check-red-1'});
    assert.deepEqual(seen.at(-1)[3],{icon_color:'#bb0000'});
    await mcp.call(name,{[id]:1,icon:'',icon_color:'',request_id:'reset-icon-1'});
    const before=seen.length;
    for (const bad of [{icon:'<svg/onload=x>'},{icon:'😀'},{icon:'CHECK'},{icon:null},{icon_color:'red'},{icon_color:'url(x)'},{icon_color:'#fff'},{icon_color:null}]){
      await assert.rejects(mcp.call(name,{[id]:1,...bad,request_id:'invalid-icon'}),/invalid_arguments/);
    }
    assert.equal(seen.length,before);
  }
});
