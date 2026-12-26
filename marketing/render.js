'use strict';
// Turns graphics.html into pictures, at twice their size. Run: npx electron marketing/render.js
const fs = require('fs'); const path = require('path'); const { app, BrowserWindow } = require('electron');
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 50000);
  const win = new BrowserWindow({ show: false, width: 1600, height: 1920, useContentSize: true, webPreferences: { offscreen: { deviceScaleFactor: 2 } } }); await win.loadFile(path.join(__dirname, 'graphics.html'));
  const ads = await win.webContents.executeJavaScript("[...document.querySelectorAll('.ad')].map(a=>[a.id,...a.dataset.size.split('x').map(Number),a.dataset.to])");
  for (const [id, width, height, to] of ads) {
    win.setContentSize(width, height); await win.webContents.executeJavaScript(`document.querySelectorAll('.ad').forEach(a=>a.classList.toggle('on',a.id==='${id}'));document.fonts.ready.then(()=>Promise.all([...document.images].map(i=>i.decode()))).then(()=>1)`);
    await new Promise((ok) => setTimeout(ok, 500)); const p = await win.webContents.capturePage({ x: 0, y: 0, width, height }); fs.writeFileSync(path.join(__dirname, to || `${id}.png`), p.toPNG()); console.log(id, p.getSize());
  }
  app.exit();
});
