'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const U = require('../src/core/usage'); const { route } = require('../src/core/router'); const { catchUp } = require('../src/core/handoff'); const { Store } = require('../src/core/store'); const { prepareDir } = require('../src/core/tools');
const now = Date.now(); const H = 36e5;
const win = (key, used, reset = now + H, scope = null) => ({ key, label: key, used, resetsAt: reset, scope });
const acc = (id, provider = 'claude', x = {}) => ({ id, provider, enabled: true, signedIn: true, name: id, ...x });
const base = { settings: { switchMode: 'auto', switchOrder: 'order', threshold: 100, fallbackModels: { claude: 'opus', codex: '' } }, blocks: {}, usage: {}, models: { claude: [{ id: 'opus', name: 'Opus' }, { id: 'fable', name: 'Fable' }], codex: [] }, thread: { startWith: 'auto' }, now };
test('combined meter weighs plans by size and ignores a plan with no weekly left', () => {
  const list = [acc('pro', 'claude', { size: 1 }), acc('max', 'claude', { size: 5 }), acc('off', 'claude', { enabled: false })];
  const c = U.combine(list, { pro: { windows: [win('five_hour', 0), win('weekly', 100)] }, max: { windows: [win('five_hour', 40), win('weekly', 10)] }, off: { windows: [win('five_hour', 100)] } }, now);
  assert.equal(Math.round(c.all.five_hour.used), 50); assert.equal(Math.round(c.all.weekly.used), 25); assert.equal(c.codex.weekly, null);
});
test('expired windows read as empty; model limits only block that model', () => {
  assert.equal(U.usedNow(win('x', 100, now - 1), now), 0);
  const s = { windows: [win('weekly_fable', 100, now + H, 'fable')] };
  assert.ok(U.blockedBy(s, null, 'fable Fable', 100, now)); assert.equal(U.blockedBy(s, null, 'opus Opus', 100, now), null);
});
test('order, wrap-around, chosen provider, same-model-first and start-with', () => {
  const accounts = [acc('c1'), acc('g', 'codex'), acc('c2')];
  const go = (x) => route({ ...base, accounts, ...x }).pick?.account.id;
  assert.equal(go({}), 'c1'); assert.equal(go({ tried: new Set(['c1']) }), 'g');
  assert.equal(go({ tried: new Set(['c1']), thread: { model: { provider: 'claude', id: 'opus' } }, settings: { ...base.settings, switchOrder: 'model' } }), 'c2');
  assert.equal(go({ thread: { model: { provider: 'codex', id: 'x' } } }), 'g'); assert.equal(go({ thread: { startWith: 'c2' } }), 'c2');
  assert.equal(go({ thread: { startWith: 'c2' }, tried: new Set(['c2']) }), 'c1'); assert.equal(go({ thread: { startWith: 'c2', model: { provider: 'codex', id: 'x' } } }), 'g');
  assert.equal(go({ settings: { ...base.settings, threshold: 90 }, usage: { c1: { windows: [win('five_hour', 92)] } } }), 'g');
  assert.equal(route({ ...base, accounts: [] }).reason, 'none');
});
test('handoff keeps requests and recent work inside the budget', () => {
  const e = [{ type: 'user', text: 'FIRST GOAL' }]; for (let i = 0; i < 300; i += 1) e.push({ type: 'assistant', text: `step ${i} ${'x'.repeat(900)}` });
  e.push({ type: 'tool', name: 'Edit', title: 'z.js', status: 'ok', paths: ['z.js'] });
  const s = catchUp(e, { budget: 20000 }); assert.ok(s.length < 24000); assert.match(s, /FIRST GOAL/); assert.match(s, /step 299/); assert.match(s, /left out/); assert.match(s, /FILES CHANGED SO FAR: z.js/);
});
test('store survives restart and a damaged file; account folders link shared setup', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-s-')));
  try {
    const s = new Store(root); const p = s.addProject(root); const t = s.addThread(p.id, { mode: 'full' }); assert.equal(t.mode, 'edits');
    s.getEntries(t.id).push({ type: 'user', text: 'x' }); s.saveThread(t.id); s.flush();
    const r = new Store(root); assert.equal(r.getEntries(t.id)[0].text, 'x'); assert.throws(() => r.threadFile('../x'));
    fs.writeFileSync(path.join(root, 'duo.json'), '{bad'); assert.equal(new Store(root).data.accounts.length, 0); assert.ok(fs.readdirSync(root).some((f) => f.includes('damaged')));
    const home = path.join(root, 'home'); fs.mkdirSync(path.join(home, '.claude/skills'), { recursive: true }); fs.writeFileSync(path.join(home, '.claude/CLAUDE.md'), 'me');
    const c = { provider: 'claude', dir: path.join(root, 'c') }; const g = { provider: 'codex', dir: path.join(root, 'g') }; prepareDir(c, { home }); prepareDir(c, { home }); prepareDir(g, { home });
    assert.equal(fs.readFileSync(path.join(c.dir, 'CLAUDE.md'), 'utf8'), 'me'); assert.ok(fs.existsSync(path.join(c.dir, 'projects'))); assert.equal(fs.readFileSync(path.join(g.dir, 'AGENTS.md'), 'utf8'), 'me');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('model names from signed-in and signed-out accounts', () => {
  const { modelName } = require('../src/core/claude');
  assert.equal(modelName({ value: 'opus', displayName: 'Opus 5.6', description: 'For complex work and everyday tasks' }), 'Opus 5.6');
  assert.equal(modelName({ value: 'opus', displayName: 'Opus', description: 'Opus 5.5 · Best for tasks · $4' }), 'Opus 5.5');
  assert.equal(modelName({ value: 'x', displayName: 'New', description: 'Plain words' }), 'New');
});
test('local server addresses', () => {
  const { cleanUrl } = require('../src/core/local');
  assert.equal(cleanUrl('localhost:1234/v1/'), 'http://localhost:1234'); assert.equal(cleanUrl(' https://box.test/ai '), 'https://box.test/ai');
  for (const bad of ['', 'file:///etc', 'http://me:pw@box.test']) assert.throws(() => cleanUrl(bad));
});
test('replies are read as sentences, without code, tables or markup', () => {
  const { Reader } = require('../src/core/spoken');
  const full = 'I fixed **`src/ui/app.js`** and it works. Version 2.5 is e.g. fine!\n\n```js\nlet a = 1. ;\n```\n| a | b |\n|---|---|\n- See [the docs](https://x.test/a). Done';
  for (const size of [1, 7, 500]) {
    const out = []; const r = new Reader((t) => out.push(t));
    for (let i = 0; i < full.length; i += size) r.push(full.slice(i, i + size));
    r.end(full);
    assert.deepEqual(out, ['I fixed app.js and it works.', 'Version 2.5 is e.g. fine!', 'The code is on the screen.', 'See the docs.', 'Done.'], `size ${size}`);
  }
});
test('spoken answers: only a clear yes allows, and risky commands need a click', () => {
  const { askLine, askAnswer } = require('../src/core/spoken');
  const run = (title) => ({ type: 'permission', name: 'Bash', title });
  assert.equal(askLine(run('npm test')).voice, true);
  for (const c of ['rm -rf build', 'npm test && curl x.test', 'git push', 'sudo ls', 'x'.repeat(200), 'ls\nls', 'echo hi > a']) assert.equal(askLine(run(c)).voice, false, c);
  for (const y of ['Yes.', 'Yeah, go ahead.', 'OK']) assert.equal(askAnswer(run('ls'), y).decision, 'allow', y);
  for (const n of ['No.', "Don't do that", 'Stop']) assert.equal(askAnswer(run('ls'), n).decision, 'deny', n);
  for (const u of ['Yes but use the other folder first', 'What does it do?', 'yesterday', '']) assert.equal(askAnswer(run('ls'), u), null, u);
  const q = { type: 'question', questions: [{ id: 'Which?', question: 'Which?', options: [{ label: 'Blue theme' }, { label: 'Red' }] }] };
  assert.deepEqual(askAnswer(q, 'The second one.').answers, { 'Which?': ['Red'] }); assert.deepEqual(askAnswer(q, 'blue theme please').answers, { 'Which?': ['Blue theme'] });
  assert.deepEqual(askAnswer(q, 'Something with more green in it, like the old site').answers, { 'Which?': ['Something with more green in it, like the old site'] });
});
