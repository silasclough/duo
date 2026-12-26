'use strict';
// Checks a built Duo.app with the real tools, up to the sign-in link. Run: node test/built-app.js <Duo.app>
const { spawn, spawnSync } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
const bin = path.join(process.argv[2], 'Contents/MacOS/Duo'); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-b-')); const port = 9300 + (process.pid % 500);
const env = { HOME: os.homedir(), USER: os.userInfo().username, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir() };
const r = spawnSync(bin, [path.join(process.argv[2], 'Contents/Resources/app/src/core/helper-server.js')], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n', encoding: 'utf8', timeout: 10000 });
console.log('helper tool in built app:', /delegate_tasks/.test(r.stdout));
spawnSync('say', ['-o', path.join(root, 's.aiff'), 'Ask Claude Code to refactor the settings page.']);
const p = spawn(bin, [`--remote-debugging-port=${port}`], { env: { ...env, DUO_DATA: root, DUO_SHOT: '1', DUO_DICTATE_FILE: path.join(root, 's.aiff'), DUO_WHISPER: path.join(os.homedir(), 'Library/Application Support/Duo/whisper/bin/python'), DUO_PARAKEET: path.join(os.homedir(), 'Library/Application Support/Duo/parakeet/bin/python') }, stdio: 'ignore' });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
(async () => {
  let page; for (let i = 0; i < 40 && !page; i += 1) { await wait(400); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && x.url.includes('index.html')); } catch { /* starting */ } }
  if (!page) throw new Error('window did not open');
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((ok) => { ws.onopen = ok; }); let n = 0; const w = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (w.has(d.id)) w.get(d.id)(d.result); };
  const js = (e) => new Promise((ok) => { n += 1; w.set(n, (x) => ok(x.result.value)); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: `(async()=>{${e}})()`, awaitPromise: true, returnByValue: true } })); });
  await wait(1500); console.log('tools found:', JSON.stringify(await js('return S.tools')));
  for (const k of ['claude', 'codex']) { await js(`await duo.call('addAccount','${k}',false)`); let l; for (let i = 0; i < 30; i += 1) { await wait(300); l = await js('return S.login'); if (l && (l.ready || l.error)) break; } console.log(`${k} sign-in link ready:`, l && l.ready, (l && l.error) || ''); }
  await js("await duo.call('refresh')"); await wait(300); console.log('models:', JSON.stringify(await js('return Object.fromEntries(Object.entries(S.models).map(([k,v])=>[k,v.map(m=>m.name)]))')));
  console.log('problems:', JSON.stringify(await js('return S.accounts.map(a=>a.problem)')));
  await js("window.heard=[]; duo.on((m)=>{ if (m.type==='dictation') heard.push(m.event); }); await duo.call('dictate','start')");
  let d; for (let i = 0; i < 40 && !d; i += 1) { await wait(300); d = await js("return (heard.find((e)=>e.type==='done')||{}).text"); }
  console.log('dictation heard:', d, 'by', JSON.stringify(await js("return duo.call('speechModels')")));
})().catch((e) => { console.log('FAIL', e.message); process.exitCode = 1; }).finally(async () => { p.kill(); await wait(1500); fs.rmSync(root, { recursive: true, force: true }); process.exit(); });
