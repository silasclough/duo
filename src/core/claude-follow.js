'use strict';
// Keeps Duo in step with Claude Code: chats started or carried on there show up here by themselves.
// An imported chat that is carried on in Duo becomes a conversation of its own, and the original is left alone from then on.
// A conversation of Duo's that is carried on in the Claude app or a terminal gets what was said there added to it.
const fs = require('fs'); const { EventEmitter } = require('events');
const history = require('./claude-history'); const { newId, used } = require('./store');

class Follow extends EventEmitter {
  constructor(store, engine, { quiet = 2000, every = 10 * 60 * 1000 } = {}) { super(); Object.assign(this, { store, engine, quiet, every, changed: new Set(), rest: new Map(), held: new Map(), work: Promise.resolve() });
    engine.on('finished', ({ threadId }) => { const f = this.held.get(threadId); if (f) { this.held.delete(threadId); this.changed.add(f); this.later(this.quiet); } });
  }

  // Which Duo chat has which saved chat.
  known() {
    const m = new Map();
    for (const t of this.store.data.threads) { if (t.importedFrom) m.set(t.importedFrom, t.id); for (const l of Object.values(t.legs || {})) if (!l.copy) m.set(l.id, t.id); }
    return m;
  }
  paths() { return this.store.data.projects.map((p) => p.path); }

  start() {
    if (this.on_ || !this.store.data.settings.follow) return; this.on_ = true;
    if (!this.store.data.followSince) { this.store.data.followSince = Date.now(); this.store.save(); } // older chats wait to be picked by hand
    this.watch(); this.scan(); this.timer = setInterval(() => { this.watch(); this.scan(); }, this.every);
  }
  stop() { this.on_ = false; clearInterval(this.timer); clearTimeout(this.soon); this.soon = null; if (this.watcher) this.watcher.close(); this.watcher = null; this.changed.clear(); }
  // Off and on again starts from now, so chats from the time in between are not brought in unasked.
  set(on) { if (!on) this.stop(); else if (!this.on_) { this.store.data.followSince = Date.now(); this.start(); } }

