'use strict';
// Duo's core with stand-in accounts, serving the phone remote, for trying the iPhone app in the simulator.
// Uses a temporary data folder and no real plans. Run: node test/remote-dev.js [port]. Commands on stdin:
// pair, drop (cut every connection), off, on, remove, quit. It prints a pairing code when it starts.
const path = require('path'); const fs = require('fs');
const { make } = require('./setup'); const { Remote } = require('../src/core/remote');
(async () => {
  const x = await make([['claude', { email: 'a@example.test', used: 34, week: 61 }], ['codex', { email: 'g@example.test' }], ['claude', { email: 'b@example.test', used: 97, week: 20 }], ['local', { kind: 'lmstudio' }]]);
  const { store, engine, list, project } = x; const [c, g] = list;
  c.name = 'Claude main'; g.name = 'ChatGPT Plus'; list[2].name = 'Claude second'; project.name = 'my-website';
  const other = path.join(x.root, 'recipes'); fs.mkdirSync(other); const p2 = store.addProject(other); const entries = (t, l) => { store.entries.set(t.id, l.map((e, i) => ({ id: `${t.id}-${i}`, ts: Date.now() - 6e5 + i * 1000, ...e }))); store.saveThread(t.id); };
  const t0 = x.thread; t0.title = 'Make the header stick'; t0.lastAccountId = g.id; t0.lastModel = 'GPT Astra';
  const claude = { accountId: c.id, provider: 'claude' }; const codex = { accountId: g.id, provider: 'codex' };
  entries(t0, [
    { type: 'user', text: 'The header should stay at the top when I scroll. Can you fix it?', files: [{ path: '/x/screenshot.png' }] }, { type: 'thinking', text: 'The header is a normal block, so it scrolls away.', ...claude },
    { type: 'tool', name: 'Read', title: 'src/header.css', status: 'ok', output: '.header { display: flex; }' }, { type: 'tool', name: 'Read', title: 'src/App.jsx', status: 'ok', output: 'export default App' }, { type: 'tool', name: 'Edit', title: 'src/header.css', status: 'ok', diff: '-.header { display: flex; }\n+.header { display: flex; position: sticky; top: 0; z-index: 10; }' }, { type: 'tool', name: 'Bash', title: 'npm test', status: 'error', output: '1 failing: header is sticky' },
    { type: 'assistant', text: 'The header now uses `position: sticky`. One test still expects the old layout.\n\n## What changed\n\n- **header.css** keeps the bar at the top\n- The shadow only shows once you scroll\n\n```css\n.header {\n  position: sticky;\n  top: 0;\n}\n```\n\n| Browser | Works |\n|---|---|\n| Safari | Yes |\n| Chrome | Yes |', ...claude },
    { type: 'user', text: 'Fix the test too' }, { type: 'switch', from: 'Claude main', to: 'ChatGPT Plus', fromId: c.id, toId: g.id, fromProvider: 'claude', provider: 'codex', model: 'GPT Astra', why: 'limit' },
    { type: 'tool', name: 'Command', title: 'npm test', status: 'ok', output: '12 passing' }, { type: 'helper', title: 'Check other pages', task: 'Look', model: 'Haiku', account: 'Claude second', provider: 'claude', status: 'ok', steps: [{ name: 'Read', title: 'about.html', status: 'ok' }], text: 'No other page overrides the header.' }, { type: 'assistant', text: 'All 12 tests pass now.', ...codex },
  ]);
  const add = (p, title, a, l) => { const t = store.addThread(p.id); t.title = title; t.lastAccountId = a.id; t.lastModel = a === g ? 'GPT Astra' : 'Opus'; entries(t, l); return t; };
  const t1 = add(project, 'Tidy up the image folder', c, [{ type: 'user', text: 'Tidy up the images' }, { type: 'assistant', text: 'Done.', ...claude }]); add(p2, 'Scale the bread recipe to three loaves', g, [{ type: 'user', text: 'Three loaves please' }, { type: 'assistant', text: 'Use 1.5 kg flour.', ...codex }]);
  t1.model = { provider: 'claude', id: 'opus' }; t0.model = { provider: 'claude', id: 'opus' };
  const remote = new Remote(store, engine, process.argv[3] === 'tailscale' ? { name: 'Test Mac' } : { address: () => '127.0.0.1', loopback: true, name: 'Test Mac' }); remote.data.port = Number(process.argv[2]) || 0;
  await remote.set(true); if (remote.problem) { console.log(remote.problem); process.exit(1); }
  const cmd = {
    pair() { remote.pair(); console.log('CODE', remote.state().pairing.code); }, drop() { for (const s of [...remote.sockets]) s.destroy(); }, off: () => remote.set(false), on: () => remote.set(true),
    remove() { for (const d of [...remote.data.devices]) remote.remove(d.id); }, ask() { c.set({ email: 'a@example.test', used: 34, week: 61 }); engine.send(t1.id, 'need permission'); }, slow() { c.set({ email: 'a@example.test', long: 1, used: 34, week: 61 }); }, fast() { c.set({ email: 'a@example.test', used: 34, week: 61, slow: 1500 }); },
    devices() { console.log(JSON.stringify(remote.state().devices)); }, count() { console.log('prompts', c.prompts().length); }, async quit() { await remote.close(); x.close(); process.exit(0); },
  };
  cmd.pair(); require('readline').createInterface({ input: process.stdin }).on('line', async (l) => { if (Object.hasOwn(cmd, l.trim())) { await cmd[l.trim()](); console.log('ok', l.trim()); } });
})();
