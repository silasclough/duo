'use strict';
// Opens the real window (hidden) with stand-in accounts and temporary data, and uses the "Phone remote" settings.
// Run: npx electron test/remote-window.js <folder for pictures>
const fs = require('fs'); const os = require('os'); const path = require('path');
const { app, BrowserWindow, nativeTheme } = require('electron');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-remote-win-')));
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
const { Store } = require('../src/core/store'); const seed = new Store(process.env.DUO_DATA);
const dir = path.join(root, 'c1'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'main@example.test', used: 20, week: 41 }));
seed.data.accounts.push({ id: 'c1', provider: 'claude', name: 'Claude main', dir, enabled: true, signedIn: true, shared: false, size: null }); seed.writeMain(); seed.flush();
const { Remote } = require('../src/core/remote'); let r; const start = Remote.prototype.ui; Remote.prototype.ui = function ui(...a) { r = this; return start.apply(this, a); };
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 50000); await wait(1500);
  const w = BrowserWindow.getAllWindows()[0].webContents; w.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 80)}: ${e.message}`));
  const press = (t) => js(`[...document.querySelectorAll('.phone button')].find(b=>b.textContent.includes(${JSON.stringify(t)})).click()`);
  const text = () => js("return document.querySelector('.phone').innerText");
  const shot = async (n) => { for (const t of ['light', 'dark']) { nativeTheme.themeSource = t; await js("document.querySelector('.phone').scrollIntoView()"); await wait(400); fs.writeFileSync(path.join(out, `remote-${n}-${t}.png`), (await w.capturePage()).toPNG()); } };
  await js("[...document.querySelectorAll('.totals')][0].click();if(!document.querySelector('.phone')&&typeof show==='function')show('settings')"); await wait(700);
  if (!/Turn on/.test(await text()) || r.server) fail('not off to begin with'); await shot('off');
  await press('Turn on'); await wait(1500); if (!/Pair a phone/.test(await text())) fail(`not ready: ${await text()}`);
  await press('Show code'); await wait(500); if (!(await js("return document.querySelector('.phone svg.code path').getBBox().width>20"))) fail('no code drawn'); await shot('code');
  r.data.devices.push({ id: 'x1', name: 'Test iPhone', hash: 'x', pairedAt: Date.now(), seenAt: Date.now() - 6e5 }); await press('Cancel'); await wait(400);
  if (!/Test iPhone/.test(await text())) fail(`no phone listed: ${await text()}`); await shot('phones');
  await press('Remove'); await wait(400); if (/Test iPhone/.test(await text()) || r.data.devices.length) fail('phone not removed');
  await press('Turn off'); await wait(500); if (!/Turn on/.test(await text()) || (r.server && r.server.listening)) fail('still on');
  console.log(process.exitCode ? 'NOT OK' : 'OK'); app.exit(process.exitCode || 0);
});
