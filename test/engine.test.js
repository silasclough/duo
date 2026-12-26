'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const { make, last } = require('./setup');
const A = { email: 'a@example.test' }; const B = { email: 'b@example.test' }; const G = { email: 'g@example.test' };

test('chats', { concurrency: 6 }, async (t) => {
  const it = (name, specs, settings, fn) => t.test(name, async () => { const x = await make(specs, settings); try { await fn(x); } finally { x.close(); } });
  await Promise.all([
    it('main account answers, keys never leak, session is reused', [['claude', A], ['claude', B]], {}, async ({ say, list }) => {
      const e = await say('hello'); assert.match(last(e, 'assistant').text, /a@example/);
      await say('again'); const log = list[0].log();
      assert.equal(list[0].prompts()[1].old, 1); assert.equal(list[0].prompts()[1].prompt, 'again');
      assert.deepEqual(log.filter((l) => l.start).flatMap((l) => l.env), []);
      assert.equal(list[1].prompts().length, 0);
    }),
    it('limit mid-reply moves to the next Claude account with the full conversation', [['claude', { ...A, limit: 1, partial: 1 }], ['claude', B]], {}, async ({ say, list, store, thread }) => {
      const e = await say('build it');
      assert.match(last(e, 'assistant').text, /b@example/); assert.equal(last(e, 'switch').why, 'limit');
      const p = list[1].prompts()[0]; assert.equal(p.old, 1); assert.match(p.prompt, /Carry on with my last request/);
      assert.ok(store.data.blocks[list[0].id].until > Date.now() + 3e6);
      assert.equal(e.filter((x) => x.type === 'user').length, 1);
      await say('next'); assert.equal(list[0].prompts().length, 1); assert.equal(thread.lastAccountId, list[1].id);
    }),
    it('a chosen model stays with its company while another account there has room, unless the list is to be followed exactly', [['claude', A], ['codex', G], ['claude', B]], {}, async ({ say, list, store, thread, engine }) => {
      thread.model = { provider: 'claude', id: 'opus' }; store.data.blocks[list[0].id] = { until: Date.now() + 1e6 };
      const n = engine.next(thread); assert.equal(n.id, list[2].id); assert.deepEqual(n.out.map((x) => x.id), [list[0].id]);
      store.data.settings.switchOrder = 'strict'; assert.equal(engine.next(thread).id, list[1].id); store.data.settings.switchOrder = 'order'; // as saved by older versions
      const e = await say('hi'); const s = last(e, 'switch'); assert.equal(s.why, 'limit'); assert.equal(s.fromId, list[0].id); assert.equal(s.toId, list[2].id); assert.ok(last(e, 'assistant').by);
      for (const a of list) store.data.blocks[a.id] = { until: Date.now() + 1e6 }; assert.equal(engine.next(thread).id, null); assert.equal(engine.next(thread).out.length, 3);
    }),
    it('changing an earlier message starts again from there', [['claude', A]], {}, async ({ say, list, store, thread, engine }) => {
      await say('one'); await say('two'); const e = store.getEntries(thread.id); const leg = thread.legs.claude.id; engine.rewind(thread.id, e.filter((x) => x.type === 'user')[1].id);
      assert.deepEqual(e.filter((x) => x.type === 'user').map((x) => x.text), ['one']); assert.equal(thread.said, 1); assert.ok(store.data.skip.chats.includes(leg)); assert.throws(() => engine.rewind(thread.id, 'gone'));
      await say('deux'); const p = list[0].prompts().pop().prompt; assert.match(p, /USER: one/); assert.match(p, /deux/); assert.doesNotMatch(p, /two/);
    }),
    it('search finds names and what was said, not steps', [['claude', A]], {}, async ({ say, store, thread }) => {
      const { search } = require('../src/core/search'); thread.fresh = true; assert.equal((await search(store, 'New')).length, 0); await say('Where is the "Blue  Door"?'); assert.ok(!thread.fresh); store.flush(); store.entries.clear();
      const [r] = await search(store, '"blue door"'); assert.equal(r.id, thread.id); assert.equal(r.hit, '"Blue Door"'); assert.ok(!store.entries.size); assert.equal((await search(store, 'nowhere at all')).length, 0); assert.equal((await search(store, 'blue', () => true)).length, 0);
    }),
    it('Claude to ChatGPT carries the record and the work so far', [['claude', { ...A, limit: 1, partial: 1 }], ['codex', G]], {}, async ({ say, list }) => {
      const e = await say('build it'); assert.match(last(e, 'assistant').text, /codex says hi/);
      const p = list[1].prompts()[0].prompt; assert.match(p, /USER: build it/); assert.match(p, /a\.txt/); assert.match(p, /ran out of usage partway/);
    }),
    it('goes back to the main account after its reset, and only sends what it missed', [['claude', A], ['codex', G]], {}, async ({ say, list, store }) => {
      await say('one'); store.data.blocks[list[0].id] = { until: Date.now() + 1e6 }; await say('two');
      store.data.blocks = {}; const e = await say('three');
      assert.equal(last(e, 'switch').why, 'back'); const p = list[0].prompts()[1].prompt;
      assert.match(p, /USER: two/); assert.doesNotMatch(p, /USER: one/); assert.match(p, /new message:\n\nthree/);
    }),
    it('choosing a ChatGPT model switches provider by hand and back', [['claude', A], ['codex', G]], {}, async ({ say, thread }) => {
      await say('one'); thread.model = { provider: 'codex', id: 'gpt-astra' };
      let e = await say('two'); assert.match(last(e, 'assistant').text, /codex/); assert.equal(last(e, 'switch').why, 'model');
      thread.model = { provider: 'claude', id: 'opus' }; e = await say('three'); assert.match(last(e, 'assistant').text, /claude/);
    }),
    it('every account out: says who returns first and stops', [['claude', { ...A, limit: 1 }], ['codex', { ...G, limit: 1 }]], {}, async ({ say, list }) => {
      const e = await say('x'); assert.match(last(e, 'error').text, /out of usage.*first/); assert.equal(list[0].prompts().length, 1); assert.equal(list[1].prompts().length, 1);
    }),
    it('a dropped connection waits, then carries on in the same conversation', [['claude', { ...A, drop: 1, partial: 1, retry: null }], ['claude', B]], {}, async ({ say, engine, list }) => {
      const seen = []; let looks = 0; engine.recheck = 10; engine.on('status', (m) => seen.push(m.text));
      engine.reachable = async (p) => { assert.equal(p, 'claude'); looks += 1; if (looks < 3) return false; list[0].set(A); return true; };
      const e = await say('build it'); const p = list[0].prompts();
      assert.match(last(e, 'assistant').text, /a@example/); assert.equal(last(e, 'error'), undefined); assert.equal(looks, 3);
      assert.equal(p.length, 2); assert.equal(p[1].old, 1); assert.match(p[1].prompt, /connection dropped/); assert.equal(list[1].prompts().length, 0);
      assert.equal(e.filter((x) => x.type === 'user').length, 1); assert.ok(seen.some((t) => /No connection to Claude\. Trying again/.test(t))); assert.ok(seen.some((t) => /carries on when it/.test(t)));
    }),
    it('ChatGPT gets the request again after a dropped connection', [['codex', { ...G, drop: 1 }]], {}, async ({ say, engine, list }) => {
      engine.recheck = 10; engine.reachable = async () => { list[0].set(G); return true; };
      const e = await say('build it'); assert.match(last(e, 'assistant').text, /codex/); assert.match(list[0].prompts()[1].prompt, /lost its internet connection[^]*/); assert.match(list[0].prompts()[1].prompt, /USER: build it/);
    }),
    it('Stop ends the wait at once', [['claude', { ...A, drop: 1 }]], {}, async ({ say, engine, thread }) => {
      engine.recheck = 60000; engine.on('status', (m) => { if (/carries on/.test(m.text)) setTimeout(() => engine.stop(thread.id), 20); });
      const e = await say('x'); assert.equal(last(e, 'notice').text, 'Stopped.'); assert.equal(last(e, 'error'), undefined);
    }),
    it('gives up when the provider is in reach but nothing gets through', [['claude', { ...A, drop: 1 }]], {}, async ({ say, engine, list }) => {
      engine.recheck = 1; engine.reachable = async () => true; const e = await say('x'); assert.match(last(e, 'error').text, /ENOTFOUND/); assert.equal(list[0].prompts().length, 6);
    }),
    it('a busy Claude is named as busy and is not treated as offline', [['claude', { ...A, retry: 529, fail: 'API Error: 529 Overloaded' }]], {}, async ({ say, engine, list }) => {
      const seen = []; engine.on('status', (m) => seen.push(m.text)); engine.reachable = async () => assert.fail('must not wait');
      const e = await say('x'); assert.match(last(e, 'error').text, /529/); assert.ok(seen.some((t) => /Claude is busy/.test(t))); assert.equal(list[0].prompts().length, 1);
    }),
    it('helpers wait out a dropped connection too', [['claude', { ...A, drop: 1 }], ['codex', G]], {}, async ({ say, engine, list, thread }) => {
      thread.model = { provider: 'codex', id: 'gpt-astra' }; thread.helpers = { provider: 'claude', id: 'opus' };
      engine.recheck = 10; engine.reachable = async () => { list[0].set(A); return true; };
      const e = await say('use the team'); const cards = e.filter((x) => x.type === 'helper'); assert.equal(cards.length, 2); assert.ok(cards.every((c) => c.status === 'ok'), JSON.stringify(cards)); 
    }),
    it('a Claude chat can use a ChatGPT agent by name, and the other way round, without setup', [['claude', A], ['codex', G]], {}, async ({ say, engine, list, thread }) => {
      await say('hi'); const tool = engine.helperTool(thread.id); assert.match(tool.env.DUO_MODELS, /gpt-astra/); assert.match(tool.env.DUO_MODELS, /"opus"/);
      const ask = async (model) => { engine.running.set(thread.id, { queue: [], sessions: new Set(), wake: new Set() }); try { return await engine.delegate(thread.id, [{ title: 'T', task: 'job', model }]); } finally { engine.running.delete(thread.id); } };
      assert.match(await ask('gpt-astra'), /codex says hi/); assert.match(await ask('opus'), /a@example/); assert.match(await ask('luna-99'), /not available.*gpt-astra/s);
      list[1].set({ ...G, limit: 1 }); assert.match(await ask('gpt-astra'), /gpt-astra was not available, so .* did this instead/);
      thread.helpers = { off: true }; await assert.rejects(ask('opus'), /not available right now/);
    }),
    it('Fast mode runs six small agents at once and combines them', [['claude', { ...A, haiku: 1, used: 60 }], ['claude', { ...B, haiku: 1, used: 10 }]], {}, async ({ say, engine, list, thread, store }) => {
      await say('hi'); thread.fast = true; list[1].set({ ...B, haiku: 1, used: 10, slow: 400 }); let most = 0; engine.on('entry', () => { most = Math.max(most, store.getEntries(thread.id).filter((e) => e.type === 'helper' && e.status === 'running').length); });
      const go = async (tasks) => { engine.running.set(thread.id, { queue: [], sessions: new Set(), wake: new Set() }); try { return await engine.delegate(thread.id, tasks); } finally { engine.running.delete(thread.id); } };
      const tasks = (n) => Array.from({ length: n }, (_, i) => ({ title: `P${i}`, task: 'job' }));
      const r = await go(tasks(8)); assert.equal((r.match(/b@example/g) || []).length, 8); assert.equal(most, 6); assert.ok(list[1].prompts().every((p) => p.model === 'haiku'));
      engine.running.set(thread.id, { queue: [], sessions: new Set(), wake: new Set() }); await engine.delegate(thread.id, tasks(1), 'Use tabs.'); engine.running.delete(thread.id); assert.match(list[1].prompts().pop().prompt, /^Use tabs\.\n\nYour task: job/);
      await assert.rejects(go(tasks(13)), /between 1 and 12/); thread.fast = false; await assert.rejects(go(tasks(7)), /between 1 and 6/);
      thread.fast = true; store.data.usage[list[1].id] = { windows: [{ key: 'five_hour', used: 85, scope: null }] }; store.data.usage[list[0].id] = { windows: [{ key: 'five_hour', used: 95, scope: null }] }; assert.equal(engine.atOnce(thread), 2);
    }),
    it('Fast mode moves a part to the next small model when an account runs out', [['claude', { ...A, haiku: 1 }], ['claude', { ...B, haiku: 1 }]], {}, async ({ say, engine, list, thread, store }) => {
      await say('hi'); thread.fast = true; list[0].set({ ...A, haiku: 1, limit: 1 }); store.data.usage = {};
      engine.running.set(thread.id, { queue: [], sessions: new Set(), wake: new Set() }); const r = await engine.delegate(thread.id, [{ title: 'T', task: 'job' }]); engine.running.delete(thread.id);
      assert.match(r, /b@example/); assert.equal(list[1].prompts().pop().model, 'haiku');
    }),
    it('Fast mode tells the model, uses the chosen agent model, and never picks a local one', [['claude', { ...A, haiku: 1 }], ['local', { kind: 'lmstudio' }]], {}, async ({ engine, list, thread, store }) => {
      thread.fast = true; const p = store.project(thread.projectId); assert.match(engine.notesFor(p, engine.team(thread, list[0]), list[0]), /Fast mode is on[^]*set model to opus for those/); assert.equal(engine.helperTool(thread.id).env.DUO_MAX_TASKS, '12');
      assert.equal(engine.team(thread, list[1]), null); list[0].enabled = false; assert.equal(engine.quick(thread), null); list[0].enabled = true;
      thread.fast = false; assert.doesNotMatch(engine.notesFor(p, engine.team(thread, list[0]), list[0]), /Fast mode/);
    }),
    it('a local chat stays on this Mac unless agents are chosen', [['claude', A], ['local', { kind: 'lmstudio' }]], {}, async ({ engine, list, thread }) => {
      assert.equal(engine.team(thread, list[1]), null); assert.ok(engine.team(thread, list[0])); thread.helpers = { provider: 'claude', id: 'opus' }; assert.ok(engine.team(thread, list[1]));
    }),
    it('switching off stops at the limit', [['claude', { ...A, limit: 1 }], ['claude', B]], { switchMode: 'off' }, async ({ say, list }) => {
      const e = await say('x'); assert.match(last(e, 'error').text, /Switching is off/); assert.equal(list[1].prompts().length, 0);
    }),
    it('asks before moving to an account set to ask first, mid-reply', [['claude', { ...A, limit: 1 }], ['claude', B]], {}, async ({ say, engine, list }) => {
      list[1].askFirst = true; let asked = 0;
      engine.on('ask', ({ id, ask }) => { asked += 1; assert.equal(ask.type, 'switch'); setTimeout(() => engine.answer(id, { decision: 'allow' }), 20); });
      assert.match(last(await say('x'), 'assistant').text, /b@example/); await say('y'); assert.equal(asked, 1);
    }),
    it('asks before a new message starts on a local model; no means nothing is loaded', [['claude', A], ['local', { kind: 'lmstudio' }]], {}, async ({ say, engine, list, store }) => {
      store.data.blocks[list[0].id] = { until: Date.now() + 1e6 }; let seen;
      engine.on('ask', ({ id, ask }) => { seen = ask; setTimeout(() => engine.answer(id, { decision: 'deny' }), 20); });
      const e = await say('x'); assert.match(seen.note, /36 GB/); assert.match(last(e, 'notice').text, /chose not to switch to LM Studio/); assert.deepEqual(list[1].server.calls, []);
    }),
    it('no to one account moves on to the next that needs no question', [['claude', { ...A, limit: 1 }], ['claude', B], ['codex', G]], {}, async ({ say, engine, list }) => {
      list[1].askFirst = true; engine.on('ask', ({ id, ask }) => { assert.equal(ask.other, list[2].name); setTimeout(() => engine.answer(id, { decision: 'deny' }), 20); });
      assert.match(last(await say('x'), 'assistant').text, /codex/); assert.equal(list[1].prompts().length, 0);
    }),
    it('signed-out account is skipped and flagged', [['claude', { ...A, auth: 1 }], ['claude', B]], {}, async ({ say, list }) => {
      const e = await say('x'); assert.match(last(e, 'assistant').text, /b@example/); assert.equal(list[0].problem, 'Signed out');
    }),
    it('a crash is reported and does not burn another account', [['claude', { ...A, crash: 1 }], ['claude', B]], {}, async ({ say, list }) => {
      const e = await say('x'); assert.ok(last(e, 'error')); assert.equal(list[1].prompts().length, 0);
    }),
    it('lost native history is rebuilt from the shared record', [['claude', A]], {}, async ({ say, list, engine, thread }) => {
      await say('remember this'); engine.closeSession(thread.id); fs.rmSync(path.join(list[0].dir, 'projects', `${thread.legs.claude.id}.jsonl`));
      const e = await say('go on'); assert.ok(!last(e, 'error')); assert.match(list[0].prompts()[1].prompt, /USER: remember this/);
    }),
    it('a local server takes over last, with its own memory size, and is unloaded after', [['claude', { ...A, limit: 1 }], ['local', { kind: 'lmstudio' }]], {}, async ({ say, list, engine, thread }) => {
      engine.on('ask', ({ id }) => setTimeout(() => engine.answer(id, { decision: 'allow' }), 20));
      const e = await say('build it'); assert.match(last(e, 'assistant').text, /claude local says hi/); assert.equal(last(e, 'switch').why, 'limit');
      const p = list[1].prompts()[0]; assert.equal(p.base, list[1].server.url); assert.equal(p.room, '65536'); assert.equal(p.model, 'small-coder'); assert.match(p.prompt, /USER: build it/);
      engine.closeSession(thread.id); await new Promise((r) => setTimeout(r, 400)); assert.deepEqual(list[1].server.calls, ['load small-coder', 'unload inst-1']);
    }),
    it('says how fast a local model writes, and only a local one', [['claude', A], ['local', { kind: 'lmstudio' }]], {}, async ({ say, engine, thread, list }) => {
      const seen = []; engine.on('speed', (m) => seen.push(m.speed));
      let e = await say('write at a steady pace'); assert.equal(last(e, 'assistant').speed, undefined); assert.equal(seen.length, 0); assert.equal(engine.next(thread).id, list[0].id);
      thread.model = { provider: `local:${list[1].id}`, id: 'small-coder' }; assert.equal(engine.next(thread).id, list[1].id);
      e = await say('again at a steady pace'); const { speed } = last(e, 'assistant'); const live = seen.filter(Boolean);
      assert.ok(speed > 15 && speed < 41, `${speed}`); assert.ok(live.length >= 1 && live.every((x) => x > 10 && x < 45), live.join()); assert.equal(seen.at(-1), null); // the 0.7 s of reading is left out
    }),
    it('a chosen local model that is not running never falls back to a plan', [['claude', A], ['local', { kind: 'ollama' }]], {}, async ({ say, list, thread }) => {
      thread.model = { provider: `local:${list[1].id}`, id: 'small-coder' }; await say('one'); assert.equal(list[1].prompts().length, 1);
      list[1].server.close(); const e = await say('two'); assert.match(last(e, 'error').text, /not running/); assert.equal(list[0].prompts().length, 0);
    }),
    it('a local model loaded with too little room says how to fix it', [['local', { kind: 'lmstudio', loaded: 4096 }]], {}, async ({ say }) => {
      assert.match(last(await say('x'), 'error').text, /only 4,096 tokens.*Eject it/);
    }),
    it('switching local models waits until the old one is out of memory', [['local', { kind: 'lmstudio', slow: 500 }]], {}, async ({ say, engine, list, thread }) => {
      engine.memory = async () => ({ total: 64e9, free: 60e9 }); const key = `local:${list[0].id}`;
      thread.model = { provider: key, id: 'small-coder' }; await say('one'); thread.model = { provider: key, id: 'big-coder' }; assert.ok(!last(await say('two'), 'error'));
      assert.deepEqual(list[0].server.calls, ['load small-coder', 'unload inst-1', 'load big-coder']);
      thread.model = { provider: key, id: 'small-coder' }; await say('three'); assert.deepEqual(list[0].server.calls.slice(3), ['unload inst-2', 'load small-coder']);
    }),
    it('a quiet chat gives up its local model only when the memory is needed', [['local', { kind: 'lmstudio' }]], {}, async ({ say, engine, list, thread, store }) => {
      let total = 256e9; engine.memory = async () => ({ total, free: total }); const key = `local:${list[0].id}`; const other = store.addThread(thread.projectId); const { calls } = list[0].server;
      thread.model = { provider: key, id: 'small-coder' }; other.model = { provider: key, id: 'big-coder' };
      await say('one'); await say('two', [], other); assert.deepEqual(calls, ['load small-coder', 'load big-coder']);
      engine.closeSession(other.id); total = 64e9; await say('three', [], other); assert.deepEqual(calls.slice(2), ['unload inst-2', 'unload inst-1', 'load big-coder']);
      const e = await say('four'); assert.ok(!last(e, 'error')); assert.deepEqual(calls.slice(5), ['unload inst-2', 'load small-coder']);
    }),
    it('a chat at work keeps its local model; the other asks, and goes on by itself after', [['local', { kind: 'lmstudio' }]], {}, async ({ say, engine, list, thread, store }) => {
      engine.memory = async () => ({ total: 64e9, free: 60e9 }); const key = `local:${list[0].id}`; const { calls } = list[0].server; const seen = [];
      const chat = (id) => { const t = store.addThread(thread.projectId); t.model = { provider: key, id }; return t; }; thread.model = { provider: key, id: 'small-coder' };
      const until = async (f) => { for (let i = 0; i < 80 && !f(); i += 1) await new Promise((r) => setTimeout(r, 50)); assert.ok(f()); };
      engine.on('ask', ({ id, ask }) => seen.push({ id, ask })); const busy = say('STALL'); await until(() => engine.sessions.has(thread.id));
      const b = chat('big-coder'); const p = say('two', [], b); await until(() => seen.length === 1); assert.ok(seen[0].ask.wait); assert.match(seen[0].ask.text, /still working with Small Coder/); assert.deepEqual(calls, ['load small-coder']);
      engine.stop(thread.id); await busy; assert.match(last(await p, 'assistant').text, /says hi/); assert.equal(engine.asks.size, 0); assert.deepEqual(calls, ['load small-coder', 'unload inst-1', 'load big-coder']);
      const again = say('STALL', [], b); await until(() => engine.running.has(b.id)); const c = say('no', []); await until(() => seen.length === 2); engine.answer(seen[1].id, { decision: 'deny' }); assert.equal(last(await c, 'notice').text, 'Stopped.'); assert.equal(calls.length, 3);
      const d = say('anyway'); await until(() => seen.length === 3); engine.answer(seen[2].id, { decision: 'allow' }); assert.ok(last(await d, 'assistant')); assert.deepEqual(calls.slice(3), ['load small-coder']);
      engine.stop(b.id); await again;
    }),
    it('stop keeps the partial reply', [['claude', A]], {}, async ({ say, engine, thread }) => {
      const p = say('STALL'); setTimeout(() => engine.stop(thread.id), 700); const e = await p;
      assert.equal(last(e, 'assistant').text, 'half a rep'); assert.equal(last(e, 'notice').text, 'Stopped.');
    }),
    it('permissions and questions reach the user; always stays in this chat', [['claude', A]], {}, async ({ say, engine, list }) => {
      const seen = []; engine.on('ask', ({ id, ask }) => { seen.push(ask.type); engine.answer(id, ask.type === 'question' ? { answers: { 'Which?': ['B'] } } : { decision: 'always' }); });
      assert.match(last(await say('need permission'), 'assistant').text, /allow/); assert.match(last(await say('question time'), 'assistant').text, /"B"/);
      assert.deepEqual(seen, ['permission', 'question']); assert.equal(list[0].log().find((l) => l.answer).answer.updatedPermissions[0].destination, 'session');
    }),
    it('messages sent while busy wait their turn', [['claude', { ...A, slow: 300 }]], {}, async ({ say, engine, thread, list }) => {
      const p = say('one'); engine.send(thread.id, 'two'); await p; await new Promise((ok) => engine.once('finished', ok));
      assert.deepEqual(list[0].prompts().map((x) => x.prompt), ['one', 'two']);
    }),
    it('ChatGPT leads, Claude helpers do the work, and helpers fail over too', [['codex', G], ['claude', { ...A, limit: 1 }], ['claude', B]], {}, async ({ say, thread, list }) => {
      thread.model = { provider: 'codex', id: 'gpt-astra' }; thread.helpers = { provider: 'claude', id: 'opus' };
      const e = await say('use the team'); const cards = e.filter((x) => x.type === 'helper');
      assert.equal(cards.length, 2); assert.ok(cards.every((c) => c.status === 'ok'), JSON.stringify(cards));
      const t = last(e, 'assistant').text; assert.match(t, /## One/); assert.match(t, /b@example/);
      const starts = list[2].log().filter((l) => l.start && l.argv.includes('--permission-mode')); assert.ok(starts.some((s) => s.argv.includes('default')) && starts.some((s) => s.argv.includes('acceptEdits')));
      assert.ok(starts.every((s) => !s.argv.includes('--mcp-config')));
    }),
    it('a main account set to ask first is not questioned because a backup is out', [['claude', A], ['claude', B]], {}, async ({ say, engine, list, store }) => {
      list[0].askFirst = true; store.data.blocks[list[1].id] = { until: Date.now() + 1e6 }; let asked = 0; engine.on('ask', ({ id }) => { asked += 1; setTimeout(() => engine.answer(id, { decision: 'deny' }), 10); });
      assert.match(last(await say('x'), 'assistant').text, /a@example/); assert.equal(asked, 0);
    }),
    it('a helper cannot pick an ask-first local model unless the user did', [['claude', A], ['local', { kind: 'lmstudio' }]], {}, async ({ engine, thread, list, store }) => {
      const go = async () => { engine.running.set(thread.id, { queue: [], sessions: new Set(), stopped: false }); const r = await engine.delegate(thread.id, [{ title: 'T', task: 'job', model: 'small-coder' }]); engine.running.delete(thread.id); return r; };
      const offered = () => /small-coder/.test(engine.helperTool(thread.id).env.DUO_MODELS);
      thread.helpers = { provider: 'claude', id: 'opus' }; assert.equal(offered(), false); assert.match(await go(), /ask you first/); assert.deepEqual(list[1].server.calls, []);
      thread.helpers = { provider: `local:${list[1].id}`, id: 'small-coder' }; assert.equal(offered(), true); assert.match(await go(), /says hi/);
      list[1].askFirst = false; thread.helpers = { provider: 'claude', id: 'opus' }; assert.equal(offered(), true); assert.match(await go(), /says hi/); assert.ok(store);
    }),
    it('stop while a helper model loads sends nothing and frees the memory', [['claude', A], ['local', { kind: 'lmstudio' }]], {}, async ({ engine, accounts, thread, list, store }) => {
      const load = accounts.useLocal.bind(accounts); accounts.useLocal = async (...a) => { await new Promise((r) => setTimeout(r, 300)); return load(...a); };
      thread.helpers = { provider: `local:${list[1].id}`, id: 'small-coder' }; engine.running.set(thread.id, { queue: [], sessions: new Set(), stopped: false });
      const p = engine.delegate(thread.id, [{ title: 'T', task: 'job', can_edit: true }]); setTimeout(() => engine.stop(thread.id), 100); await p; engine.running.delete(thread.id);
      assert.equal(list[1].prompts().length, 0); assert.equal(last(store.getEntries(thread.id), 'helper').status, 'stopped');
      await new Promise((r) => setTimeout(r, 400)); assert.deepEqual(list[1].server.calls, ['load small-coder', 'unload inst-1']);
    }),
    it('a chat deleted while it works leaves no file behind', [['claude', A]], {}, async ({ engine, thread, store }) => {
      const id = thread.id; const over = new Promise((ok) => engine.on('finished', ok)); engine.send(id, 'STALL'); await new Promise((r) => setTimeout(r, 600));
      engine.stop(id); engine.closeSession(id); const f = store.removeThread(id); fs.rmSync(f, { force: true }); await over; store.flush(); assert.equal(fs.existsSync(f), false);
    }),
    it('images reach Claude', [['claude', A]], {}, async ({ say, root, list }) => {
      const f = path.join(root, 'a.png'); fs.writeFileSync(f, 'x'); await say('look', [{ path: f }]); assert.match(list[0].prompts()[0].prompt, /^\[image\]\|look/);
    }),
  ]);
});
test('sign-in', { concurrency: 3 }, async (t) => {
  await Promise.all([
    t.test('Claude by code, with the link held for the user', async () => {
      const x = await make([['claude', {}]]); try {
        assert.equal(x.list[0].signedIn, false); await x.accounts.startLogin(x.list[0].id);
        await new Promise((ok) => x.accounts.on('login', (l) => l && l.url && l.manualUrl && ok())); assert.match(x.accounts.login.url, /localhost/); assert.match(x.accounts.login.manualUrl, /manual=1/);
        const done = new Promise((ok) => x.accounts.on('login', (l) => !l && ok())); x.accounts.loginCode('good'); await done;
        assert.equal(x.list[0].email, 'new@example.test'); assert.equal(x.list[0].signedIn, true);
      } finally { x.close(); }
    }),
    t.test('ChatGPT', async () => {
      const x = await make([['codex', {}]]); try {
        const done = new Promise((ok) => x.accounts.on('login', (l) => !l && ok())); await x.accounts.startLogin(x.list[0].id); await done; assert.equal(x.list[0].signedIn, true);
      } finally { x.close(); }
    }),
    t.test('same login twice is pointed out', async () => {
      const x = await make([['claude', A], ['claude', A]]); try { assert.equal(x.list.some((a) => a.twin), true); } finally { x.close(); }
    }),
  ]);
});
