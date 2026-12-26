'use strict';
// Checks chats without a folder, waiting messages, the agents page, the sidebar, settings and the waveform
// in the real window (hidden). Run: npx electron test/features.js <folder for pictures>
const fs = require('fs'); const os = require('os'); const path = require('path');
const { app, BrowserWindow, nativeTheme } = require('electron');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-feat-')));
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
const { Store } = require('../src/core/store'); const seed = new Store(process.env.DUO_DATA); const dir = path.join(root, 'c1'); fs.mkdirSync(dir);
const cfg = (c) => fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'me@example.test', used: 20, week: 10, ...c })); cfg({ slow: 2500 });
seed.data.accounts.push({ id: 'c1', provider: 'claude', name: 'Claude main', dir, enabled: true, signedIn: true, shared: false, size: null }); seed.data.settings.shareSetup = false; seed.writeMain(); seed.flush();
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
process.on('unhandledRejection', (e) => { console.log('FAIL', e.stack); app.exit(1); });
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 75000); await wait(1200);
  const win = BrowserWindow.getAllWindows()[0]; const w = win.webContents; w.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 90)}: ${e.message}`)); const is = async (s, m) => { if (!await js(`return ${s}`)) fail(m); };
  const shot = async (n, themes = ['light', 'dark']) => { for (const t of themes) { nativeTheme.themeSource = t; await wait(350); fs.writeFileSync(path.join(out, `${n}-${t}.png`), (await w.capturePage()).toPNG()); } };
  const button = (t, within = '') => `[...document.querySelectorAll('${within} button')].find(b=>b.textContent.includes(${JSON.stringify(t)})).click();`; const type = (t, b = 'Send') => js(`const b=document.querySelector('textarea.say');b.value=${JSON.stringify(t)};b.dispatchEvent(new Event('input'));${button(b, '.composer')}`);
  // no folder at all
  await shot('start'); await js(button('New chat', '#side')); await wait(500); await is("document.querySelector('textarea.say')&&project().loose", 'a chat could not start without a folder'); await shot('no-folder');
  // waiting messages
  await type('Tell me something'); await wait(500); await type('Then make it shorter,\nand add a title', 'Queue'); await type('Also in Dutch', 'Queue'); await wait(300);
  await is("document.querySelectorAll('.waits').length===2&&/Also in Dutch/.test(document.querySelector('.queue').innerText)", 'waiting messages are not shown'); await shot('queue');
  await js("document.querySelectorAll('.waits button')[2].click()"); await wait(250); await is("document.querySelector('textarea.say').value==='Also in Dutch'&&document.querySelectorAll('.waits').length===1", 'editing a waiting message'); await js("const b=document.querySelector('textarea.say');b.value='';draft().text=''");
  cfg({}); await js(button('Send now')); await wait(1500); await is("!document.querySelector('.waits')&&[...document.querySelectorAll('.user')].pop().innerText.includes('make it shorter')", 'Send now did not send'); await is("!/Folder/.test(document.querySelector('.chips').innerText)", 'the folder can still be changed after the start');
  // agents
  cfg({ agentMs: 1500 }); await type('use background agents'); await wait(900); await is("/Agents\\s*1 working/.test(document.querySelector('#side nav').innerText)", 'the sidebar does not count agents'); await is("!S.running[cur]&&/Agent: Check the links/.test(document.querySelector('.asks').innerText)", 'an agent’s question is not shown'); await js(button('Allow once')); await wait(200);
  await js(button('Agents', '#side')); await wait(300); await is("/1 working now/.test(document.querySelector('.page').innerText)&&/curl/.test(document.querySelector('.agent').innerText)", 'agents page'); await js("document.querySelector('.agent details').open=true"); await shot('agents'); await wait(1300);
  await is("/Nothing working/.test(document.querySelector('.page').innerText)&&document.querySelector('.agent.past details[open]')", 'the finished agent, with what was open'); await js(button('Open “')); await wait(400); await is("/found one broken link/.test(document.querySelector('.log').innerText)", 'the follow-up reply is missing'); await shot('agent-in-chat');
  // sidebar
  await js("document.querySelector('#sidebtn').click()"); await wait(200); await is("!document.querySelector('#side').offsetWidth&&document.querySelector('.title').getBoundingClientRect().left>document.querySelector('#sidebtn').getBoundingClientRect().right", 'sidebar did not close cleanly'); await shot('no-sidebar', ['dark']); await js("document.querySelector('#sidebtn').click()"); await is("document.querySelector('#side').offsetWidth>0", 'sidebar did not come back');
  // macOS gives clicks to whatever moves the window if that comes later in the page, which clicks from a script do not show
  await is("[...document.querySelectorAll('#app,#view')].every(e=>e.compareDocumentPosition($('#sidebtn'))&Node.DOCUMENT_POSITION_FOLLOWING)", 'the strip that moves the window covers the sidebar button');
  win.emit('enter-full-screen'); await wait(200); await is("$('#sidebtn').getBoundingClientRect().left<30", 'full screen leaves a gap for the window buttons'); win.emit('leave-full-screen'); await wait(200); await is("$('#sidebtn').getBoundingClientRect().left>80", 'the sidebar button is under the window buttons');
  // settings
  await js(button('Settings', '#side')); await wait(1200); await shot('settings'); await is("document.querySelectorAll('.set select')[1].options.length>40", 'fonts were not listed');
  const contrast = "const px=(c)=>{const x=new OffscreenCanvas(1,1).getContext('2d');x.fillStyle=c;x.fillRect(0,0,1,1);return [...x.getImageData(0,0,1,1).data].slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4})};const L=(c)=>{const [r,g,b]=px(c);return .2126*r+.7152*g+.0722*b};const R=(a,b)=>{const [x,y]=[L(a),L(b)].sort((p,q)=>q-p);return (x+.05)/(y+.05)};const probe=h('div.dim');$('.turn').append(probe);const dim=getComputedStyle(probe).color;probe.remove();const bg=getComputedStyle($('.turn')).backgroundColor;return [R(getComputedStyle($('.turn')).color,bg),R(dim,bg),R(getComputedStyle($('#side')).color,getComputedStyle(document.body).backgroundColor)].map(x=>+x.toFixed(1))";
  for (const [t, bg] of [['duo'], ['paper'], ['grey'], ['terminal'], ['night'], ['contrast'], ['own', '#7a2f4d'], ['own', '#cfe3ff']]) {
    await js(`await duo.call('setSettings',{look:{theme:'${t}'${bg ? `,background:'${bg}'` : ''}}});await new Promise(r=>setTimeout(r,250));view='chat';draw(true)`); const name = `theme-${t}${bg ? bg.slice(1) : ''}`; await shot(name);
    for (const m of ['light', 'dark']) { nativeTheme.themeSource = m; await wait(420); const r = await js(contrast); console.log(name, m, r.join(' ')); if (r[0] < 7 || r[1] < 4.5 || r[2] < 7) fail(`${name} ${m} is hard to read: ${r}`); }
  }
  await js("await duo.call('setSettings',{look:{theme:'paper',font:'Georgia',size:'large',code:'Menlo'}});await new Promise(r=>setTimeout(r,250))"); await is("/Georgia/.test(getComputedStyle(document.body).fontFamily)&&getComputedStyle($('.turn')).fontSize==='17px'", 'font or size not applied'); await shot('theme-font', ['light']); await js("await duo.call('setSettings',{look:{theme:'duo',font:'',size:'normal',code:''}});await new Promise(r=>setTimeout(r,250))");
  // the waveform follows the sound, and says so when there is none
  await js("const real=call;window.call=async(n,...a)=>n==='dictate'?'x':real(n,...a);$('.mic').click()"); await wait(300); // never the real microphone
  await js("Dictate.event({id:'x',type:'ready'})"); await js("for(let i=0;i<24;i++){Dictate.event({id:'x',type:'level',level:.5,bars:[.1,.3,.7,.5]});await new Promise(r=>setTimeout(r,100))}"); await is("!$('.wave').hidden&&Dictate.bars()>40", 'the waveform does not move'); await shot('wave'); await wait(3200); await is("/No sound/.test($('.wave').innerText)", 'silence is not pointed out');
  // files held over the window
  await js("view='chat';draw(true)"); const drag = (type, kind = 'file') => js(`const d=new DataTransfer();${kind === 'file' ? "d.items.add(new File(['x'],'a.png',{type:'image/png'}))" : "d.setData('text/plain','x')"};document.querySelector('#main').dispatchEvent(new DragEvent('${type}',{bubbles:true,cancelable:true,dataTransfer:d}))`);
  await drag('dragover', 'text'); await is("$('#drop').hidden", 'dragging text offers to add files'); const keep = setInterval(() => drag('dragover'), 150); await wait(500); await is("!$('#drop').hidden&&/Drop files and photos here/.test($('#drop').innerText)", 'no sign that files can be dropped'); await shot('drop'); clearInterval(keep); await wait(1000); await is("$('#drop').hidden", 'the drop sign stays after the files left');
  await drag('dragover'); await is("!$('#drop').hidden", 'the drop sign does not come back'); await js("document.dispatchEvent(new DragEvent('dragleave'))"); await is("$('#drop').hidden", 'the drop sign stays after leaving the window');
  // the buttons at the top stay on one line, also in a small window
  await js("S.tools.claudeApp=true;S.tools.simulator=true;thread().claude=true;project().loose=false;thread().title='A rather long title for a chat about many things';draw(true)"); for (const width of [1320, 820]) { win.setContentSize(width, 700); await wait(400); await is("document.querySelector('.toclaude')&&[...document.querySelectorAll('#main>header button')].every(b=>b.offsetHeight<36&&b.getBoundingClientRect().right<=innerWidth)", `the top buttons do not fit at ${width}`); await shot(`top-${width}`, ['dark']); }
  console.log('done'); app.exit(process.exitCode || 0);
});
