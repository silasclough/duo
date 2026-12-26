'use strict';
// Adding, signing in, checking and removing accounts. Sign-in always happens on the provider's own
// page through the provider's own tool; Duo never sees a password or stores a token.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { findTool, accountEnv, prepareDir } = require('./tools');
const { newId } = require('./store');
const claude = require('./claude');
const { CodexServer } = require('./codex');

const local = require('./local');
const { modelKey } = require('./router');

const NAMES = { claude: 'Claude', codex: 'ChatGPT' };

class Accounts extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.servers = new Map();
    this.login = null;
    this.checking = new Map();
    this.loaded = new Map(); // local models in use by Duo: key -> { account, model, instance, uses }
    this.leaving = new Set(); // models on their way out of memory
    this.workdir = path.join(store.root, 'empty');
    fs.mkdirSync(this.workdir, { recursive: true });
    // Catches the sign-in link so the user can choose which browser window opens it.
    this.catcher = path.join(store.root, 'catch-link.sh');
    fs.writeFileSync(this.catcher, '#!/bin/sh\nprintf "%s" "$1" > "$DUO_LINK_FILE"\n', { mode: 0o700 });
  }
  changed() { this.store.save(); this.emit('changed'); }

  add(provider, { system = false, name } = {}) {
    if (!NAMES[provider]) throw new Error('Unknown provider');
    if (!findTool(provider)) throw new Error(provider === 'claude' ? 'Claude Code is not installed on this Mac.' : 'Codex was not found. Install the ChatGPT app first.');
    if (system && this.store.data.accounts.some((a) => a.system && a.provider === provider)) throw new Error('That sign-in is already in Duo.');
    const id = newId();
    const count = this.store.data.accounts.filter((a) => a.provider === provider).length;
    const a = { id, provider, system, name: name || `${NAMES[provider]} ${count + 1}`, dir: system ? null : path.join(this.store.root, 'accounts', id), enabled: true, signedIn: false, askFirst: false, email: null, shade: this.store.freeShade(provider), plan: null, size: null, shared: system || !!this.store.data.settings.shareSetup };
    prepareDir(a, { share: a.shared });
    this.store.data.accounts.push(a);
    this.changed();
    return a;
  }

  // Adds an LM Studio, Ollama or similar server. It must be running, so its models can be listed.
  async addLocal(which) {
    if (!findTool('claude')) throw new Error('Local models need Claude Code installed on this Mac. No Claude plan is needed.');
    const [name, address] = local.PRESETS[which] || [null, which];
    const url = local.cleanUrl(address);
    if (this.store.data.accounts.some((a) => a.url === url)) throw new Error('That server is already in Duo.');
    const r = await local.inspect({ url });
    if (!r) throw new Error(name ? `${name} is not answering. Open it${which === 'lmstudio' ? ', start its server in the Developer tab,' : ''} and try again.` : `Nothing that Duo can use is answering at ${url}.`);
    if (!r.models.length) throw new Error('That server has no models that can use tools. Download one, such as a Qwen model, and try again.');
    const id = newId();
    const a = { id, provider: 'local', kind: r.kind, url, name: name || (local.PRESETS[r.kind] || [new URL(url).host])[0], dir: path.join(this.store.root, 'accounts', id), enabled: true, signedIn: true, askFirst: true, shared: false, shade: this.store.freeShade('local'), size: null };
    prepareDir(a, { share: !!this.store.data.settings.shareSetup });
    this.store.data.accounts.push(a);
    this.store.data.models[modelKey(a)] = r.models;
    this.changed();
    return a;
  }
  // Local servers come and go, so look again right before a chat needs one.
  checkLocal() { return Promise.all(this.store.data.accounts.filter((a) => a.provider === 'local' && a.enabled).map((a) => this.check(a.id))); }

  // Loads a local model for one conversation; the returned `done` gives the memory back after the last one.
  async useLocal(account, model) {
    const key = `${account.id} ${model}`;
    let l = this.loaded.get(key);
    if (!l) {
      l = { account, model, uses: 0, ready: local.prepare(account, model) };
      this.loaded.set(key, l);
    }
    l.uses += 1;
    let over = false;
    const done = () => {
      if (over) return;
      over = true; l.uses -= 1;
      if (l.uses || this.loaded.get(key) !== l) return;
      this.loaded.delete(key);
      if (!l.instance) return;
      const gone = local.unload(account, l.instance).then(() => { this.leaving.delete(gone); if (!this.closed) return this.check(account.id); return null; }).catch(() => {});
      this.leaving.add(gone);
    };
    try { const r = await l.ready; l.instance = r.instance; return { context: r.context, env: local.env(account, model, r.context), key, done }; } catch (e) { done(); throw e; }
  }

  server(account) {
    let s = this.servers.get(account.id);
    if (!s || s.closed) {
      s = new CodexServer(account, this.workdir);
      this.servers.set(account.id, s);
      s.on('note', (m) => { if (m.method === 'account/login/completed') this.codexLoginDone(account, m.params); });
    }
    return s;
  }

  // Reads plan, usage and models. Sends no message, so it uses none of the plan.
  check(id) {
    if (!this.checking.has(id)) this.checking.set(id, this.doCheck(id).finally(() => this.checking.delete(id)));
    return this.checking.get(id);
  }
  async doCheck(id) {
    const a = this.store.account(id);
    if (!a) return;
    if (a.provider === 'local') {
      const r = await local.inspect(a);
      if (!this.store.account(id)) return;
      a.signedIn = !!r; a.problem = null;
      if (r) this.store.data.models[modelKey(a)] = r.models;
      this.changed();
      return;
    }
    try {
      const r = a.provider === 'claude' ? await claude.inspect(a, this.workdir) : await this.server(a).inspect();
      if (!this.store.account(id)) return;
      const d = this.store.data;
      Object.assign(a, { signedIn: r.signedIn, email: r.email || (r.signedIn ? a.email : null), org: r.org, plan: r.plan || a.plan, problem: null });
      if (r.models.length) d.models[a.provider] = r.models;
      if (r.usage && r.usage.known) d.usage[id] = r.usage;
      const twin = r.email && d.accounts.find((x) => x.id !== id && x.provider === a.provider && x.email === r.email && x.org === a.org);
      a.twin = twin ? twin.name : null;
    } catch (e) {
      a.problem = e.message;
    }
    this.changed();
  }
  checkAll() { return Promise.all(this.store.data.accounts.map((a) => this.check(a.id))); }

  async startLogin(id) {
    await this.cancelLogin();
    const a = this.store.account(id);
    if (!a) throw new Error('That account is no longer in Duo.');
    if (a.provider === 'local') throw new Error('Local servers need no sign-in.');
    if (a.system) throw new Error('This one uses the sign-in already on your Mac. Sign in with the official app, then check again.');
    const login = { accountId: id, provider: a.provider, url: null, manualUrl: null, error: null };
    this.login = login;
    this.emit('login', login);
    if (a.provider === 'codex') {
      try {
        const s = this.server(a);
        await s.ready;
        const r = await s.request('account/login/start', { type: 'chatgpt' });
        login.loginId = r.loginId; login.url = r.authUrl;
        if (this.login !== login) { s.request('account/login/cancel', { loginId: r.loginId }).catch(() => {}); return; }
      } catch (e) { login.error = e.message; }
      this.emit('login', login);
      return;
    }
    const file = path.join(this.store.root, `link-${id}`);
    fs.rmSync(file, { force: true });
    let out = '';
    login.proc = spawn(findTool('claude'), ['auth', 'login', '--claudeai'], { cwd: this.workdir, env: { ...accountEnv(a), BROWSER: this.catcher, DUO_LINK_FILE: file }, stdio: 'pipe' });
    login.proc.stdin.on('error', () => {});
    const read = (d) => { out = (out + d).slice(-8000); };
    login.proc.stdout.on('data', read); login.proc.stderr.on('data', read);
    const timer = setInterval(() => {
      const manual = (out.match(/https:\/\/\S+oauth\/authorize\S+/) || [])[0];
      const auto = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (/^https:\/\//.test(auto) && !login.url) {
        login.url = auto; login.manualUrl = manual || null;
        fs.rmSync(file, { force: true });
        this.emit('login', login);
      }
    }, 150);
    login.proc.on('error', (e) => { out += e.message; });
    login.proc.on('close', async (code) => {
      clearInterval(timer);
      fs.rmSync(file, { force: true });
      if (this.login !== login) return;
      if (code === 0) { await this.check(id); this.login = null; this.emit('login', null); } else {
        login.error = out.split('\n').filter((l) => l.trim() && !/https?:|Paste code|Opening browser/.test(l)).slice(-2).join(' ') || 'Sign-in did not finish.';
        this.emit('login', login);
      }
    });
  }
  async codexLoginDone(account, p) {
    const login = this.login;
    if (!login || login.accountId !== account.id || (p.loginId && login.loginId && p.loginId !== login.loginId)) return;
    if (!p.success) { login.error = p.error || 'Sign-in did not finish.'; this.emit('login', login); return; }
    await this.check(account.id);
    this.login = null;
    this.emit('login', null);
  }
  loginCode(code) {
    const c = String(code).trim();
    if (this.login && this.login.proc && c && !/[\r\n]/.test(c)) this.login.proc.stdin.write(`${c}\n`);
  }
  async cancelLogin() {
    const l = this.login;
    this.login = null;
    if (!l) return;
    if (l.proc) l.proc.kill();
    if (l.loginId) {
      const a = this.store.account(l.accountId);
      if (a) await this.server(a).request('account/login/cancel', { loginId: l.loginId }).catch(() => {});
    }
    this.emit('login', null);
  }

  // Signs out and returns the folder for the caller to move to the Trash. Sign-ins that belong to
  // the Mac's own Claude Code or Codex are only forgotten, never signed out.
  async remove(id) {
    const a = this.store.account(id);
    if (!a) return null;
    if (this.login && this.login.accountId === id) await this.cancelLogin();
    if (!a.system && a.provider !== 'local') {
      if (a.provider === 'claude') await new Promise((ok) => { execFile(findTool('claude') || 'false', ['auth', 'logout'], { env: accountEnv(a), timeout: 15000 }, () => ok()); });
      else await this.server(a).request('account/logout', undefined, 15000).catch(() => {});
    }
    const s = this.servers.get(id);
    if (s) { s.kill(); this.servers.delete(id); }
    const d = this.store.data;
    d.accounts = d.accounts.filter((x) => x.id !== id);
    delete d.usage[id]; delete d.blocks[id];
    if (a.provider === 'local') { delete d.models[modelKey(a)]; delete d.settings.fallbackModels[modelKey(a)]; }
    this.changed();
    return a.dir;
  }
  close() {
    this.closed = true;
    if (this.login && this.login.proc) this.login.proc.kill();
    for (const s of this.servers.values()) s.kill();
  }
}

module.exports = { Accounts, NAMES };
