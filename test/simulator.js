'use strict';
// Uses a real iOS simulator inside the real window (hidden), as the user and through the assistant's tools.
// Makes its own simulator and deletes it afterwards. Needs Xcode and native/build/simulator (scripts/build-app.sh makes it).
// Run: npx electron test/simulator.js <folder for pictures>
const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const { app, BrowserWindow, nativeImage } = require('electron');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-sim-')));
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
const simctl = (...a) => execFileSync('/usr/bin/xcrun', ['simctl', ...a], { encoding: 'utf8' }).trim();
const runtime = JSON.parse(simctl('list', 'runtimes', '-j')).runtimes.filter((r) => r.isAvailable && /iOS/.test(r.name)).pop(); const type = runtime.supportedDeviceTypes.filter((d) => /^iPhone \d+$/.test(d.name)).sort((a, b) => a.name.slice(7) - b.name.slice(7)).pop();
const id = simctl('create', 'Duo window test', type.identifier, runtime.identifier);
const end = (code) => { try { simctl('shutdown', id); } catch { /* already off */ } simctl('delete', id); app.exit(code); };
const { Store } = require('../src/core/store'); const seed = new Store(process.env.DUO_DATA); const dir = path.join(root, 'c1'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'me@example.test', used: 20, week: 10 }));
seed.data.accounts.push({ id: 'c1', provider: 'claude', name: 'Claude main', dir, enabled: true, signedIn: true, shared: false, size: null }); seed.data.settings.shareSetup = false; seed.writeMain(); seed.flush();
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
process.on('uncaughtException', (e) => { console.log('FAIL', e.stack); end(1); }); process.on('unhandledRejection', (e) => { console.log('FAIL', e.stack); end(1); });
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); end(1); }, 110000); await wait(1500);
  const w = BrowserWindow.getAllWindows()[0].webContents; w.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 90)}: ${e.message}`));
  let seen = 0; const use = async (...steps) => { await js(`const b=document.querySelector('textarea.say');b.value=${JSON.stringify(`PHONE ${JSON.stringify(steps)}`)};b.dispatchEvent(new Event('input'));await send()`); let all = []; for (let i = 0; i < 1500; i += 1) { await wait(80); all = !fs.existsSync(path.join(dir, 'log.jsonl')) ? [] : fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').split('\n').filter((l) => l.endsWith('}')).map((l) => JSON.parse(l)).filter((x) => x.browse); if (all.length >= seen + steps.length && !await js('return !!S.running[cur]')) break; } const mine = all.slice(seen).map((x) => ({ text: x.r.content.map((c) => c.text || '').join(), image: (x.r.content.find((c) => c.type === 'image') || {}).data, bad: !!x.r.isError })); seen = all.length; return mine; };
  const save = (name, b64) => fs.writeFileSync(path.join(out, name), Buffer.from(b64, 'base64'));
  await js("[...document.querySelectorAll('#side button')].find(b=>b.textContent.includes('New chat')).click()"); await wait(400);
  let l = await use(['tap', { x: 1, y: 1, what: 'too early' }], ['devices', {}]); if (!l[0].bad) fail('tapped with no simulator open'); if (!l[1].text.includes(id)) fail(`devices: ${l[1].text}`);
  const t = Date.now(); l = await use(['open', { device: id }], ['tap', { x: 1, y: 1, what: 'before looking' }], ['look', {}]); console.log('started in', Math.round((Date.now() - t) / 1000), 's'); if (l[0].bad || !l[1].bad || !l[2].image) fail(JSON.stringify(l.map((x) => x.text)));
  await wait(1500); if (!await js("return tab==='simulator'&&!document.querySelector('.simscreen img').hidden&&document.querySelector('.simbar select').value==='" + id + "'")) fail('the panel does not show the simulator');
  const size = nativeImage.createFromBuffer(Buffer.from(l[2].image, 'base64')).getSize();
  l = await use(['run', { app: 'com.apple.Preferences' }], ['look', {}]); if (l[0].bad) fail(l[0].text); await wait(7000); // slow the first time
  l = await use(['look', {}], ['swipe', { x: 250, y: 400, to_x: 250, to_y: 900, what: 'pull down' }], ['tap', { x: 250, y: size.height * 0.93, what: 'search' }], ['type', { text: 'Wi-Fi_1 é', what: 'search' }], ['look', {}], ['run', { app: 'missing.app' }], ['url', { url: 'file:///etc/hosts' }]);
  if (l.slice(0, 5).some((x) => x.bad)) fail(JSON.stringify(l.map((x) => x.text))); save('sim-typed.jpg', l[4].image); if (execFileSync('/usr/bin/xcrun', ['simctl', 'pbpaste', id], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }) !== 'Wi-Fi_1 é') fail('accents are garbled'); if (!l[5].bad || !l[6].bad) fail('a missing app or a file address was accepted');
  if (!await js("return /simulator/i.test(document.querySelector('.log').innerText)")) fail('the steps are not shown');
  // the user: Home by button, open an app by mouse, type by keyboard
  await js("[...document.querySelectorAll('.simbar button')][0].click()"); await wait(1500);
  const box = JSON.parse(await js("const r=document.querySelector('.simscreen img').getBoundingClientRect();return JSON.stringify([r.x,r.y,r.width,r.height])")); if (Math.abs(box[2] / box[3] - size.width / size.height) > 0.01) fail(`the screen is stretched: ${box}`);
  const before = await js("return document.querySelector('.simscreen img').src"); const at = { x: Math.round(box[0] + box[2] * 0.85), y: Math.round(box[1] + box[3] * 0.485) }; // Settings
  for (const e of ['mouseMove', 'mouseDown', 'mouseUp']) { w.sendInputEvent({ type: e, ...at, button: 'left', clickCount: 1 }); await wait(80); } await wait(2500);
  if (before === await js("return document.querySelector('.simscreen img').src")) fail('a click on the screen did nothing'); fs.writeFileSync(path.join(out, 'sim-panel.png'), (await w.capturePage()).toPNG());
  const s2 = { x: Math.round(box[0] + box[2] * 0.4), y: Math.round(box[1] + box[3] * 0.93) }; for (const e of ['mouseMove', 'mouseDown', 'mouseUp']) { w.sendInputEvent({ type: e, ...s2, button: 'left', clickCount: 1 }); await wait(80); } await wait(1500);
  for (const k of ['o', 'k']) { w.sendInputEvent({ type: 'keyDown', keyCode: k }); w.sendInputEvent({ type: 'char', keyCode: k }); w.sendInputEvent({ type: 'keyUp', keyCode: k }); } await wait(900); fs.writeFileSync(path.join(out, 'sim-keys.png'), (await w.capturePage()).toPNG());
  await js("await duo.call('setThread',cur,{mode:'plan'})"); l = await use(['look', {}], ['press', { key: 'home' }]); if (l[0].bad || !l[1].bad) fail('plan mode'); await js("await duo.call('setThread',cur,{mode:'edits'})");
  await js("panel('simulator')"); await wait(300); let frames = 0; const h = await js("window.n=0;duo.on(m=>{if(m.type==='simulator-frame')window.n++});return 1"); l = await use(['press', { key: 'home' }], ['look', {}]); frames = await js('return window.n'); if (h && frames > 1) fail(`${frames} pictures sent to a closed panel`); if (l.some((x) => x.bad)) fail('does not work with the panel closed'); if (await js("return tab==='simulator'")) fail('the panel came back after the user closed it');
  await js("panel('simulator')"); await wait(700); await js("[...document.querySelectorAll('.simbar button')][1].click()"); await wait(4000); if (JSON.parse(simctl('list', 'devices', '-j')).devices && /Booted/.test(simctl('list', 'devices').split('\n').find((x) => x.includes(id)))) fail('turning it off did nothing'); if (!await js("return /Choose a simulator/.test(document.querySelector('.simscreen').innerText)")) fail('the panel does not say it is off');
  console.log('done'); end(process.exitCode || 0);
});
