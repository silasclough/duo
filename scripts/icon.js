// Draws the app icon. Run: npx electron scripts/icon.js, then commit scripts/icon.icns
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><rect x="100" y="100" width="824" height="824" rx="186" fill="#23211e"/><g style="mix-blend-mode:screen"><circle cx="410" cy="512" r="190" fill="#dd8560"/></g><g style="mix-blend-mode:screen"><circle cx="614" cy="512" r="190" fill="#3fb596"/></g></svg>';
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await w.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;background:transparent">${svg}`)}`); await new Promise((r) => setTimeout(r, 500));
  const img = await w.webContents.capturePage(); const set = path.join(app.getPath('temp'), 'duo.iconset'); fs.rmSync(set, { recursive: true, force: true }); fs.mkdirSync(set);
  for (const n of [16, 32, 128, 256, 512]) for (const x of [1, 2]) fs.writeFileSync(path.join(set, `icon_${n}x${n}${x === 2 ? '@2x' : ''}.png`), img.resize({ width: n * x, height: n * x, quality: 'best' }).toPNG());
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(__dirname, 'icon.icns')]); app.exit();
});
