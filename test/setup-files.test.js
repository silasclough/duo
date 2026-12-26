'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http'); const readline = require('readline'); const { spawn } = require('child_process');
const { make, last } = require('./setup'); const { prepareDir, instructionFiles, memoryIndex } = require('../src/core/tools');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-files-')));
const wait = async (f, ms = 5000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`never happened: ${f}`); await new Promise((ok) => setTimeout(ok, 20)); } };

test('instructions are read live, found late, shared both ways, and the user’s own files are left alone', () => {
  const home = tmp(); const at = (...p) => path.join(home, ...p); const put = (f, t) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), t); };
  const c = { provider: 'claude', dir: at('c') }; const g = { provider: 'codex', dir: at('g') }; const l = { provider: 'local', dir: at('l') }; const all = () => [c, g, l].forEach((a) => prepareDir(a, { home })); const read = (a, f) => fs.readFileSync(path.join(a.dir, f), 'utf8');
  all(); assert.deepEqual(instructionFiles(home), { claude: null, codex: null }); assert.ok(!fs.existsSync(at('c/CLAUDE.md')));
  put('.codex/AGENTS.md', 'from codex'); all(); assert.equal(read(c, 'CLAUDE.md'), 'from codex'); assert.equal(read(g, 'AGENTS.md'), 'from codex');
  put('.claude/CLAUDE.md', 'from claude'); all(); assert.equal(read(c, 'CLAUDE.md'), 'from claude'); assert.equal(read(l, 'CLAUDE.md'), 'from claude'); assert.equal(read(g, 'AGENTS.md'), 'from codex');
  fs.writeFileSync(at('.claude/CLAUDE.md'), 'edited elsewhere'); assert.equal(read(c, 'CLAUDE.md'), 'edited elsewhere');
  fs.rmSync(at('.codex/AGENTS.md')); all(); assert.equal(read(g, 'AGENTS.md'), 'edited elsewhere');
  fs.unlinkSync(at('g/AGENTS.md')); fs.writeFileSync(at('g/AGENTS.md'), 'mine'); all(); assert.equal(read(g, 'AGENTS.md'), 'mine');
  const p = at('work/my.site'); fs.mkdirSync(path.join(p, 'sub'), { recursive: true }); put(`.claude/projects/${p.replace(/[^a-zA-Z0-9]/g, '-')}/memory/MEMORY.md`, '- note'); assert.ok(memoryIndex(path.join(p, 'sub'), home)); assert.equal(memoryIndex(at('work'), home), null);
  fs.rmSync(home, { recursive: true, force: true });
});

test('web tools: search, read only what was found, clear errors', async () => {
  let status = 200; const asked = [];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { const m = JSON.parse(b); asked.push(m.params); if (status !== 200) { r.writeHead(status); r.end(); return; } r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: m.params.name === 'web_search_exa' ? `Title: A\nURL: https://a.test/x\n${'long '.repeat(3000)}\nTitle: B\nURL: https://b.test/\nshort` : 'page text' }] } })}\n\n`); }); });
  await new Promise((ok) => srv.listen(0, ok));
  const p = spawn(process.execPath, [path.join(__dirname, '../src/core/web-server.js')], { env: { ...process.env, DUO_SEARCH_URL: `http://localhost:${srv.address().port}`, DUO_ROOM: '3000' } }); const got = new Map(); readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); got.set(m.id, m.result); });
  let n = 0; const rpc = async (method, params) => { const id = (n += 1); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); await wait(() => got.has(id)); return got.get(id); }; const use = (name, a) => rpc('tools/call', { name, arguments: a });
  assert.deepEqual((await rpc('tools/list', {})).tools.map((t) => [t.name, t._meta['anthropic/alwaysLoad']]), [['search', true], ['read', true]]);
  assert.match((await use('read', { url: 'https://a.test/x' })).content[0].text, /did not come up/); assert.equal(asked.length, 0);
  const s = (await use('search', { query: 'things' })).content[0].text; assert.ok(s.length < 3400); assert.match(s, /https:\/\/b\.test/);
  assert.match((await use('read', { url: 'https://a.test/x' })).content[0].text, /page text/); assert.equal((await use('read', { url: 'https://a.test/x?secret=1' })).isError, true);
  status = 429; assert.match((await use('search', { query: 'more' })).content[0].text, /busy/);
  p.stdin.end(); srv.close();
});

test('a chat needs no project, and only an empty one can move to another folder', async () => {
  const x = await make([['claude', { email: 'a@example.test' }]]);
  const t = x.store.addThread(x.store.loose().id); assert.equal(x.store.loose().id, x.store.loose().id); fs.rmSync(x.store.loose().path, { recursive: true }); // it comes back by itself
  fs.rmSync(path.join(x.store.root, 'chats'), { recursive: true, force: true });
  assert.match(last(await x.say('hello', [], t), 'assistant').text, /says hi/); assert.ok(fs.existsSync(path.join(x.store.root, 'chats'))); x.close();
});

test('waiting messages can be taken back or sent at once', async () => {
  const x = await make([['claude', { email: 'a@example.test', slow: 500 }]]); const id = x.thread.id; const q = () => x.engine.running.get(id).queue;
  x.engine.send(id, 'first'); await wait(() => x.list[0].prompts().length === 1); x.engine.send(id, 'drop me'); x.engine.send(id, 'keep me');
  assert.deepEqual(x.engine.unqueue(id, q()[0].id), { text: 'drop me', files: [] }); assert.equal(x.engine.unqueue(id, 'gone'), null); assert.equal(q().length, 1);
  x.engine.sendNow(id); await wait(() => x.list[0].prompts().length === 2); assert.equal(x.list[0].prompts()[1].prompt, 'keep me'); await wait(() => !x.engine.running.size); x.close();
});

test('an agent that reports after the reply ended is shown, may ask, and is answered', async () => {
  const x = await make([['claude', { email: 'a@example.test' }]]); const id = x.thread.id; const entries = await x.say('start background agents'); const card = last(entries, 'helper');
  assert.equal(card.title, 'Check the links'); assert.equal(card.status, 'running'); assert.equal(x.engine.running.size, 0); assert.equal(x.engine.busy(), true);
  await wait(() => x.engine.asks.size); const [ask, a] = [...x.engine.asks][0]; assert.equal(a.ask.from, 'Agent: Check the links'); x.engine.answer(ask, { decision: 'allow' });
  await wait(() => /broken link \(allow\)/.test(last(entries, 'assistant').text)); await wait(() => !x.engine.running.size);
  assert.equal(card.status, 'ok'); assert.equal(card.text, 'One **broken** link.'); assert.deepEqual(card.steps.map((s) => `${s.name} ${s.status}`), ['Read ok', 'Bash ok']); assert.equal(card.model, 'Opus 9'); assert.equal(x.thread.legs.claude.synced, entries.length); x.close();
});

test('an agent can be stopped, and closing the chat’s session ends the ones left', async () => {
  const x = await make([['claude', { email: 'a@example.test' }]]); const go = async () => last(await x.say('start background agents'), 'helper');
  const one = await go(); await x.engine.stopAgent(one.id); await wait(() => one.status === 'stopped'); x.engine.closeSession(x.thread.id); const two = await go(); await wait(() => x.engine.asks.size); x.engine.closeSession(x.thread.id); assert.equal(two.status, 'stopped'); assert.equal(x.engine.asks.size, 0); x.close();
});
