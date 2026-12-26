'use strict';
// The chat list in the sidebar: most used first, the rest folded away, pinning, folding a project.
// npx electron test/chats.js <folder for screenshots> [a copy of a Duo data folder to look at instead]
const { app, BrowserWindow, nativeTheme } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true }); const real = process.argv[3]; const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-chats-')));
Object.assign(process.env, { DUO_DATA: real ? path.resolve(real) : path.join(root, 'app'), DUO_SHOT: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
if (!real) {
  const { Store } = require('../src/core/store'); const seed = new Store(process.env.DUO_DATA); const now = Date.now();
  const add = (p, title, n, days) => seed.importThread(p.id, { from: title, title, at: now - days * 864e5, entries: Array.from({ length: Math.max(n, 1) }, (_, i) => ({ id: `${title}${i}`, type: n ? 'user' : 'assistant', text: 'x', ts: now - days * 864e5 })) });
  for (const n of ['Shop', 'Farm']) { const dir = path.join(root, n); fs.mkdirSync(dir); const p = seed.addProject(dir); if (n === 'Shop') { add(p, 'Only chat', 2, 3); add(p, 'Second chat', 1, 4); } else { add(p, 'Main one', 90, 5); add(p, 'Main two', 60, 6); add(p, 'Third', 20, 4); for (let i = 1; i < 21; i += 1) add(p, `Small ${i}`, i % 3, 2); } }
  for (const [id, used] of [['c1', 20], ['c2', 5]]) { const dir = path.join(root, id); fs.mkdirSync(dir); fs.mkdirSync(path.join(root, 'hist'), { recursive: true }); fs.symlinkSync(path.join(root, 'hist'), path.join(dir, 'projects')); fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: `${id}@example.test`, used, week: 10 })); seed.data.accounts.push({ id, provider: 'claude', name: id === 'c1' ? 'Claude main' : 'Claude second', dir, enabled: true, signedIn: true, shared: true, size: null }); }
  seed.data.settings.shareSetup = false; seed.writeMain(); seed.flush();
}
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
process.on('uncaughtException', (e) => { console.log('FAIL', e.stack); app.exit(1); }); process.on('unhandledRejection', (e) => { console.log('FAIL', e.stack); app.exit(1); });
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 40000); await wait(1800);
  const w = BrowserWindow.getAllWindows()[0].webContents; w.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 90)}: ${e.message}`)); const shot = async (name) => { for (const t of ['dark', 'light']) { nativeTheme.themeSource = t; await wait(250); fs.writeFileSync(path.join(out, `${name}-${t}.png`), (await w.capturePage()).toPNG()); } };
  if (real) { await shot('real'); app.exit(process.exitCode || 0); return; }
  const farm = "const f=[...document.querySelectorAll('.project')].find(p=>p.querySelector('.fold .cut').textContent==='Farm');"; const names = () => js(`${farm}return [...f.querySelectorAll('.thread .grow')].map(x=>x.textContent).join()`); const press = async (sel) => { await js(`${farm}f.querySelector('${sel}').click()`); await wait(150); };
  const is = async (want, what) => { const got = await names(); if (got !== want) fail(`${what}: ${got}`); }; const id = (t) => `S.threads.find(t=>t.title==='${t}').id`;
  await js(`await go(${id('Only chat')})`); await is('Main one,Main two,Third', 'the main chats'); await shot('chats');
  if (await js(`${farm}return f.querySelector('.more').textContent`) !== 'Show 20 more') fail('the count of the rest'); if (await js("return [...document.querySelectorAll('.project')].find(p=>p.innerText.includes('Only chat')).querySelector('.more')")) fail('a short list is folded');
  await press('.more'); if ((await names()).split(',').length !== 23) fail('Show more'); await press('.more'); await is('Main one,Main two,Third', 'Show fewer');
  await js(`await go(${id('Small 3')})`); await is('Main one,Main two,Third,Small 3', 'the open chat'); await js(`await go(${id('Only chat')})`); await is('Main one,Main two,Third', 'after leaving it');
  await press('.more'); await js(`${farm}[...f.querySelectorAll('.thread')].find(x=>x.textContent.includes('Small 7')).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`); await wait(100); await js("[...document.querySelectorAll('#pop button')].find(b=>b.textContent.includes('Pin')).click()"); await wait(300); await press('.more'); await is('Small 7,Main one,Main two,Third', 'pinned'); await shot('pinned');
  await press('.fold'); await is('', 'folded'); await shot('folded'); w.reload(); await wait(1200); await is('', 'still folded after a restart'); await js(`await go(${id('Main two')})`); await is('Small 7,Main one,Main two,Third', 'opening a chat unfolds its project');
  await js(`await go(${id('Small 5')});const b=document.querySelector('textarea.say');b.value='x';`); await js(`await duo.call('send',${id('Small 5')},'hi',[])`); await wait(500); await js(`await go(${id('Only chat')})`); if (!(await names()).includes('Small 5')) fail('a chat used today is hidden'); 
  // the two tabs
  const tab = () => js("return document.querySelector('#side .kinds .on').textContent"); const press2 = async (t, sel) => { await js(`[...document.querySelectorAll('${sel} button')].find(b=>b.textContent.includes('${t}')).click()`); await wait(400); }; const box = () => js("return document.querySelector('.projects').innerText");
  if (await tab() !== 'Code') fail('a project chat is on the Code tab'); await press2('Chat', '#side .kinds'); if (!/No chats yet/.test(await box()) || await js("return [...document.querySelectorAll('#side nav button')].some(b=>/Open project/.test(b.textContent))")) fail(`the Chats tab shows: ${await box()}`);
  await press2('New chat', '#side nav'); if (!await js('return S.projects.find(p=>p.id===thread().projectId).loose')) fail('a new chat on the Chats tab has a folder');
  await js("await duo.call('send',cur,'What is a leap year?',[])"); await wait(1200); if (await js('return thread().lastAccountId') !== 'c1') fail('a plain chat does not start on the first account'); if (!/leap year/.test(await box()) || /Farm/.test(await box())) fail(`the Chats tab shows: ${await box()}`); const chrome = () => js("return [document.querySelector('#main>header').innerText,document.querySelector('.chips').innerText,document.querySelector('#panel').hidden].join(' ')"); if (/Changes|Files|Notes|Simulator|Edit files|Agents|Fast|Folder|false/i.test(await chrome())) fail(`a plain chat shows coding controls: ${await chrome()}`); await shot('tab-chats');
  await press2('Code', '#side .kinds'); if (/leap year/.test(await box()) || !/Farm/.test(await box())) fail('the Code tab shows plain chats'); if (!/New chat in Farm/.test(await js("return document.querySelector('#side nav').innerText"))) fail('new chat on the Code tab'); await shot('tab-code');
  await press2('New chat in Farm', '#side nav'); if (!/Changes[^]*Edit files/.test(await chrome())) fail('a code chat misses its controls'); if (await js('return project().name') !== 'Farm') fail('a new code chat is in the wrong project'); await js("await duo.call('setFolder',cur,null)"); await wait(300); if (await tab() !== 'Chat') fail('the tab does not follow a chat that leaves its project');
  await js("await duo.call('setAccount','c1',{enabled:false})"); await js("await duo.call('send',cur,'hi',[])"); await wait(1200); if (await js('return thread().lastAccountId') !== 'c2') fail('without the first account it does not use the next');
  // the order of projects
  const first = () => js("return [...document.querySelectorAll('.project .fold .cut')].map(x=>x.textContent).join()"); await js(`await go(${id('Only chat')});await duo.call('send',cur,'hi',[])`); await wait(1200); if (await first() !== 'Shop,Farm') fail(`recent projects first: ${await first()}`);
  await js(`await go(${id('Small 5')});await duo.call('send',cur,'hi',[])`); await wait(1200); if (await first() !== 'Farm,Shop') fail(`the project just used is not first: ${await first()}`);
  await js(`await go(${id('Only chat')});await duo.call('send',cur,'hi',[])`); await wait(1200); await press2('···', '.project header'); await shot('order'); await press2('Recently used', '#pop'); if (await first() !== 'Farm,Shop') fail(`with sorting off: ${await first()}`);
  console.log('done'); app.exit(process.exitCode || 0);
});
