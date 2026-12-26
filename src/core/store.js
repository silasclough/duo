'use strict';
// Everything Duo remembers: accounts, projects, chats and settings. Plain JSON files, no secrets
// (sign-ins stay with the official tools).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_SETTINGS = {
  switchMode: 'auto', // auto | off; each account's askFirst says whether to ask before moving to it
  switchOrder: 'order', // order: follow the account list | model: other accounts with the same model first
  threshold: 100, // % used at which an account counts as finished
  fallbackModels: { claude: 'opus', codex: '' }, // '' = that provider's default
  shareSetup: true,
  detail: 'folded', // how much of the work a chat shows: replies | folded | steps | full
  sounds: true, // reply finished, dictation on and off
  webSearch: true, // for local models; Claude and ChatGPT have their own
  browser: true, // assistants may use Duo's own browser
  simulator: true, // and iOS simulators, when Xcode is there
  mic: null, // { id, name } of the microphone to dictate with; null = the Mac's own choice
  look: { theme: 'duo', mode: 'system', background: '#20242c', font: '', code: '', size: 'normal' },
};

const newId = () => crypto.randomUUID();

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

class Store {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(path.join(root, 'threads'), { recursive: true, mode: 0o700 });
    this.file = path.join(root, 'duo.json');
    let data = {};
    if (fs.existsSync(this.file)) {
      try {
        data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      } catch {
        // Keep the unreadable file so nothing is lost, then start clean.
        fs.copyFileSync(this.file, `${this.file}.damaged-${Date.now()}`);
      }
    }
    this.data = {
      accounts: data.accounts || [],
      projects: data.projects || [],
      threads: data.threads || [],
      models: data.models || {},
      usage: data.usage || {},
      blocks: data.blocks || {},
      settings: {
        ...DEFAULT_SETTINGS,
        ...data.settings,
        fallbackModels: { ...DEFAULT_SETTINGS.fallbackModels, ...(data.settings || {}).fallbackModels },
        look: { ...DEFAULT_SETTINGS.look, ...(data.settings || {}).look },
      },
    };
    // "Ask me first" used to be one setting for all accounts. Local models ask unless told otherwise.
    const askAll = this.data.settings.switchMode === 'ask';
    if (askAll) this.data.settings.switchMode = 'auto';
    for (const a of this.data.accounts) if (a.askFirst == null) a.askFirst = askAll || a.provider === 'local';
    for (const a of this.data.accounts) if (!a.shade) a.shade = this.freeShade(a.provider);
    this.entries = new Map();
    this.timers = new Map();
  }

  later(key, fn) {
    if (this.timers.has(key)) return;
    this.timers.set(key, setTimeout(() => { this.timers.delete(key); fn(); }, 250));
  }
  writeMain() { writeAtomic(this.file, JSON.stringify(this.data, null, 1)); }
  save() { this.later('main', () => this.writeMain()); }

  threadFile(id) {
    if (!/^[\w-]+$/.test(id)) throw new Error('Bad chat id');
    return path.join(this.root, 'threads', `${id}.json`);
  }
  writeThread(id) {
    if (this.entries.has(id)) writeAtomic(this.threadFile(id), JSON.stringify(this.entries.get(id)));
  }
  saveThread(id) { this.later(id, () => this.writeThread(id)); }
  flush() {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer);
      if (key === 'main') this.writeMain(); else this.writeThread(key);
    }
    this.timers.clear();
  }

  getEntries(id) {
    if (!this.entries.has(id)) {
      let list = [];
      const f = this.threadFile(id);
      if (fs.existsSync(f)) {
        try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { fs.copyFileSync(f, `${f}.damaged-${Date.now()}`); }
      }
      this.entries.set(id, list);
    }
    return this.entries.get(id);
  }

  // Each account keeps its own shade of its company's colour, even when the order changes.
  freeShade(provider) {
    const used = new Set(this.data.accounts.filter((a) => a.provider === provider).map((a) => a.shade));
    let n = 1;
    while (used.has(n)) n += 1;
    return n;
  }

  account(id) { return this.data.accounts.find((a) => a.id === id); }
  project(id) { return this.data.projects.find((p) => p.id === id); }
  thread(id) { return this.data.threads.find((t) => t.id === id); }

  addProject(dir) {
    const real = fs.realpathSync(dir);
    let p = this.data.projects.find((x) => x.path === real);
    if (!p) {
      p = { id: newId(), path: real, name: path.basename(real) || real, notes: '' };
      this.data.projects.unshift(p);
      this.save();
    }
    return p;
  }

  // Chats without a project share one plain folder of Duo's own, because the tools always work somewhere.
  loose() {
    let p = this.data.projects.find((x) => x.loose);
    if (!p) { p = { id: newId(), path: path.join(fs.realpathSync(this.root), 'chats'), name: 'Chats', notes: '', loose: true }; this.data.projects.push(p); this.save(); }
    fs.mkdirSync(p.path, { recursive: true, mode: 0o700 });
    return p;
  }

  addThread(projectId, base = {}) {
    if (!this.project(projectId)) throw new Error('That project is no longer in Duo.');
    const t = {
      id: newId(), projectId, title: 'New chat', createdAt: Date.now(), updatedAt: Date.now(),
      model: base.model || null, // {provider, id}; null = the main account's default
      effort: base.effort || 'default',
      mode: base.mode && base.mode !== 'full' ? base.mode : 'edits',
      startWith: 'auto',
      legs: {}, // native conversations: claude, codex:<account>
      lastAccountId: null,
    };
    this.data.threads.unshift(t);
    this.entries.set(t.id, []);
    this.save();
    return t;
  }

  // A chat from Claude Code. Continuing it resumes a copy of the original there.
  importThread(projectId, { from, title, at, entries, id }) {
    const t = this.addThread(projectId); Object.assign(t, { ...(id && { id }), title, updatedAt: at, createdAt: entries.length ? entries[0].ts : at, importedFrom: from, legs: { claude: { id: from, synced: entries.length, copy: true } } });
    this.entries.set(t.id, entries); this.saveThread(t.id); this.save(); return t;
  }

  // Returns the file so the caller can move it to the Trash instead of erasing it.
  removeThread(id) {
    this.flush();
    this.data.threads = this.data.threads.filter((t) => t.id !== id);
    this.entries.delete(id);
    this.save();
    return this.threadFile(id);
  }
}

module.exports = { Store, newId, DEFAULT_SETTINGS };
