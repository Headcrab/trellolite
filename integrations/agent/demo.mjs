// Run against a test account only. Explicit opt-in; no board deletion or sharing.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export function connect(env = process.env) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./trellolite.mjs', import.meta.url))],
    { stdio: ['pipe', 'pipe', 'inherit'], env });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  // This example deliberately waits for each result: later calls need IDs from earlier ones.
  async function request(method, params) {
    send({ id: ++id, method, params });
    const line = await lines.next();
    if (line.done) throw new Error('MCP server exited');
    const response = JSON.parse(line.value);
    if (response.id !== id) throw new Error('Unexpected response ID');
    if (response.error) throw new Error(response.error.message);
    return response.result;
  }
  async function start() {
    await request('initialize', { protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'trellolite-demo', version: '1.0.0' } });
    send({ method: 'notifications/initialized' });
  }
  async function call(name, args = {}) {
    const result = await request('tools/call', { name, arguments: args });
    if (result.isError) throw new Error(name + ': ' + result.structuredContent.code);
    return result.structuredContent;
  }
  return { start, request, call, close: () => child.stdin.end() };
}

async function demo(run) {
  const mcp = connect();
  try {
    await mcp.start();
    const me = await mcp.call('whoami');
    if (!['write', 'create_boards'].every(p => me.permissions.includes(p))) {
      throw new Error('Test token needs write and create_boards permissions');
    }
    const key = step => 'demo:' + run + ':' + step;
    const { board, lists } = await mcp.call('create_board', { title: 'Agent demo ' + run,
      lists: ['Очередь'], request_id: key('board') });
    const from = lists.find(list => list.title === 'Очередь');
    if (!from) throw new Error('Demo source list missing. Check the board.');
    const to = await mcp.call('create_list', { board_id: board.id, title: 'В работе', request_id: key('list') });
    const card = await mcp.call('create_card', { list_id: from.id, title: 'Проверить интеграцию',
      request_id: key('card') });
    const moved = await mcp.call('move_card', { card_id: card.id, expected_list_id: from.id,
      target_list_id: to.id, request_id: key('move') });
    const snapshot = await mcp.call('get_board', { board_id: board.id });
    const matches = Object.values(snapshot.cards).flat().filter(c => c?.id === card.id);
    if (matches.length !== 1 || matches[0].list_id !== to.id || !snapshot.cards[to.id]?.some(c => c.id === card.id)) {
      throw new Error('Could not verify the final card location.');
    }
    console.log(JSON.stringify({ board_id: board.id, board: board.title, list_id: to.id, list: to.title,
      card_id: card.id, verified: true, replayed: moved.replayed ?? false }));
  } finally {
    mcp.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , flag, run] = process.argv;
  if (flag !== '--apply' || !/^[A-Za-z0-9_-]{1,48}$/.test(run ?? '')) {
    console.error('Usage: node demo.mjs --apply RUN_ID (writes a test board; same ID retries the same run)');
    process.exitCode = 2;
  } else {
    try { await demo(run); } catch (err) { console.error(err.message); process.exitCode = 1; }
  }
}
