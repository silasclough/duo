'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Notification, Menu, nativeImage, systemPreferences, nativeTheme, protocol } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { Store, newId } = require('./core/store');
const { Accounts } = require('./core/accounts');
const { Engine } = require('./core/engine');
const { combine, planSize } = require('./core/usage');
const { findTool, instructionFiles, memoryIndex } = require('./core/tools');
const files = require('./core/files');
const { Dictation, MODELS } = require('./core/dictation');
const { Voice } = require('./core/voice');
const { Media } = require('./core/media');
const { Remote } = require('./core/remote');
const { Browser, PAGE } = require('./browser'); const claudeApp = require('./core/claude-app');
const { search } = require('./core/search'); const history = require('./core/claude-history'); const { Follow } = require('./core/claude-follow');
const { Simulator } = require('./core/simulator');

if (process.env.DUO_DATA) app.setPath('userData', process.env.DUO_DATA);
if (!app.requestSingleInstanceLock()) app.quit();

protocol.registerSchemesAsPrivileged([{ scheme: 'duo-media', privileges: { standard: true, secure: true, stream: true } }, { scheme: PAGE, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
const media = new Media();
let remote; let follow; let dictation; let voice; let browser; let simulator; let win; let store; let accounts; let engine; let poll;
const push = (m) => { if (win && !win.isDestroyed()) win.webContents.send('push', m); };

const BROWSERS = [
  ['Google Chrome', '--incognito'], ['Brave Browser', '--incognito'], ['Microsoft Edge', '--inprivate'], ['Firefox', '-private-window'],
].filter(([n]) => fs.existsSync(`/Applications/${n}.app`));

function snapshot() {
  const d = store.data;
  const login = accounts.login && { accountId: accounts.login.accountId, provider: accounts.login.provider, ready: !!accounts.login.url, manual: !!accounts.login.manualUrl, error: accounts.login.error };
  return {
    // One that is still being added waits until its sign-in is done.
    accounts: d.accounts.filter((a) => !(login && a.id === login.accountId && !a.signedIn && !a.email)).map((a) => ({ ...a, dir: undefined, usage: d.usage[a.id] || null, block: d.blocks[a.id] || null, weight: planSize(a, d.usage[a.id]) })),
    projects: d.projects, threads: d.threads.map((t) => ({ ...t, legs: undefined, claude: !!(t.legs && t.legs.claude), next: engine.next(t) })), models: d.models, settings: d.settings,
    combined: combine(d.accounts, d.usage), login, privateBrowser: BROWSERS[0] ? BROWSERS[0][0] : null,
    running: Object.fromEntries([...engine.running].map(([id, r]) => [id, { status: r.status, speed: r.speed || null, began: r.began, queue: r.queue.map((q) => ({ id: q.id, text: q.text, files: q.files })) }])),
    agents: [...engine.agents.values()].filter((a) => a.entry.status === 'running').length,
    asks: [...engine.asks].map(([id, a]) => ({ id, threadId: a.threadId, ask: a.ask })),
    tools: { claude: !!findTool('claude'), codex: !!findTool('codex'), local: !!findTool('claude'), simulator: !!(simulator && simulator.available), claudeApp: claudeApp.there() },
  };
}
let stateTimer;
const pushState = () => { if (!stateTimer) stateTimer = setTimeout(() => { stateTimer = null; push({ type: 'state', state: snapshot() }); }, 60); };

const confirm = async (message, detail, button) => (await dialog.showMessageBox(win, { type: 'warning', message, detail, buttons: [button, 'Cancel'], defaultId: 1, cancelId: 1 })).response === 0;
const trash = async (p) => { if (p && fs.existsSync(p)) await shell.trashItem(p); };
const need = (x, what) => { if (!x) throw new Error(`That ${what} is no longer in Duo.`); return x; };
const root = (projectId) => fs.realpathSync(need(store.project(projectId), 'project').path);

let looking = 0;
let found = null; // the last list of Claude Code's chats
const api = {
  state: () => snapshot(),
  entries: (id) => (store.thread(id) ? store.getEntries(id) : []),
  async addProject() {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a project folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return null;
    const p = store.addProject(r.filePaths[0]); pushState(); return p;
  },
  dropProject(dir) { if (!fs.statSync(dir).isDirectory()) throw new Error('Drop a folder here.'); const p = store.addProject(dir); pushState(); return p; },
  // Chats Claude Code has saved on this Mac, and bringing one of them (or just its project) into Duo.
  claudeProjects() {
    found = history.list(follow.known(), follow.paths()); return found;
  },
  async importClaude(dir, chat) {
    if (!found) api.claudeProjects(); const p = need(found.find((x) => x.dir === dir), 'project'); const had = store.data.threads.find((t) => t.importedFrom === chat); if (chat && had) return had.id; if (p.missing) throw new Error('That project’s folder is missing.');
    const c = chat && need(p.chats.find((x) => x.id === chat), 'chat'); if (c && c.duo) return c.duo;
    if (!c) { follow.place({ ...p, scratch: false }); pushState(); return null; }
    return follow.bring(p, c);
  },
  async removeProject(id) {
    const p = need(store.project(id), 'project'); if (p.loose) return false;
    const threads = store.data.threads.filter((t) => t.projectId === id);
    if (!await confirm(`Remove “${p.name}” from Duo?`, `The folder and its files stay where they are. ${threads.length ? `Its ${threads.length} chat${threads.length > 1 ? 's' : ''} in Duo will move to the Trash.` : ''}`, 'Remove')) return false;
    for (const t of threads) await api.dropThread(t.id);
    store.data.projects = store.data.projects.filter((x) => x.id !== id); store.data.skip.folders.push(p.path); store.save(); pushState(); return true;
  },
  // No project: the chat gets Duo's own plain folder. It stays out of the list (`fresh`) until something is sent, and there is only one such chat.
  async newThread(projectId, base) {
    for (const t of store.data.threads.filter((x) => x.fresh && !engine.running.has(x.id))) await api.dropThread(t.id);
    const t = store.addThread(projectId || store.loose().id, base); t.fresh = true; pushState(); return t.id;
  },
  search: (text) => { looking += 1; const mine = looking; return search(store, String(text).slice(0, 200), () => mine !== looking); },
  // Replaces one of the user's messages and everything after it.
  redo(id, entryId, text, list) { engine.rewind(id, String(entryId)); push({ type: 'synced', threadId: id }); api.send(id, text, list); },
  setFolder(id, projectId) { const t = need(store.thread(id), 'chat'); if (store.getEntries(id).length) throw new Error('This chat has already started in its folder. Start a new chat to use another one.'); t.projectId = projectId ? need(store.project(projectId), 'project').id : store.loose().id; store.save(); pushState(); },
  async dropThread(id) { engine.stop(id); engine.closeSession(id); browser.close(id); simulator.forget(id); await trash(store.removeThread(id)); await trash(engine.mediaDir(id)); pushState(); },
  async deleteThread(id) {
    const t = need(store.thread(id), 'chat');
    if (!await confirm(`Delete “${t.title}”?`, 'The chat record moves to the Trash. Project files are not touched.', 'Delete')) return false;
    await api.dropThread(id); return true;
  },
  // Carries on in the Claude app. What is said there comes back by itself (claude-follow.js).
  async openInClaude(id) {
    const t = need(store.thread(id), 'chat'); const leg = t.legs.claude; if (!leg) throw new Error('Claude has not answered in this chat yet.');
    if (engine.running.has(id)) throw new Error('Wait until this reply is finished, or stop it first.');
    const mine = store.data.accounts.filter((a) => a.provider === 'claude' && a.signedIn); const account = mine.find((a) => a.id === t.lastAccountId) || mine[0]; if (!account) throw new Error('Sign in to a Claude account first.');
    engine.closeSession(id); await claudeApp.open(leg.id, account, need(store.project(t.projectId), 'project').path);
    return { back: store.data.settings.follow, part: store.getEntries(id).slice(leg.synced).some((e) => ['user', 'assistant'].includes(e.type)) };
  },
  async setThread(id, change) {
    const t = need(store.thread(id), 'chat');
    if (change.mode === 'full' && t.mode !== 'full' && !await confirm('Give this chat full access?', 'It can run any command and change or delete any file on this Mac without asking you first. This applies to every account and agent this chat uses.', 'Allow full access')) return;
    for (const k of ['title', 'model', 'effort', 'mode', 'startWith', 'helpers']) if (k in change) t[k] = change[k];
    if ('fast' in change) t.fast = !!change.fast;
    if ('pinned' in change) t.pinned = !!change.pinned;
    if ('title' in change || t.pinned) delete t.fresh; // someone who names a chat wants to keep it
    store.save(); pushState();
  },
  send(id, text, list) { engine.send(id, String(text), (list || []).map((f) => ({ path: String(f.path) }))); },
  stop: (id) => engine.stop(id),
  unqueue: (id, item) => engine.unqueue(id, item),
  sendNow: (id) => engine.sendNow(id),
  agents: () => [...engine.agents.values()].map(({ threadId, entry }) => ({ threadId, entry })),
  stopAgent: async (id) => { await engine.stopAgent(id); },
  answer: (id, a) => engine.answer(id, a),
  browser(id, what, x) { need(store.thread(id), 'chat'); return browser.user(id, String(what), x); },
  browserState: (id) => browser.state(id),
  browserPlace: (id, box) => browser.place(id, box),
  async simulator(id, m) { need(store.thread(id), 'chat'); if (m.do === 'open') await simulator.open(id, String(m.device || '')); else if (m.do === 'shutdown') await simulator.shutdown(id); else await simulator.user(id, m); },
  simulatorState: async (id) => ({ state: simulator.state(id), devices: await simulator.devices() }),
  simulatorWatch: (id, width) => simulator.watch(id, Number(width) || 600),
  async clearBrowser() { if (!await confirm('Clear Duo’s browser?', 'This closes its pages and signs it out of every website. Your own browser is not affected.', 'Clear')) return false; await browser.clear(); return true; },
  setNotes(projectId, notes) { need(store.project(projectId), 'project').notes = String(notes); store.save(); },
  files: (projectId) => files.list(root(projectId)),
  readFile: (projectId, rel) => files.read(root(projectId), rel),
  changes: (projectId) => files.changes(root(projectId)),
  reveal: (projectId, rel) => shell.showItemInFolder(files.inside(root(projectId), rel || '.')),
  media: (projectId, refs) => media.look(need(store.project(projectId), 'project').path, (refs || []).map(String)),
  mediaReveal(id) { const p = media.path(id); if (p) shell.showItemInFolder(p); },
  async pickFiles() { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] }); return r.canceled ? [] : r.filePaths.map((p) => ({ path: p })); },
  saveImage(data) {
    const img = nativeImage.createFromDataURL(data);
    if (img.isEmpty()) throw new Error('That picture could not be read.');
    const dir = path.join(store.root, 'pasted'); fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, `${newId()}.png`); fs.writeFileSync(p, img.toPNG()); return { path: p };
  },
  thumb(p) { const img = nativeImage.createFromPath(p); return img.isEmpty() ? null : img.resize({ height: 96 }).toDataURL(); },
  async microphone() {
    if (!process.env.DUO_DICTATE_FILE && !process.env.DUO_VOICE_TEST) {
      if (systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') await systemPreferences.askForMediaAccess('microphone');
      if (systemPreferences.getMediaAccessStatus('microphone') !== 'granted') { shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'); throw new Error('Turn on the microphone for Duo in System Settings, then try again.'); }
    }
  },
  async dictate(what) {
    if (what === 'stop') return dictation.stop();
    await api.microphone();
    return dictation.start(store.data.projects.map((p) => p.name), store.data.settings.mic);
  },
  microphones: () => dictation.inputs(),
  speechModels: () => ({ list: dictation.models().map((id) => [id, MODELS[id]]), now: dictation.best() || '' }),
  async voice(what, x) {
    if (what === 'start') { need(store.thread(x), 'chat'); await api.microphone(); return voice.start(x); }
    if (what === 'options') return { ...voice.prefs, speakers: voice.speakers() };
    if (what === 'set') { const p = {}; if (typeof x.speaker === 'string') p.speaker = x.speaker; if (Number(x.rate) >= 0.5 && Number(x.rate) <= 2) p.rate = Number(x.rate); return voice.setPrefs(p); }
    if (what === 'mute') return voice.mute(x);
    return what === 'hush' ? voice.hush() : voice.stop();
  },
  // accounts
  async addAccount(provider, system) { const a = accounts.add(provider, { system }); if (system) await accounts.check(a.id); else await accounts.startLogin(a.id); return a.id; },
  async addLocal(which) { return (await accounts.addLocal(String(which))).id; },
  login: (id) => accounts.startLogin(id),
  async cancelLogin() {
    const id = accounts.login && accounts.login.accountId; await accounts.cancelLogin();
    const a = id && store.account(id);
    if (a && !a.signedIn && !a.email) await trash(await accounts.remove(id)); // never finished: leave nothing behind
  },
  loginCode: (code) => accounts.loginCode(code),
  async openLogin(how) {
    const l = accounts.login; if (!l || !l.url) return;
    const u = new URL(how === 'manual' ? l.manualUrl : l.url);
    if (u.protocol !== 'https:' || !/(^|\.)(claude\.com|claude\.ai|anthropic\.com|openai\.com|chatgpt\.com)$/.test(u.hostname)) throw new Error('Unexpected sign-in address.');
    if (how === 'copy') clipboard.writeText(u.href);
    else if (how === 'private' && BROWSERS[0]) execFile('/usr/bin/open', ['-na', BROWSERS[0][0], '--args', BROWSERS[0][1], u.href]);
    else await shell.openExternal(u.href);
  },
  setAccount(id, change) {
    const a = need(store.account(id), 'account');
    if ('name' in change && String(change.name).trim()) a.name = String(change.name).trim().slice(0, 40);
    if ('enabled' in change) a.enabled = !!change.enabled;
    if ('askFirst' in change) a.askFirst = !!change.askFirst;
    if ('size' in change) a.size = Number(change.size) || null;
    store.save(); pushState();
  },
  order(ids) { store.data.accounts.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)); store.save(); pushState(); },
  async removeAccount(id) {
    const a = need(store.account(id), 'account');
    if (!await confirm(`Remove ${a.name}?`, a.provider === 'local' ? 'The server and its models stay on your Mac. Your chats are not affected.' : a.system ? 'Duo forgets it. You stay signed in outside Duo.' : 'Duo signs this account out on this Mac. Your subscription and your chats are not affected.', 'Remove')) return;
    engine.dropAccount(id); await trash(await accounts.remove(id));
  },
  refresh: () => accounts.checkAll(),
  setSettings(s) {
    const d = store.data.settings;
    for (const k of ['sounds', 'opening', 'webSearch', 'shareSetup', 'browser', 'simulator']) if (k in s) d[k] = !!s[k];
    if (s.look) { for (const k of Object.keys(d.look)) if (typeof s.look[k] === 'string') d.look[k] = s.look[k].slice(0, 80); applyMode(); }
    for (const k of ['switchMode', 'switchOrder', 'threshold']) if (k in s) d[k] = s[k];
    if ('follow' in s) { d.follow = !!s.follow; follow.set(d.follow); }
    if (['recent', 'added'].includes(s.projectOrder)) d.projectOrder = s.projectOrder;
    if (['replies', 'folded', 'steps', 'full'].includes(s.detail)) d.detail = s.detail;
    if ('speech' in s) d.speech = dictation.models().includes(s.speech) ? s.speech : '';
    if ('mic' in s) d.mic = s.mic ? { id: String(s.mic.id).slice(0, 300), name: String(s.mic.name).slice(0, 200) } : null;
    if (s.fallbackModels) Object.assign(d.fallbackModels, s.fallbackModels);
    store.save(); pushState();
  },
  // Every font on this Mac, by asking macOS.
  fonts: () => new Promise((ok) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))'], { timeout: 8000, maxBuffer: 1e6 }, (e, out) => { try { ok(JSON.parse(out).filter((f) => !f.startsWith('.'))); } catch { ok([]); } });
  }),
  // The files Duo reads the user's instructions from, and who reads each one.
  setup() {
    const f = instructionFiles(); const all = [['claude', 'Claude and local models'], ['codex', 'ChatGPT']]; const out = [];
    for (const [k, who] of all) { const old = out.find((x) => x.path === f[k]); if (old) old.who = 'Every account and local models'; else if (f[k]) out.push({ path: f[k], who, changed: fs.statSync(f[k]).mtimeMs }); }
    return { files: out, memory: store.data.projects.filter((p) => !p.loose && memoryIndex(p.path)).map((p) => p.name) };
  },
  async openSetup(p) { if (!api.setup().files.some((f) => f.path === p)) throw new Error('That file is no longer there.'); const e = await shell.openPath(p); if (e) shell.showItemInFolder(p); },
  openLink(url) { const u = new URL(url); if (['https:', 'http:', 'mailto:'].includes(u.protocol)) return shell.openExternal(u.href); return null; },
  copy: (t) => clipboard.writeText(String(t)),
  remote: (what, x) => remote.ui(what, x),
};

