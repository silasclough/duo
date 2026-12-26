'use strict';
// Opens the real window (hidden) with stand-in accounts, clicks through it and saves pictures.
// Run: npx electron test/window.js <folder for pictures>
const fs = require('fs'); const os = require('os'); const path = require('path');
const { app, BrowserWindow, nativeTheme } = require('electron');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-win-')));
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_DICTATE_FILE: path.join(root, 'speech.aiff'), DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
require('child_process').execFileSync('say', ['-v', 'Samantha', '-o', process.env.DUO_DICTATE_FILE, 'Make the sidebar two hundred and forty pixels wide.']);
const { Store } = require('../src/core/store');
const seed = new Store(process.env.DUO_DATA);
const proj = path.join(root, 'my-website'); fs.mkdirSync(proj); fs.writeFileSync(path.join(proj, 'index.html'), '<h1>Hi</h1>\n'); fs.writeFileSync(path.join(proj, 'app.js'), 'let a = 1;\n');
const add = (id, provider, name, cfg) => { const dir = path.join(root, id); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify(cfg)); fs.mkdirSync(path.join(root, 'hist'), { recursive: true }); if (provider === 'claude') fs.symlinkSync(path.join(root, 'hist'), path.join(dir, 'projects')); seed.data.accounts.push({ id, provider, name, dir, enabled: true, signedIn: true, shared: true, size: null }); };
if (!process.env.DUO_EMPTY) {
  add('c1', 'claude', 'Claude main', { email: 'main@example.test', used: 82, week: 41, limit: 1, partial: 1 });
  add('g1', 'codex', 'ChatGPT Plus', { email: 'gpt@example.test', used: 12, week: 20 });
  add('c2', 'claude', 'Claude second', { email: 'second@example.test', used: 5, week: 9 });
  seed.addProject(proj);
}
seed.writeMain(); seed.flush();
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
app.whenReady().then(async () => {
  const server = await require('./fakes/local-server').start({ kind: 'lmstudio' });
  setTimeout(() => { console.log("FAIL timed out"); app.exit(1); }, 85000);
  await wait(1500);
  const w = BrowserWindow.getAllWindows()[0].webContents;
  w.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 80)}: ${e.message}`));
  const shot = async (n) => { for (const t of ['light', 'dark']) { nativeTheme.themeSource = t; await wait(380); fs.writeFileSync(path.join(out, `${n}-${t}.png`), (await w.capturePage()).toPNG()); } };
  const button = (t) => `[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(t)})).click();`;
  const type = (t) => js(`const b=document.querySelector('textarea.say');b.value=${JSON.stringify(t)};b.dispatchEvent(new Event('input'));${button('Send')}`);
  if (process.env.DUO_EMPTY) { await shot('empty'); BrowserWindow.getAllWindows()[0].setContentSize(820, 560); await shot('empty-small'); await js(button('Add ChatGPT account')); await wait(1500); await shot('empty-after'); app.exit(); return; }
  await js(`document.querySelector('.project button[title^="New chat in"]').click();`); await wait(500); await shot('new');
  await type('Add a contact page'); await wait(2500); await shot('switched');
  const text = await js("return document.querySelector('.log').innerText"); if (!/ran out/.test(text) || !/codex says hi/.test(text)) fail(`switch not shown: ${text}`);
  const turns = "return [...document.querySelectorAll('.turn')].map(t=>t.className.replace(' fresh','')).join('|')"; const live = await js(turns);
  if (live !== 'turn claude n1|turn codex n1') fail(`page colours after a handover: ${live}`);
  await js('await go(cur)'); await shot('reopened'); if (await js(turns) !== live) fail(`page colours after reopening: ${await js(turns)}`);
  await js("document.querySelector('.modelbtn').click()"); await shot('models');
  await js("[...document.querySelectorAll('#pop button')].find(b=>b.textContent.includes('Fable')).click()"); await wait(400);
  await js("duo.call('setAccount','c1',{enabled:false})"); await wait(300);
  await type('need permission'); await wait(1500); await shot('permission');
  await js(button('Allow once')); await wait(700);
  await type('question time'); await wait(1200); await shot('question');
  await js("document.querySelectorAll('.ask input[type=radio]')[1].click();" + button('Send answer')); await wait(800);
  const t2 = await js("return document.querySelector('.log').innerText"); if (!/permission allow/.test(t2) || !/"B"/.test(t2)) fail(`answers not sent: ${t2}`);
  await js(`const t=S.threads[0].id;await duo.call('setThread',t,{model:{provider:'codex',id:'gpt-astra'},helpers:{provider:'claude',id:'opus'}});`); await wait(300);
  await type('use the team'); await wait(3500); await js("document.querySelectorAll('details.step summary')[1].click()"); await js(button('Files')); await shot('helpers');
  await js("[...document.querySelectorAll('#panel .file')][0].click()"); await wait(300); if (!/let a/.test(await js("return document.querySelector('#panel').innerText"))) fail('file not shown');
  await js(button('Changes')); await wait(300); await shot('changes'); await js(button('Notes')); await js("[...document.querySelectorAll('.totals')][0].click()"); await shot('accounts');
  const places = await js("return [...document.querySelectorAll('.acct')].map(a=>a.querySelector('.place span:not(.grip)')?.textContent||'off').join()+' '+[...document.querySelectorAll('.each button')].map(x=>x.lastChild.textContent).join('|')"); if (!/^off,1,2 Off\|\d+% left\|\d+% left$/.test(places)) fail(`account numbers: ${places}`);
  const covered = await js("return [0,5,38,50,82,97,100].filter(u=>{const d=disc(u,102,'claude');document.body.append(d);const p=d.querySelector('.left');let on=0,all=0;for(let x=0;x<100;x++)for(let y=0;y<100;y++){if(Math.hypot(x+.5-50,y+.5-50)>50)continue;all++;const q=d.createSVGPoint();q.x=x+.5;q.y=y+.5;if(p.isPointInFill(q))on++;}d.remove();return Math.abs(100-on/all*100-u)>1;}).join()"); if (covered) fail(`meters drawn wrong at ${covered}`);
  await js("view='chat';draw(true)"); const fast = () => js("return [document.querySelector('.morebtn').textContent,!!thread().fast].join()"); const quickly = async () => { await js("document.querySelector('.morebtn').click()"); await shot('more'); await js("[...document.querySelectorAll('#pop button')].find(x=>x.textContent.includes('Several quick')).click()"); await wait(300); };
  await quickly(); if (await fast() !== 'More quick agents on Opus 9,true') fail(`fast on: ${await fast()}`); await shot('fast');
  await quickly(); if (await fast() !== 'More agents on Opus 9,false') fail(`fast off: ${await fast()}`);
  await js("view='accounts';draw(true)");
  const inLine = () => js("return S.accounts.map(a=>a.id).join()"); const was = await inLine(); await js("document.querySelectorAll('.acct')[2].querySelector('[title=\"Move up\"]').click()"); await wait(300); if (await inLine() !== 'c1,c2,g1') fail(`move up: ${await inLine()}`);
  await js("document.querySelectorAll('.acct')[1].querySelector('[title=\"Move down\"]').click()"); await wait(300); if (await inLine() !== was) fail(`move down: ${await inLine()}`);
  for (const [v, want] of [['Replies only', 'none,0,0'], ['Every step', 'shown,1,0'], ['Everything', 'shown,1,1'], ['Folded steps', 'shown,0,0']]) {
    await js("view='chat';draw(true)"); await js(button('Steps')); await js(`[...document.querySelectorAll('#pop button')].find(b=>b.textContent.includes('${v}')).click()`); await wait(400); await shot(`detail-${v.split(' ')[0]}`);
    const got = await js("const g=document.querySelector('.steps');return [getComputedStyle(g).display==='none'?'none':'shown',+g.classList.contains('open'),+g.querySelector('details').open].join()"); if (got !== want) fail(`detail ${v}: ${got}`);
  }
  await js("view='accounts';draw(true)");
  await js(button('Add Claude account')); await wait(1200); await shot('signin');
  await js(button('Cancel')); await wait(700); if (await js('return S.accounts.length') !== 3) fail('cancelled sign-in left an account behind');
  await js(button('Add local models')); await js(button('Another address')); await wait(300); await shot('local-address');
  await js(`document.querySelector('.sheet input').value='${server.url}';${button('Add server')}`); await wait(900); await shot('local-account');
  if (!/No usage limit/.test(await js("return document.querySelector('.page').innerText"))) fail('local server not shown');
  await js(button('Back to chat')); await js("document.querySelector('.modelbtn').click()"); await shot('local-models');
  await js("[...document.querySelectorAll('#pop button')].find(b=>b.textContent.includes('Small Coder')).click()"); await wait(400);
  await type('hello local'); await wait(1800); await shot('local-chat'); await js(button('Allow once')); await wait(700);
  if (!/Small Coder/.test(await js("return document.querySelector('.modelbtn').innerText")) || !/permission allow/.test(await js("return [...document.querySelectorAll('.log .md')].pop().innerText"))) fail('local chat did not work');
  // a local model: no account to choose, says where it runs and how fast it writes
  const bar = () => js("return document.querySelector('.chips').innerText.replace(/\\s+/g,' ')"); if (await js("return !!document.querySelector('.planbtn')") || !/Small Coder on /.test(await bar())) fail(`local chips: ${await bar()}`);
  await wait(700); await type('write at a steady pace'); let quick = ''; for (let i = 0; i < 40 && !quick; i += 1) { await wait(60); quick = await js("const p=document.querySelector('.working .pace');return p?p.textContent:''"); } if (!/^\d+ tokens per second$/.test(quick)) fail('no speed while writing'); await shot('pace-live');
  await wait(2000); await shot('pace-done'); if (!/\d tokens per second/.test(await js("return [...document.querySelectorAll('.log .md')].pop().innerText"))) fail('no speed under the reply');
  // back to a plan: the account choice returns, holds only that company's accounts, and leaves the model alone
  const pick = (name) => js(`[...document.querySelectorAll('#pop button')].find(b=>b.querySelector('.name').textContent===${JSON.stringify(name)}).click()`);
  await js("duo.call('setAccount','c1',{enabled:true})"); await wait(300); await js("document.querySelector('.modelbtn').click()"); await pick(await js("return S.models.claude[0].name")); await wait(300); await js("document.querySelector('.planbtn').click()"); await shot('account-menu');
  if (await js("return [...document.querySelectorAll('#pop .name')].map(x=>x.textContent).join()") !== 'Automatic,Claude main,Claude second') fail('account menu shows the wrong accounts');
  await pick('Claude second'); await wait(300); if (!/on Claude second/.test(await bar()) || await js("return thread().model.provider") !== 'claude') fail(`chosen account: ${await bar()}`); await shot('account-chosen');
  await js("document.querySelector('.modelbtn').click()"); await pick('Small Coder'); await wait(300); if (await js("return thread().startWith") !== 'auto' || await js("return !!document.querySelector('.planbtn')")) fail('a local model kept the Claude account'); await js("duo.call('setAccount','c1',{enabled:false})"); await wait(300);
  // screens the stand-ins cannot reach by themselves
  await js(`S.asks=[{id:'x',threadId:cur,ask:{type:'plan',plan:'## Plan\\n\\n1. Add the page\\n2. Check the form in \`route.js\`\\n3. Run the tests'}}];dock();`); await shot('plan'); await js('S.asks=[];dock()');
  const names = "const k=keyOf(S.accounts.find(a=>a.provider==='local'));S.models[k]=Array.from({length:17},(_,i)=>({id:'m'+i,name:i?'Qwen3 42B A3B 2507 Thinking Abliterated Uncensored TOTAL RECALL v2 Medium MASTER CODER Qx'+i:'Gemma 27B',isDefault:i===1,loaded:i===1,efforts:[]}));thread().model={provider:k,id:'m4'};thread().next={id:S.accounts.find(a=>a.provider==='local').id,model:S.models[k][4].name,modelId:'m4',out:[]};";
  await js(`${names}dock();document.querySelector('.modelbtn').click()`); await shot('long-names');
  const fits = "const p=document.querySelector('#pop'),c=document.querySelector('.composer');return p.scrollWidth<=p.clientWidth&&c.scrollWidth<=c.clientWidth&&document.querySelector('.chips').scrollWidth<=c.clientWidth&&p.getBoundingClientRect().bottom<=innerHeight"; if (!await js(fits)) fail('long model names do not fit');
  const win = BrowserWindow.getAllWindows()[0]; win.setContentSize(820, 560); await js("document.querySelector('#pop').hidden=true;tab='';drawPanel();toEnd()"); await shot('small-chat');
  await js(`${names}dock();document.querySelector('.modelbtn').click()`); if (!await js(fits)) fail('long model names do not fit a small window'); await shot('small-models'); await js("document.querySelector('#pop').hidden=true;view='accounts';draw();document.querySelector('.stack').scrollIntoView()"); await shot('small-accounts');
  if (await js("const p=document.querySelector('.page');return p.scrollWidth>p.clientWidth")) fail('accounts page is wider than the window');
  await js("S.accounts.find(a=>a.provider==='local').signedIn=false;draw();document.querySelector('.stack').lastChild.scrollIntoView()"); await shot('local-stopped'); win.setContentSize(1320, 860);
  // a long chat: grouping must not change scrolling, open steps or speed
  const long = JSON.parse(await js(`const frame=window.requestAnimationFrame;window.requestAnimationFrame=(f)=>setTimeout(()=>f(performance.now()),0);/* a hidden window draws no frames */S=await call('state');view='chat';const who=S.accounts.filter(a=>a.provider!=='local');entries=[];for(let i=0;i<600;i++){const a=who[Math.floor(i/40)%3],b=who[(Math.floor(i/40)+2)%3];entries.push(i%40===0&&i?{id:'e'+i,type:'switch',why:'limit',from:b.name,to:a.name,fromId:b.id,toId:a.id,fromProvider:b.provider,provider:a.provider,model:'M'}:i%5===0?{id:'e'+i,type:'user',text:'Next part '+i}:i%5<3?{id:'e'+i,type:'tool',name:'Edit',title:'src/file'+i+'.js',status:'ok',diff:'@@ -1 +1 @@\\n-old\\n+new',output:''}:{id:'e'+i,type:'assistant',accountId:a.id,provider:a.provider,text:'Some **text** with \`code\` in it.\\n\\n- one\\n- two'});}
    let t=performance.now();draw(true);document.body.offsetHeight;const open=performance.now()-t;const log=$('.log');const end=nearEnd();
    const st=nodes.get('e1');st.open=true;log.scrollTop=2000;await new Promise(r=>setTimeout(r,100));const seen=[...nodes.values()].find(x=>x.getBoundingClientRect().top>60);const at=seen.getBoundingClientRect().top;t=performance.now();for(let i=0;i<50;i++){putEntry({id:'n'+i,type:'tool',name:'Read',title:'a',status:'running',output:''},true);document.body.offsetHeight;}const add=(performance.now()-t)/50;
    putEntry({...entries[1],output:'more'},true);delta({threadId:cur,id:'st',kind:'text',text:'Streaming'});await new Promise(r=>setTimeout(r,60));const held=Math.abs(seen.getBoundingClientRect().top-at)<2&&nodes.get('e1').open;const streamed=$('.items').lastElementChild.textContent.trim().endsWith('Streaming');
    putEntry({id:'fin',streamId:'st',type:'assistant',text:'Streaming done',accountId:who[2].id,provider:who[2].provider},true);const once=$('.items').textContent.split('Streaming').length===2;
    let slow=0,last=performance.now();for(let i=0;i<40;i++){last=performance.now();log.scrollTop=i*400;headTint();document.body.offsetHeight;slow=Math.max(slow,performance.now()-last);await new Promise(r=>setTimeout(r,0));}window.requestAnimationFrame=frame;
    return JSON.stringify({open:Math.round(open),add:+add.toFixed(1),slow:Math.round(slow),end,held,streamed,once,sections:document.querySelectorAll('.turn').length});`));
  console.log('long chat', JSON.stringify(long)); if (!long.end || !long.held || !long.streamed || !long.once || long.sections !== 15 || long.add > 16) fail('long chat');
  // Dictation, from a spoken recording instead of the microphone
  await js("const b=document.querySelector('textarea.say');b.value='First: ';b.dispatchEvent(new Event('input'));b.setSelectionRange(7,7)");
  await js("document.querySelector('.mic').click()"); await wait(500); await shot('dictating');
  for (let i = 0; i < 60 && await js("return !!document.querySelector('.mic').className.match(/on|starting|checking/)"); i += 1) await wait(150);
  const heard = await js("return document.querySelector('textarea.say').value"); console.log('heard:', heard); await shot('dictated');
  if (await js("return Sounds.played.slice(-2).join()") !== 'on,off') fail(`dictation sounds: ${await js('return Sounds.played.join()')}`);
  if (!/^First: .*sidebar.*240 pixels/i.test(heard)) fail('dictation did not reach the message box');
  if (fs.readdirSync(path.join(process.env.DUO_DATA, 'dictation')).length) fail('dictation left a recording behind');
  console.log('done'); app.exit(process.exitCode || 0);
});
