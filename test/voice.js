'use strict';
// Holds whole spoken conversations in the real (hidden) window: recorded speech in, real recognition,
// real Kokoro voice (not played), stand-in accounts. Run: npx electron test/voice.js <folder for pictures>
const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const { app, BrowserWindow, nativeTheme } = require('electron');
const out = path.resolve(process.argv[2] || 'shots'); fs.mkdirSync(out, { recursive: true });
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-voice-'))); const mine = path.join(os.homedir(), 'Library/Application Support/Duo');
Object.assign(process.env, { DUO_DATA: path.join(root, 'app'), DUO_SHOT: '1', DUO_VOICE_TEST: '1', DUO_CLAUDE_BIN: path.join(__dirname, 'fakes/claude'), DUO_CODEX_BIN: path.join(__dirname, 'fakes/codex'), DUO_PARAKEET: path.join(mine, 'parakeet/bin/python'), DUO_KOKORO: path.join(mine, 'kokoro') });
const { Store } = require('../src/core/store'); const { Voice } = require('../src/core/voice');
const seed = new Store(process.env.DUO_DATA); const dir = path.join(root, 'c1'); fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
const cfg = (c) => fs.writeFileSync(path.join(dir, 'fake.json'), JSON.stringify({ email: 'me@example.test', used: 20, week: 10, ...c })); cfg({});
seed.data.accounts.push({ id: 'c1', provider: 'claude', name: 'Claude main', dir, enabled: true, signedIn: true, shared: true, size: null });
fs.mkdirSync(path.join(root, 'proj')); const p = seed.addProject(path.join(root, 'proj')); const t = seed.addThread(p.id); seed.writeMain(); seed.flush();
const lines = { hello: 'Hello there, what can you do?', ask: 'I need permission for something.', unsure: 'What does that do?', yes: 'Yes, go ahead.', question: 'I have a question. Time to ask me one.', b: 'The second one.', long: 'Please tell me a long story.', over: 'Actually, just check the sidebar instead.', end: 'Stop voice mode.' };
for (const [k, s] of Object.entries(lines)) execFileSync('say', ['-v', 'Samantha', '-o', path.join(root, `${k}.aiff`), s]);
let V; const said = []; const start = Voice.prototype.start; Voice.prototype.start = function on(...a) { V = this; const r = start.apply(this, a); const tell = this.speak; this.speak = (x) => { said.push(x); return tell.call(this, x); }; return r; };
require('../src/main.js');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); const fail = (m) => { console.log('FAIL', m); process.exitCode = 1; };
app.whenReady().then(async () => {
  setTimeout(() => { console.log('FAIL timed out', JSON.stringify(said)); app.exit(1); }, 58000);
  await wait(1300); const w = BrowserWindow.getAllWindows()[0].webContents; w.on('console-message', (e) => { if (['error', 'warning'].includes(e.level)) fail(e.message); });
  const js = (s) => w.executeJavaScript(`(async()=>{${s}})()`).catch((e) => fail(`${s.slice(0, 60)}: ${e.message}`));
  const shot = async (n) => { for (const m of ['dark', 'light']) { nativeTheme.themeSource = m; await wait(500); fs.writeFileSync(path.join(out, `${n}-${m}.png`), (await w.capturePage()).toPNG()); } };
  const heard = []; const user = (k) => V.tell({ cmd: 'hear', file: path.join(root, `${k}.aiff`) });
  const until = async (what, f, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await wait(60); } const why = await js("return document.querySelector('#toast').textContent"); fail(`${what}: ${why} (state ${V && V.live && V.live.state}, said ${JSON.stringify(said.slice(-3))}, heard ${JSON.stringify(heard.slice(-2))})`); return false; };
  const idle = () => V.live && V.live.state === 'listening';
  await js("[...document.querySelectorAll('[aria-label=\"Voice mode\"]')][0].click()"); if (!await until('voice mode starts', () => V && idle(), 6000)) { app.exit(1); return; } V.addListener('heard', (x) => heard.push(x)); await shot('voice-listening');
  let t0 = Date.now(); user('hello'); await until('words show live', () => js("return /hello/i.test(document.querySelector('.talk .words').innerText)")); await shot('voice-hearing');
  await until('reply is spoken', () => said.some((s) => /says hi/.test(s))); console.log(`spoken reply ${Date.now() - t0} ms after the user began (they talk for about 2000)`); await until('listens again', idle);
  user('ask'); await until('reads the question', () => said.includes('Can I run this command? ls')); await until('waits', () => V.live.state === 'asking'); await shot('voice-asking');
  user('unsure'); await until('unclear answer does nothing', () => said.some((s) => /yes or a no/.test(s))); if (V.engine.asks.size !== 1) fail('an unclear answer was taken as yes'); await until('waits again', () => V.live.state === 'asking');
  t0 = Date.now(); user('yes'); await until('yes allows it', () => said.some((s) => /permission allow/.test(s))); console.log(`later spoken reply ${Date.now() - t0} ms (they talk for about 900)`); await until('listens again 2', idle);
  user('question'); await until('reads the options', () => said.some((s) => /You can say A, or B/.test(s))); await until('waits 3', () => V.live.state === 'asking'); user('b'); await until('picks the second', () => said.some((s) => /Which.*B/.test(s))); await until('listens again 3', idle);
  cfg({ long: 1 }); user('long'); await until('long reply starts', () => V.live.talking && said.some((s) => /Part 2/.test(s))); await shot('voice-speaking'); cfg({}); const n = heard.length;
  user('over'); await until('talking over it stops the voice', () => !V.live.talking && !V.live.making.size && said.length, 6000); await until('the new request is sent', () => heard.length > n && /sidebar/i.test(heard[heard.length - 1])); await until('and answered', () => said.filter((s) => /says hi/.test(s)).length >= 2); await until('listens again 4', idle);
  user('end'); await until('ends by voice', () => !V.live); await wait(400); if (await js("return !!document.querySelector('.talk') || document.querySelector('.composer').hidden")) fail('the composer did not come back');
  if (fs.existsSync(path.join(process.env.DUO_DATA, 'voice'))) fail('recordings were left behind');
  console.log('heard:', JSON.stringify(heard)); console.log('done'); app.exit(process.exitCode || 0);
});
