'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const path = require('path');
const { Follow } = require('../src/core/claude-follow'); const { slug } = require('../src/core/claude-history'); const { make } = require('./setup');
const until = async (what, fn) => { for (let i = 0; i < 120; i += 1) { if (fn()) return; await new Promise((ok) => setTimeout(ok, 50)); } assert.fail(`waited for: ${what}`); };
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

test('chats from Claude Code appear and grow by themselves, but not old, deleted, scheduled or continued ones', async () => {
  const t = await make([['claude', { email: 'a@x', used: 1 }]]); const { store } = t; const home = path.join(t.root, 'cc'); process.env.DUO_CLAUDE_PROJECTS = home; const work = path.join(t.root, 'site'); fs.mkdirSync(work); const dir = path.join(home, slug(work)); fs.mkdirSync(dir, { recursive: true });
  let n = 0; const line = (type, content, more) => { n += 1; return `${JSON.stringify({ parentUuid: n > 1 ? `u${n - 1}` : null, type, message: { role: type, id: `m${n}`, content }, uuid: `u${n}`, timestamp: new Date().toISOString(), cwd: work, entrypoint: 'claude-desktop', ...more })}\n`; };
  const chat = (id, ask = 'Fix the header', more) => { n = 0; fs.writeFileSync(path.join(dir, `${id}.jsonl`), line('user', ask, more) + line('assistant', [{ type: 'text', text: 'Done' }], more)); }; const add = (id, ...l) => fs.appendFileSync(path.join(dir, `${id}.jsonl`), l.join(''));
  const f = new Follow(store, t.engine, { quiet: 60 }); const has = (id) => store.data.threads.find((x) => x.importedFrom === id); const words = (id) => (has(id) ? store.getEntries(has(id).id).map((e) => e.text || e.title) : []);
  try {
    chat('old'); fs.utimesSync(path.join(dir, 'old.jsonl'), new Date(), new Date(Date.now() - 9e6)); f.start(); await f.work; assert.ok(!has('old'), 'an older chat came in unasked');
    chat('new'); chat('robot', 'nightly job', { isMeta: true }); chat('agent', 'x', { entrypoint: 'sdk-cli' }); await until('a new chat', () => has('new')); assert.deepEqual(words('new'), ['Fix the header', 'Done']); assert.equal(store.project(has('new').projectId).path, work); assert.equal(has('new').said, 1);
    const ids = store.getEntries(has('new').id).map((e) => e.id); n = 2; add('new', line('user', 'And the footer'), line('assistant', [{ type: 'text', text: 'Also done' }]), line('assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'sleep 9' } }]));
    await until('the rest of it', () => words('new').length === 4); assert.deepEqual(store.getEntries(has('new').id).slice(0, 2).map((e) => e.id), ids, 'what was there keeps its place'); assert.equal(has('new').said, 2); assert.equal(has('new').legs.claude.synced, 4);
    n = 2; add('old', line('user', 'again')); await until('an older chat that is used again', () => has('old')); assert.ok(!has('robot') && !has('agent'), 'a chat nobody typed in came in');
    // carried on in Duo: from here on they are separate
    fs.writeFileSync(path.join(t.list[0].dir, 'projects', 'new.jsonl'), '"x"\n'); await t.say('in Duo', [], has('new')); const mine = words('new'); n = 5; add('new', line('user', 'there again')); await pause(600); await f.work; assert.deepEqual(words('new'), mine);
    // deleted here: stays away, also after a restart
    store.removeThread(has('old').id); n = 9; add('old', line('user', 'more')); await pause(400); await f.work; f.stop(); f.start(); await f.work; assert.ok(!has('old'), 'a deleted chat came back');
    f.set(false); chat('off'); await pause(400); assert.ok(!has('off')); f.set(true); await f.work; assert.ok(!has('off'), 'a chat from while it was off came in');
  } finally { f.stop(); await f.work; delete process.env.DUO_CLAUDE_PROJECTS; t.close(); }
});

test('what is said in the Claude app in a conversation of Duo’s own comes back once, in order, and Claude is not told it again', async () => {
  const t = await make([['claude', { email: 'a@x', used: 1 }]]); const { store, thread: th } = t; const home = path.join(t.root, 'cc'); process.env.DUO_CLAUDE_PROJECTS = home; const work = t.project.path; const dir = path.join(home, slug(work)); fs.mkdirSync(dir, { recursive: true });
  let up = null; let n = 0; const line = (by, type, content) => { n += 1; const l = `${JSON.stringify({ parentUuid: up, type, message: { role: type, id: `m${n}`, content }, uuid: `u${n}`, timestamp: new Date().toISOString(), cwd: work, entrypoint: by })}\n`; up = `u${n}`; return l; };
  const f = new Follow(store, t.engine, { quiet: 60 }); const words = () => store.getEntries(th.id).filter((e) => ['user', 'assistant'].includes(e.type)).map((e) => e.text);
  try {
    f.start(); await f.work; await t.say('made in Duo'); const { id } = th.legs.claude; const file = path.join(dir, `${id}.jsonl`); const before = words(); assert.equal(t.engine.sessions.size, 1);
    fs.writeFileSync(file, line('sdk-cli', 'user', 'made in Duo') + line('sdk-cli', 'assistant', [{ type: 'text', text: 'hi' }])); await pause(500); await f.work; assert.deepEqual(words(), before, 'Duo’s own lines came in twice'); assert.equal(store.data.threads.length, 1);
    fs.appendFileSync(file, line('claude-desktop', 'user', 'now an artifact') + line('claude-desktop', 'assistant', [{ type: 'text', text: 'https://claude.ai/artifact/x' }]));
    await until('the messages from the app', () => words().length === before.length + 2); assert.deepEqual(words().slice(-2), ['now an artifact', 'https://claude.ai/artifact/x']); assert.equal(t.engine.sessions.size, 0, 'the old session would not know about them'); assert.equal(store.data.threads.length, 1);
    await t.say('and on in Duo'); const last = t.list[0].prompts().pop(); assert.equal(last.prompt, 'and on in Duo'); fs.appendFileSync(file, line('sdk-cli', 'user', 'and on in Duo')); await pause(600); await f.work; assert.equal(words().filter((w) => w === 'now an artifact').length, 1); assert.equal(words().filter((w) => w === 'and on in Duo').length, 1);
  } finally { f.stop(); await f.work; delete process.env.DUO_CLAUDE_PROJECTS; t.close(); }
});
