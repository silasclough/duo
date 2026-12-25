'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DUO_CLAUDE_BIN = path.join(__dirname, 'fakes/claude');
process.env.DUO_CODEX_BIN = path.join(__dirname, 'fakes/codex');
process.env.ANTHROPIC_API_KEY = 'must-not-leak'; process.env.OPENAI_API_KEY = 'must-not-leak';
const { Store } = require('../src/core/store'); const { Accounts } = require('../src/core/accounts'); const { Engine } = require('../src/core/engine');
// Never touch the real home folder: shared history goes to a temporary one.
exports.make = async (specs, settings = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-')));
  const store = new Store(path.join(root, 'app'));
  Object.assign(store.data.settings, settings, { shareSetup: false });
  const accounts = new Accounts(store);
  const engine = new Engine(store, accounts, { nodeBin: process.execPath });
  const history = path.join(root, 'history'); fs.mkdirSync(history);
  const list = specs.filter(([p]) => p !== 'local').map(([provider, cfg]) => {
    const a = accounts.add(provider);
    if (provider === 'claude') { a.shared = true; fs.symlinkSync(history, path.join(a.dir, 'projects')); }
    a.set = (c) => fs.writeFileSync(path.join(a.dir, 'fake.json'), JSON.stringify(c));
    a.set(cfg);
    a.log = () => { try { return fs.readFileSync(path.join(a.dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
    a.prompts = () => a.log().filter((x) => x.prompt);
    return a;
  });
  await accounts.checkAll();
  const servers = [];
  for (const [, cfg] of specs.filter(([p]) => p === 'local')) {
    const s = await require('./fakes/local-server').start(cfg); servers.push(s);
    const a = await accounts.addLocal(s.url); a.server = s;
    a.prompts = () => { try { return fs.readFileSync(path.join(a.dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.prompt); } catch { return []; } };
    fs.writeFileSync(path.join(a.dir, 'fake.json'), JSON.stringify({ email: 'local' })); list.push(a);
  }
  const dir = path.join(root, 'proj'); fs.mkdirSync(dir);
  const project = store.addProject(dir);
  const thread = store.addThread(project.id);
  const say = (text, files, t = thread) => new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('no reply in 6s')), 6000);
    const done = (e) => { if (e.threadId === t.id) { clearTimeout(timer); engine.off('finished', done); ok(store.getEntries(t.id)); } };
    engine.on('finished', done); engine.send(t.id, text, files);
  });
  const close = () => { servers.forEach((s) => s.close()); engine.close(); accounts.close(); store.flush(); fs.rmSync(root, { recursive: true, force: true }); };
  return { root, store, accounts, engine, list, project, thread, say, close };
};
exports.last = (entries, type) => entries.filter((e) => e.type === type).pop();
