'use strict';
// Checks folded steps, inline pictures and videos, and the preview in the real window (hidden).
// Run: npx electron test/pictures.js <folder for pictures>
const fs = require('fs'); const os = require('os'); const path = require('path');
const { app, BrowserWindow, nativeTheme, nativeImage } = require('electron');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-pics-')));
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
const { Store } = require('../src/core/store');
const seed = new Store(process.env.DUO_DATA); const proj = path.join(root, 'my-website'); fs.mkdirSync(proj); for (const n of ['index.html', 'app.js']) fs.writeFileSync(path.join(proj, n), 'x\n');
const dir = path.join(root, 'c1'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'main@example.test', used: 8, week: 2 }));
seed.data.accounts.push({ id: 'c1', provider: 'claude', name: 'Claude main', dir, enabled: true, signedIn: true, shared: false, size: null }); seed.addProject(proj); seed.writeMain(); seed.flush();
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
process.on('unhandledRejection', (e) => { console.log('FAIL', e.message); app.exit(1); });
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 40000); await wait(1200);
  const w = BrowserWindow.getAllWindows()[0].webContents; w.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 80)}: ${e.message}`));
  const shot = async (n) => { for (const t of ['light', 'dark']) { nativeTheme.themeSource = t; await wait(380); fs.writeFileSync(path.join(out, `${n}-${t}.png`), (await w.capturePage()).toPNG()); } };
  const button = (t) => `[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(t)})).click();`;
  const type = (t) => js(`const b=document.querySelector('textarea.say');b.value=${JSON.stringify(t)};b.dispatchEvent(new Event('input'));${button('Send')}`);
  await js(`document.querySelector('.project button[title^="New chat in"]').click();`); await wait(500);
  // pictures, videos and folded steps
  const pic = nativeImage.createFromBitmap(Buffer.alloc(800 * 500 * 4, Buffer.from([90, 140, 220, 255])), { width: 800, height: 500 }).toPNG(); fs.writeFileSync(path.join(proj, '.src.png'), pic);
  let film = true; try { require('child_process').execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', path.join(proj, 'clip.mp4')]); } catch { film = false; console.log('no ffmpeg, so no video check'); }
  await type('take pictures'); await wait(2200); await shot('pictures');
  const pics = JSON.parse(await js("const g=[...document.querySelectorAll('.steps')].pop();const big=[...document.querySelectorAll('.shots.large')].pop();return JSON.stringify({head:g.querySelector('.stepshead').innerText.trim(),folded:!g.querySelector('.steplist').offsetHeight,small:g.querySelectorAll('.shots .shot').length,big:[...big.querySelectorAll('.shot')].map(s=>s.media.name).join(),loaded:[...document.querySelectorAll('.shot img')].every(i=>i.naturalWidth===800),thinking:document.querySelectorAll('.think').length,atEnd:nearEnd()})"));
  console.log('pictures', JSON.stringify(pics)); if (pics.head !== 'Read 3 files, ran 1 command' || !pics.folded || pics.small !== 1 || pics.big !== (film ? 'shot.png,clip.mp4' : 'shot.png') || !pics.loaded || pics.thinking || !pics.atEnd) fail('pictures or folded steps');
  await js("$('.log').scrollTop=0"); await shot('steps-folded'); await js("[...document.querySelectorAll('.stepshead')].pop().click();$('.log').scrollTop=0"); await shot('steps-open'); await js("[...document.querySelectorAll('.stepshead')].pop().click();[...document.querySelectorAll('.shots.large .shot')][0].click()"); await wait(300); await shot('preview');
  if (film) { await js("document.querySelector('#view .next').click()"); await wait(900); const v = JSON.parse(await js("const v=document.querySelector('#view video');v.currentTime=2;await new Promise(r=>setTimeout(r,400));return JSON.stringify({w:v.videoWidth,t:v.currentTime,err:v.error&&v.error.message})")); console.log('video', JSON.stringify(v)); if (v.w !== 640 || v.t < 1.9) fail('video does not play or seek'); await shot('preview-video'); }
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"); if (!await js("return document.querySelector('#view').hidden")) fail('Escape did not close the preview');
  await js('await go(cur)'); await wait(400); if (await js("return document.querySelectorAll('.shot').length") !== (film ? 3 : 2)) fail('pictures missing after reopening');
  fs.writeFileSync(path.join(proj, '.git-not'), ''); for (const a of [['init', '-q'], ['add', 'app.js'], ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'x']]) require('child_process').execFileSync('git', a, { cwd: proj });
  fs.writeFileSync(path.join(proj, 'app.js'), 'y\n'); await js("tab='';panel('changes');for(let i=0;i<100&&!document.querySelector('#panel details[data-f=\"app.js\"]');i+=1)await new Promise(r=>setTimeout(r,50))"); await js("document.querySelector('#panel details[data-f=\"app.js\"]').open=true;drawPanel();drawPanel()"); await wait(500);
  if (await js("return [...document.querySelectorAll('#panel details[open]')].map(d=>d.dataset.f).join()") !== 'app.js') fail('an open change closed on refresh');
  // sounds: one per finished reply, really audible, none when stopped, queued or switched off
  const count = () => js("return Sounds.played.filter(x=>x==='done').length"); if (await count() !== 1) fail(`finish sound played ${await count()} times`);
  const loud = JSON.parse(await js("const r={};for(const n of ['on','off']){const c=new OfflineAudioContext(1,44100,44100);Sounds.score(c,n);r[n]=(await c.startRendering()).getChannelData(0).reduce((a,b)=>Math.max(a,Math.abs(b)),0);}return JSON.stringify(r)")); console.log('loudness', JSON.stringify(loud)); if (Object.values(loud).some((x) => x < 0.05 || x > 0.4)) fail('sounds are silent or too loud');
  for (const n of ['open', 'done', 'error']) { const r = await js(`return new Promise(r=>{const a=new Audio('sounds/${n}.mp3');a.muted=true;a.onended=()=>r('ok');a.onerror=()=>r('cannot load');a.play().catch(e=>r(e.message));setTimeout(()=>r('never ended'),6000)})`); if (r !== 'ok') fail(`sound ${n}: ${r}`); }
  await type('STALL'); await wait(400); await js(button('Stop')); await wait(500); if (await count() !== 1) fail('stopping a reply played the finish sound');
  await js("await duo.call('setSettings',{sounds:false})"); await wait(200); await type('hello'); await wait(900); if (await count() !== 1) fail('a sound played while sounds are off'); await js("await duo.call('setSettings',{sounds:true})"); await wait(200);
  await js("view='settings';draw();document.querySelector('.page').scrollTop=1e5"); await shot('sound-setting'); await js("view='chat';draw(true)");
  fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'main@example.test', fail: 'API Error: 400 broken' })); const before = await count(); await type('break');
  if (!await js("for(let i=0;i<100;i++){if(Sounds.played.includes('error'))return true;await new Promise(r=>setTimeout(r,50))}return false") || await count() !== before) fail(`a failed reply did not play the error sound: ${await js('return Sounds.played.join()')}`);
  // the window can be closed while a chat works; what was queued is still sent
  fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'main@example.test', slow: 900 }));
  await type('slow one'); await wait(250); await js(`const b=document.querySelector('textarea.say');b.value='queued one';b.dispatchEvent(new Event('input'));${button('Queue')}`); await wait(150); BrowserWindow.getAllWindows()[0].close(); await wait(3000);
  const sent = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8'); if (!/"prompt":"queued one"/.test(sent)) fail('a queued message was lost after the window closed');
  app.emit('activate'); await wait(1200); if (!BrowserWindow.getAllWindows().length) fail('the window did not come back');
  console.log('done'); app.exit(process.exitCode || 0);
});
