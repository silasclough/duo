'use strict';
// The opening animation. Run: npx electron test/splash.js <folder for pictures>   Shows a window for two seconds.
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const out = process.argv[2] || os.tmpdir(); fs.mkdirSync(out, { recursive: true }); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-s-')); const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_SPLASH: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex') });
let bad = 0; const fail = (m) => { bad += 1; console.log('FAIL', m); }; const log = []; let from;
app.on('browser-window-created', (_e, w) => { // listens before the app does anything with the window
  const name = log.names ? 'main' : 'splash'; log.names = true; from = from || Date.now(); const note = (x) => log.push([`${name} ${x}`, Date.now() - from]);
  w.on('show', () => note('shown')); w.on('closed', () => note('closed')); w.on('page-title-updated', (_x, t) => note(t));
  if (name === 'splash') { w.webContents.once('dom-ready', () => w.webContents.executeJavaScript('window.gaps=[];let b=0;const f=(n)=>{if(b)gaps.push(n-b);b=n;requestAnimationFrame(f)};requestAnimationFrame(f)')); w.on('page-title-updated', (_x, t) => { if (t === 'open') w.webContents.executeJavaScript('JSON.stringify([gaps.length,Math.max(...gaps),gaps.filter(g=>g>34).length])').then((g) => console.log('frames, longest gap in ms, gaps over 34 ms:', g)); }); }
  w.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') fail(`${name}: ${e.message}`); });
});
require('../src/main.js');
app.whenReady().then(async () => {
  await wait(1200); app.emit('activate'); if (log.some(([x]) => x === 'main shown')) fail('the main window showed before the animation ended');
  await wait(3800); console.log(JSON.stringify(log)); const when = (x) => (log.find(([y]) => y === x) || [])[1];
  if (!(when('splash shown') < when('main shown') && when('main shown') <= when('splash closed'))) fail('wrong order'); if (when('main shown') - when('splash shown') > 2900) fail('too slow');
  // still pictures, each worked out from its time
  const w = new BrowserWindow({ width: 760, height: 480, show: false, webPreferences: { offscreen: true } }); await w.loadFile(path.join(__dirname, '../src/ui/splash.html'), { query: { still: '1' } });
  const url = await w.webContents.executeJavaScript(`(()=>{const T=[.06,.14,.24,.33,.365,.375,.39,.42,.46,.52,.66,.8,1.17,1.3,1.86,1.93,2,2.06,2.12,2.24];const s=.6,big=document.createElement('canvas');big.width=5*760*s;big.height=4*480*s;const b=big.getContext('2d');b.fillStyle='#8fa3b5';b.fillRect(0,0,big.width,big.height);T.forEach((t,i)=>{const e=document.createElement('canvas');e.width=760*2;e.height=480*2;const c=e.getContext('2d');c.scale(2,2);Splash.draw(c,t,{exit:t>1.8?1.8:null});const x=i%5*760*s,y=(i/5|0)*480*s;b.drawImage(e,x,y,760*s,480*s);b.fillStyle='#000';b.font='16px sans-serif';b.fillText(t.toFixed(2),x+8,y+20)});return big.toDataURL()})()`);
  fs.writeFileSync(path.join(out, 'splash.png'), Buffer.from(url.split(',')[1], 'base64')); console.log(bad ? `${bad} failed` : 'all good'); fs.rmSync(root, { recursive: true, force: true }); app.exit(bad ? 1 : 0);
}).catch((e) => { console.log('FAIL', e.stack); app.exit(1); });
