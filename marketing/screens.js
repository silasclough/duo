'use strict';
// Saves app pictures for the graphics: the real window, with made-up accounts and chats.
// Run: npx electron marketing/screens.js <folder>
const fs = require('fs'); const os = require('os'); const path = require('path');
const { app, BrowserWindow, nativeTheme } = require('electron');
const out = path.resolve(process.argv[2] || 'screens'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-ads-'))); const fakes = path.join(__dirname, '../test/fakes');
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_CLAUDE_BIN: path.join(fakes, 'claude'), DUO_CODEX_BIN: path.join(fakes, 'codex') });
const { Store } = require('../src/core/store');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const seed = new Store(process.env.DUO_DATA);
const account = (id, provider, name, cfg) => { const dir = path.join(root, id); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify(cfg)); seed.data.accounts.push({ id, provider, name, dir, enabled: true, signedIn: true, shared: false, size: null }); };
account('c1', 'claude', 'Claude Max', { email: 'me@example.com', used: 100, week: 58 });
account('g1', 'codex', 'ChatGPT Plus', { email: 'me@example.com', used: 24, week: 31 });
account('c2', 'claude', 'Claude Pro', { email: 'work@example.com', used: 12, week: 20 });
const project = (n) => { const d = path.join(root, n); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'index.html'), '<h1>Hi</h1>\n'); return seed.addProject(d); };
const site = project('coffee-shop'); const trips = project('trip-planner');
const chat = (p, title, list, more = {}) => { const t = seed.addThread(p.id); Object.assign(t, { title, updatedAt: Date.now() }, more); const e = seed.getEntries(t.id); for (const x of list) e.push({ id: `e${Math.random()}`, ts: Date.now(), ...x }); seed.saveThread(t.id); return t.id; };
const tool = (name, title) => ({ type: 'tool', name, title, status: 'ok', output: 'ok', paths: [] });
const claude = { type: 'assistant', accountId: 'c1', provider: 'claude' }; const gpt = { type: 'assistant', accountId: 'g1', provider: 'codex' };
const main = chat(site, 'Add online ordering', [
  { type: 'user', text: 'Add online ordering to the menu page. Pickup only for now.' },
  tool('Read', 'menu.html'), tool('Read', 'app.js'), tool('Read', 'style.css'), tool('Edit', 'menu.html'), tool('Edit', 'app.js'),
  { ...claude, text: 'The menu has **Add to order** buttons and the basket works. Next is the pickup time.' },
  { type: 'switch', from: 'Claude Max', to: 'ChatGPT Plus', fromId: 'c1', toId: 'g1', fromProvider: 'claude', provider: 'codex', model: 'GPT-6.2-Sol', why: 'limit' },
  tool('Edit', 'order.js'), tool('Edit', 'menu.html'), tool('Command', 'npm test'), tool('Command', 'npm run build'),
  { ...gpt, text: 'Picking up where Claude left off: customers can now choose a pickup time in 15 minute steps, and closed hours are hidden. All 18 tests pass.' },
], { lastAccountId: 'g1', lastModel: 'GPT-6.2-Sol' });
chat(site, 'Faster photos', [{ type: 'user', text: 'x' }], { lastAccountId: 'c2' });
chat(trips, 'Offline maps', [{ type: 'user', text: 'x' }], { lastAccountId: 'g1' });
seed.writeMain(); seed.flush();
require('../src/main.js');
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 60000);
  const server = await require('../test/fakes/local-server').start({ kind: 'lmstudio' }); await wait(2000);
  const win = BrowserWindow.getAllWindows()[0]; const w = win.webContents; const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => { console.log('FAIL', s.slice(0, 90), e.message); process.exitCode = 1; });
  const shot = async (n) => { for (const t of ['light', 'dark']) { nativeTheme.themeSource = t; await wait(450); fs.writeFileSync(path.join(out, `${n}-${t}.png`), (await w.capturePage()).toPNG()); } };
  await js(`const r=await duo.call('addLocal','${server.url}');if(r.error)throw new Error(r.error)`); await wait(900);
  win.setContentSize(1080, 720); await wait(300);
  const names = "S.models.claude=[{id:'opus',name:'Opus 5.6',efforts:['high'],isDefault:true},{id:'sonnet',name:'Sonnet 5.6',efforts:[]}];S.models.codex=[{id:'sol',name:'GPT-6.2-Sol',efforts:['high'],isDefault:true},{id:'astra',name:'GPT-6.2-Astra',efforts:[]}];const L=S.accounts.find(a=>a.provider==='local');S.models[keyOf(L)]=[{id:'gemma',name:'Gemma 4 12B',loaded:true,efforts:[]},{id:'qwen',name:'Qwen3 Coder 30B',efforts:[]}];S.threads.forEach(t=>{if(t.next&&t.next.id==='g1')t.next.model='GPT-6.2-Sol'});";
  await js(`await go('${main}');${names}thread().model={provider:'codex',id:'sol'};draw(true);document.querySelector('.log').scrollTop=0;`); await wait(500); await shot('switch');
  await js("document.querySelector('.modelbtn').click()"); await shot('models'); await js("document.querySelector('#pop').hidden=true");
  await js(`${names}entries=[{id:'a',type:'user',text:'Explain what this function does, in plain words.'},{id:'b',type:'tool',name:'Read',title:'order.js',status:'ok',output:'ok',paths:[]},{id:'c',type:'assistant',accountId:L.id,provider:'local',text:'It works out which pickup times a customer can choose.\\n\\n1. It starts from the current time plus the 20 minutes an order needs.\\n2. It rounds up to the next quarter hour.\\n3. It drops every time outside opening hours.\\n\\nIf the shop is closed, the list is empty and the page offers tomorrow instead.',speed:26.4}];const t=thread();t.next={id:L.id,model:'Gemma 4 12B',modelId:'gemma',out:[]};t.title='What does this do?';t.model={provider:keyOf(L),id:'gemma'};t.lastAccountId=L.id;draw(true);`); await wait(400); await shot('local');
  server.close(); fs.rmSync(root, { recursive: true, force: true }); app.exit(process.exitCode || 0);
});