  watch() {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(fs.realpathSync(history.home()), { recursive: true }, (_, f) => { if (f && /^[^/]+\/[\w-]+\.jsonl$/.test(f)) { this.changed.add(f); this.later(this.quiet); } });
      this.watcher.on('error', () => { this.watcher = null; });
    } catch { /* no Claude Code here yet; the next round looks again */ }
  }
  later(ms) { if (!this.soon && this.on_) this.soon = setTimeout(() => { this.soon = null; const only = this.changed; this.changed = new Set(); this.go(() => history.list(this.known(), this.paths(), only)); }, ms); }
  scan() { this.go(() => history.listAway(this.known(), this.paths())); }
  go(find) { this.work = this.work.then(async () => { for (const p of await find()) for (const c of p.chats) { if (!this.on_) return; await this.one(p, c); } }).catch(() => {}); }

  // Whether Duo still has exactly what Claude Code had.
  same(t) { const l = Object.entries(t.legs || {}); return !t.sentAt && !this.engine.running.has(t.id) && l.length === 1 && l[0][0] === 'claude' && !!l[0][1].copy; }

  async one(p, c) {
    const own = this.store.thread(this.known().get(c.id)); if (own && own.importedFrom !== c.id) { await this.back(own, p, c); return; }
    const { store } = this; const skip = store.data.skip; const id = this.known().get(c.id); const t = id && store.thread(id);
    if ([...this.engine.sessions.values()].some((s) => s.session.sessionId === c.id)) return; // Duo's own work
    if (t ? t.importedFrom !== c.id || !this.same(t) || c.at <= (t.fromAt || t.updatedAt) : p.missing || c.at <= store.data.followSince || skip.chats.includes(c.id) || skip.folders.includes(p.path)) return;
    const wait = this.rest.get(c.id) - Date.now(); if (wait > 0) { this.changed.add(`${p.dir}/${c.id}.jsonl`); setTimeout(() => this.later(0), wait).unref(); return; } // a huge chat that keeps growing is not read all the time
    const began = Date.now();
    try {
      if (!t) { await this.bring(p, c, true); return; }
      const entries = await history.read(p.dir, c.id, p.path, this.engine.mediaDir(t.id), began - c.at < 10 * 60 * 1000);
      if (!this.on_ || !entries.length || store.thread(t.id) !== t || !this.same(t)) return;
      if (t.title === (t.fromTitle || c.title)) { t.title = c.title; t.fromTitle = c.title; }
      Object.assign(t, { updatedAt: c.at, fromAt: c.at, newAt: c.at }); t.legs.claude.synced = entries.length;
      store.entries.set(t.id, entries); store.count(t, entries); store.saveThread(t.id); store.save(); this.emit('changed', { threadId: t.id });
    } catch { /* gone or unreadable right now: the next change tries again */ } finally { this.rest.set(c.id, Date.now() + Math.min(120000, (Date.now() - began) * 10)); }
  }

  // Adds what was said in another app to a conversation of Duo's own.
  async back(t, p, c) {
    const { store, engine } = this; const leg = t.legs.claude; if (!c.outside || !leg || leg.id !== c.id || c.at <= (t.backAt || 0)) return;
    const file = `${p.dir}/${c.id}.jsonl`; if (engine.running.has(t.id)) { this.held.set(t.id, file); return; }
    const wait = this.rest.get(c.id) - Date.now(); if (wait > 0) { this.changed.add(file); setTimeout(() => this.later(0), wait).unref(); return; }
    const began = Date.now();
    try {
      const said = await history.read(p.dir, c.id, p.path, engine.mediaDir(t.id), began - c.at < 10 * 60 * 1000, true); if (!this.on_ || store.thread(t.id) !== t) return;
      if (engine.running.has(t.id)) { this.held.set(t.id, file); return; }
      const list = store.getEntries(t.id); const have = new Set(list.map((e) => e.id)); const more = said.filter((e) => !have.has(e.id)); t.backAt = c.at; if (!more.length) return;
      engine.closeSession(t.id); // it only knows the conversation as it was; the next message opens it again
      const all = leg.synced >= list.length; list.push(...more); if (all) leg.synced = list.length; // otherwise Claude still has to hear what other models said before this
      for (const e of more) if (e.type === 'user') used(t, e.ts);
      Object.assign(t, { updatedAt: c.at, newAt: c.at }); store.saveThread(t.id); store.save(); this.emit('changed', { threadId: t.id });
    } catch { /* the next change tries again */ } finally { this.rest.set(c.id, Date.now() + Math.min(120000, (Date.now() - began) * 10)); }
  }

  // Makes the Duo chat. By itself (`auto`) it leaves out chats in which the user never wrote anything, such as scheduled ones.
  async bring(p, c, auto) {
    const { store } = this; const id = newId(); const entries = await history.read(p.dir, c.id, p.path, this.engine.mediaDir(id), auto && Date.now() - c.at < 10 * 60 * 1000);
    if (auto && (!this.on_ || !entries.some((e) => e.type === 'user'))) return null;
    const had = this.known().get(c.id); if (had) return had;
    if (!entries.length) throw new Error(`“${c.title}” has no messages to import.`);
    const t = store.importThread(this.place(p).id, { id, from: c.id, title: c.title, at: c.at, entries }); Object.assign(t, { fromAt: c.at, fromTitle: c.title, ...(auto && { newAt: c.at }) });
    if (!auto) store.data.skip.chats = store.data.skip.chats.filter((x) => x !== c.id);
    this.emit('changed', { threadId: id }); return id;
  }
  place(p) {
    if (p.scratch) return this.store.loose();
    const into = this.store.addProject(p.path); if (into.name !== p.name && !into.loose && /\(/.test(p.name)) { into.name = p.name; this.store.save(); }
    return into;
  }
}
module.exports = { Follow };