ipcMain.handle('duo', async (e, name, args) => {
  if (!win || e.senderFrame !== win.webContents.mainFrame || !Object.hasOwn(api, name)) throw new Error('Not allowed');
  try { return { ok: await api[name](...args) }; } catch (err) { return { error: err.message }; }
});

const applyMode = () => { const m = store.data.settings.look.mode; nativeTheme.themeSource = ['light', 'dark'].includes(m) ? m : 'system'; };

// The opening animation, in a see-through window of its own. The main window loads behind it and shows when it ends.
let splash = null;
function openSplash() {
  const w = new BrowserWindow({ width: 760, height: 480, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, title: 'Duo',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false } });
  if (process.env.DUO_SHOT) w.webContents.setAudioMuted(true);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); w.webContents.on('will-navigate', (e) => e.preventDefault());
  let shown = false; let late; const close = () => { if (!w.isDestroyed()) w.destroy(); };
  const reveal = () => { if (shown) return; shown = true; clearTimeout(late); splash = null; if (win && !win.isDestroyed()) win.show(); };
  splash = { ready: () => { late = setTimeout(() => { reveal(); close(); }, 6000); loaded.then(() => w.webContents.executeJavaScript('ready()')).catch(() => { reveal(); close(); }); } }; // whatever goes wrong here, Duo still opens
  w.on('page-title-updated', (_e, title) => { if (title === 'open') { reveal(); if (!w.isDestroyed()) w.setIgnoreMouseEvents(true); } else if (title === 'done') close(); });
  w.on('closed', reveal); w.webContents.on('render-process-gone', () => { reveal(); close(); });
  w.once('ready-to-show', () => w.show());
  const loaded = w.loadFile(path.join(__dirname, 'ui/splash.html'), store.data.settings.sounds ? {} : { query: { quiet: '1' } }); loaded.catch(() => {});
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 820, minHeight: 560, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 17 }, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191817' : '#e9ece9', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  if (process.env.DUO_SHOT) win.webContents.setAudioMuted(true); // tests stay quiet
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Right-click on selected text or in a text box. The page has its own menus for chats and messages.
  win.webContents.on('context-menu', (_e, p) => {
    const can = p.editFlags; const items = p.isEditable ? [...p.dictionarySuggestions.map((word) => ({ label: word, click: () => win.webContents.replaceMisspelling(word) })), ...(p.dictionarySuggestions.length ? [{ type: 'separator' }] : []), { role: 'cut', enabled: can.canCut }, { role: 'copy', enabled: can.canCopy }, { role: 'paste', enabled: can.canPaste }, { role: 'selectAll' }] : p.selectionText.trim() ? [{ role: 'copy' }] : [];
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.webContents.session.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  win.on('close', () => { browser.place(null, null); simulator.watch(null); }); // its pages outlive the window
  win.once('ready-to-show', () => { if (splash) splash.ready(); else if (!process.env.DUO_SHOT) win.show(); });
  for (const [name, on] of [['enter-full-screen', true], ['leave-full-screen', false]]) win.on(name, () => push({ type: 'full', on }));
  win.on('focus', () => { if (Date.now() - (createWindow.checked || 0) > 60000) { createWindow.checked = Date.now(); accounts.checkAll(); } });
  win.loadFile(path.join(__dirname, 'ui/index.html'));
}

app.whenReady().then(() => {
  protocol.handle('duo-media', (r) => media.serve(r));
  store = new Store(app.getPath('userData'));
  applyMode();
  accounts = new Accounts(store);
  engine = new Engine(store, accounts);
  browser = new Browser({ folder: (id) => { const t = store.thread(id); const p = t && store.project(t.projectId); return p ? { id: p.id, path: p.path } : null; }, project: (id) => (store.project(id) || {}).path, window: () => (win && !win.isDestroyed() ? win : null), push, ask: async (message, only) => (win && !win.isDestroyed() ? (await dialog.showMessageBox(win, { message, buttons: only ? ['OK'] : ['OK', 'Cancel'], cancelId: only ? 0 : 1 })).response === 0 : false) });
  engine.browser = browser;
  simulator = new Simulator({ push, frame: (f) => push({ type: 'simulator-frame', ...f }) }); engine.simulator = simulator; simulator.find().then(pushState);
  follow = new Follow(store, engine); follow.on('changed', (m) => { pushState(); push({ type: 'synced', ...m }); });
  if (!process.env.DUO_SHOT || process.env.DUO_CLAUDE_PROJECTS) follow.start(); // the tests leave the real chats alone
  dictation = new Dictation(store.root, () => store.data.settings.speech); dictation.on('event', (m) => push({ type: 'dictation', event: m }));
  voice = new Voice(store, engine, dictation); voice.on('event', (m) => push({ type: 'voice', event: m }));
  accounts.on('changed', pushState); accounts.on('login', pushState);
  engine.on('state', pushState); engine.on('ask', pushState); engine.on('ask-gone', pushState); engine.on('queue', pushState);
  for (const t of ['entry', 'delta', 'status', 'speed', 'unsent', 'finished']) engine.on(t, (m) => push({ type: t, ...m }));
  const alert = (threadId, body, heard) => {
    const open = win && !win.isDestroyed(); // the window can be closed while a chat works on
    if ((open && win.isFocused()) || !Notification.isSupported()) return;
    const n = new Notification({ title: (store.thread(threadId) || {}).title || 'Duo', body, silent: !store.data.settings.sounds || (heard && open) }); // the window plays its own sound
    n.on('click', () => {
      if (win && !win.isDestroyed()) { win.show(); push({ type: 'goto', threadId }); return; }
      createWindow(); win.webContents.once('did-finish-load', () => push({ type: 'goto', threadId }));
    }); n.show();
  };
  engine.on('ask', ({ threadId }) => alert(threadId, 'Needs your answer')); engine.on('finished', ({ threadId, failed }) => alert(threadId, failed ? 'Stopped with a problem' : 'Finished', true));
  remote = new Remote(store, engine); remote.on('changed', () => push({ type: 'remote' })); if (remote.enabled) remote.start();
  const send = (action) => () => push({ type: 'menu', action });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Duo', submenu: [{ role: 'about' }, { type: 'separator' }, { label: 'Settings…', accelerator: 'Cmd+,', click: send('settings') }, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'File', submenu: [{ label: 'New Chat', accelerator: 'Cmd+N', click: send('new') }, { label: 'Open Project…', accelerator: 'Cmd+O', click: send('project') }, { type: 'separator' }, { label: 'Accounts', accelerator: 'Cmd+Shift+A', click: send('accounts') }, { role: 'close' }] },
    { label: 'Edit', submenu: [...['undo', 'redo'].map((role) => ({ role })), { type: 'separator' }, ...['cut', 'copy', 'paste', 'selectAll'].map((role) => ({ role })), { type: 'separator' }, { label: 'Find in Chat…', accelerator: 'Cmd+F', click: send('find') }, { label: 'Search All Chats…', accelerator: 'Cmd+Shift+F', click: send('search') }] },
    { label: 'Chat', submenu: [{ label: 'Choose Model…', accelerator: 'Cmd+Shift+M', click: send('model') }, { label: 'Dictate', accelerator: 'Cmd+Shift+D', click: send('dictate') }, { label: 'Voice Mode', accelerator: 'Cmd+Shift+V', click: send('voice') }, { label: 'Stop Reply', accelerator: 'Cmd+.', click: send('stop') }, { type: 'separator' }, { label: 'Rename…', click: send('rename') }, { label: 'Delete Chat…', click: send('delete') }] },
    { label: 'View', submenu: [{ label: 'Show or Hide Sidebar', accelerator: 'Cmd+B', click: send('sidebar') }, { label: 'Show Side Panel', accelerator: 'Cmd+Shift+B', click: send('panel') }, { label: 'Agents', accelerator: 'Cmd+Shift+G', click: send('agents') }, { label: 'Browser', accelerator: 'Cmd+Shift+E', click: send('browser') }, { label: 'iOS Simulator', accelerator: 'Cmd+Shift+I', click: send('simulator') }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Duo Help', click: () => shell.openExternal('https://github.com/silasclough/duo#readme') }, { label: 'Report a Problem…', click: () => shell.openExternal('https://github.com/silasclough/duo/issues') }] },
  ]));
  if (store.data.settings.opening && (!process.env.DUO_SHOT || process.env.DUO_SPLASH)) openSplash();
  createWindow();
  createWindow.checked = Date.now(); accounts.checkAll();
  poll = setInterval(() => accounts.checkAll(), 5 * 60 * 1000);
  app.on('activate', () => { if (splash) return; if (!win || win.isDestroyed()) createWindow(); else win.show(); });
});
app.on('window-all-closed', () => { if (!engine || (!engine.busy() && !remote.enabled)) app.quit(); });
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !engine) return;
  if (engine.busy() && win && !win.isDestroyed()) {
    const r = dialog.showMessageBoxSync(win, { type: 'warning', message: `${engine.running.size ? 'A chat' : 'An agent'} is still working. Quit anyway?`, detail: 'It will stop where it is. You can carry on from there later.', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 });
    if (r === 1) { e.preventDefault(); return; }
  }
  quitting = true; clearInterval(poll); follow.stop(); remote.close(); voice.close(); dictation.close(); simulator.close(); engine.close(); accounts.close(); store.flush();
});
