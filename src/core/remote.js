'use strict';
// The phone remote: a small server inside Duo that a paired iPhone talks to over Tailscale.
//
// It can make an assistant run commands on this Mac, so:
// - it is off until turned on, and listens only on this Mac's own Tailscale address (never 0.0.0.0);
// - the connection is TLS 1.3 with a certificate made here, whose fingerprint travels in the QR code;
// - a QR code works once and for two minutes; it buys one phone a random token kept here only as a hash;
// - phones get the short list of actions in ROUTES and nothing else of Duo. No accounts, files, emails or keys.
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const { combine, usedNow } = require('./usage');
const { qr } = require('./qr');

const PORT = 47615;
const PAIR_MS = 2 * 60 * 1000;
const FAILS = 10; const FAIL_MS = 5 * 60 * 1000; // wrong secrets or tokens from one address before it has to wait
const BODY = 128 * 1024; const TEXT = 32000; // largest request, longest message
const RING = 4000; const RING_BYTES = 8e6; // how far back a phone can catch up without reloading a chat
const PAGE = 60; // entries per page of a chat
const ASK = 30000; // a longer request cannot be allowed from the phone, because nobody would read it all there

const random = () => crypto.randomBytes(32).toString('base64url');
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));
const fault = (status, message) => Object.assign(new Error(message), { status });
const tailnet = (ip) => { const p = String(ip).replace(/^::ffff:/, '').split('.').map(Number); return p.length === 4 && p[0] === 100 && p[1] >= 64 && p[1] < 128; };
// Phone companies use the same range, so only a tunnel's address counts.
const tailscaleAddress = () => { for (const [name, list] of Object.entries(os.networkInterfaces())) if (/^(utun|tailscale)/.test(name)) for (const a of list) if (a.family === 'IPv4' && tailnet(a.address)) return a.address; return null; };

// ---- what a phone may see ----
const cut = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n)}\n… ${t.length - n} more characters on your Mac` : t; };
// Characters that are invisible or reorder text could make a command look like another one.
const plain = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0]|[\u{e0000}-\u{e007f}]/gu, (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
const label = (s) => (/@/.test(String(s || '')) ? 'Account' : String(s || '').slice(0, 80));
const kind = (key) => String(key || '').split(':')[0];
const pictures = (e) => (e.media && e.media.length) || undefined;
function slim(e) {
  const b = { id: e.id, ts: e.ts, type: e.type };
  if (e.type === 'user') return { ...b, text: cut(e.text, TEXT), files: (e.files || []).map((f) => path.basename(f.path)) };
  if (e.type === 'assistant' || e.type === 'thinking') return { ...b, text: cut(e.text, 60000), streamId: e.streamId, accountId: e.accountId, provider: kind(e.provider), cut: !!e.cut || undefined };
  if (e.type === 'switch') return { ...b, from: label(e.from), to: label(e.to), fromId: e.fromId, toId: e.toId, fromProvider: kind(e.fromProvider), provider: kind(e.provider), model: e.model, why: e.why };
  if (e.type === 'tool') return { ...b, name: e.name, title: cut(e.title, 2000), detail: cut(e.detail, 4000), diff: e.diff ? cut(e.diff, 12000) : undefined, output: cut(e.output, 4000), status: e.status, pictures: pictures(e) };
  if (e.type === 'helper') return { ...b, title: cut(e.title, 200), text: cut(e.text, 20000), model: e.model, account: label(e.account), provider: kind(e.provider), status: e.status, steps: (e.steps || []).slice(-40).map((s) => ({ name: s.name, title: cut(s.title, 300), status: s.status })), pictures: pictures(e) };
  return { ...b, text: cut(e.text, 4000) };
}
function slimAsk(id, a) {
  const k = a.ask; const from = k.from ? String(k.from).replace(/\S+@\S+/g, 'Account') : '';
  if (k.type === 'question') return { id, type: k.type, from, questions: (k.questions || []).map((q) => ({ id: q.id, question: plain(q.question), multi: !!q.multi, other: !!q.other, secret: !!q.secret, options: (q.options || []).map((o) => ({ label: o.label, description: o.description || '' })) })) };
  if (k.type === 'switch') return { id, type: k.type, from, text: String(k.text || '').replace(/\S+@\S+/g, 'Account'), to: label(k.to), model: k.model, note: k.note || '', other: k.other ? label(k.other) : null };
  const o = k.type === 'plan' ? { plan: plain(k.plan) } : { name: k.name, title: plain(k.title), detail: plain(k.detail), diff: plain(k.diff), reason: plain(k.reason), canAlways: !!k.canAlways };
  const long = Object.values(o).reduce((n, v) => n + String(v).length, 0) > ASK || /more characters not shown …\]$/.test(o.detail || '');
  if (long) for (const f of ['plan', 'title', 'detail', 'diff']) if (o[f]) o[f] = cut(o[f], 6000);
  return { id, type: k.type === 'plan' ? 'plan' : 'permission', from, ...o, tooLong: long };
}

class Remote extends EventEmitter {
  // test: also allow these addresses (the tests use 127.0.0.1)
  constructor(store, engine, { address = tailscaleAddress, loopback = false, now = Date.now, name = os.hostname().replace(/\.local$/, '') } = {}) {
    super();
    Object.assign(this, { store, engine, address, loopback, now, name });
    this.dir = path.join(store.root, 'remote'); this.file = path.join(this.dir, 'remote.json');
    this.data = { on: false, port: 0, devices: [], seen: [] };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { /* first time, or unreadable: start with no phones */ }
    this.streams = new Set(); this.fails = new Map(); this.problem = '';
    this.epoch = crypto.randomBytes(6).toString('hex'); this.seq = 0; this.ring = []; this.ringBytes = 0;
    this.partial = new Map(); // stream id -> { threadId, id, kind, text, sent, who }: replies still being written
    this.listeners = {
      entry: ({ threadId, entry }) => { this.flush(); if (entry.streamId) this.partial.delete(entry.streamId); this.record(threadId, 'entry', slim(entry)); },
      delta: (m) => this.delta(m),
      finished: ({ threadId }) => { this.flush(); for (const [k, p] of this.partial) if (p.threadId === threadId) this.partial.delete(k); this.record(threadId, 'finished', {}); this.soon(); },
      unsent: ({ threadId, items }) => this.record(threadId, 'unsent', { text: items.map((x) => x.text).join('\n\n') }),
      state: () => this.soon(), status: () => this.soon(), ask: () => this.soon(), 'ask-gone': () => this.soon(), queue: () => this.soon(),
    };
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 }); fs.renameSync(tmp, this.file);
  }
  get enabled() { return this.data.on; }

  // ---- for Duo's own window ----
  state() {
    const p = this.pairing && this.pairing.until > this.now() ? this.pairing : null;
    return {
      on: this.data.on, ready: !!this.server && this.server.listening, problem: this.problem, address: this.at || null, port: this.data.port,
      pairing: p ? { until: p.until, code: p.code, qr: p.qr } : null,
      devices: this.data.devices.map((d) => ({ id: d.id, name: d.name, pairedAt: d.pairedAt, seenAt: d.seenAt, online: [...this.streams].some((s) => s.device === d.id) })),
    };
  }
  changed() { this.emit('changed'); }
  async set(on) {
    this.data.on = !!on; this.save();
    if (on) await this.start(); else await this.close();
    this.changed();
  }
  pair() {
    if (!this.server || !this.server.listening) throw new Error(this.problem || 'Turn on the phone remote first.');
    this.data.devices = this.data.devices.filter((d) => d.seenAt || this.now() - d.pairedAt < 600000); // a phone that paired but never got the answer
    const secret = random();
    const code = `duo://pair?${new URLSearchParams({ v: 1, h: this.at, p: this.data.port, f: this.fingerprint, s: secret, n: this.name.slice(0, 40) })}`;
    this.pairing = { secret, code, until: this.now() + PAIR_MS, wrong: 0, qr: qr.path(code) };
    this.changed();
  }
  stopPairing() { this.pairing = null; this.changed(); }
  remove(id) {
    this.data.devices = this.data.devices.filter((d) => d.id !== id); this.save();
    for (const s of [...this.streams]) if (s.device === id) s.res.destroy();
    for (const s of this.sockets || []) if (s.duoDevice === id) s.destroy();
    this.changed();
  }

  // ---- server ----
  certificate() {
    const [k, c] = ['key.pem', 'cert.pem'].map((f) => path.join(this.dir, f));
    if (!fs.existsSync(k) || !fs.existsSync(c)) {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }); const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
      const cert = execFileSync('/usr/bin/openssl', ['req', '-x509', '-new', '-sha256', '-key', '/dev/stdin', '-days', '7300', '-subj', '/CN=Duo'], { input: key, stdio: ['pipe', 'pipe', 'pipe'] });
      fs.writeFileSync(k, key, { mode: 0o600 }); fs.writeFileSync(c, cert, { mode: 0o600 });
    }
    const cert = fs.readFileSync(c); this.fingerprint = crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('base64url');
    return { key: fs.readFileSync(k), cert };
  }
  // Tailscale can start later than Duo or change its address, so this keeps looking while the remote is on.
  async start() {
    clearInterval(this.watch); this.watch = setInterval(() => { const a = this.address(); if (a !== this.at || !this.server || !this.server.listening) this.listen().then(() => this.changed()); }, 10000); this.watch.unref();
    if (!this.attached) { this.attached = true; for (const [k, f] of Object.entries(this.listeners)) this.engine.on(k, f); }
    await this.listen();
  }
  async listen() {
    if (this.busy) return; this.busy = true;
    try {
      await this.shut(); const at = this.address(); this.at = at;
      if (!at) { this.problem = 'Tailscale is not connected on this Mac. Open it and this will start by itself.'; return; }
      if (!tailnet(at) && !(this.loopback && at === '127.0.0.1')) throw new Error('That is not a Tailscale address.');
      const server = https.createServer({ ...this.certificate(), minVersion: 'TLSv1.3', handshakeTimeout: 10000, maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 20000, keepAliveTimeout: 30000 }, (req, res) => this.handle(req, res));
      server.maxConnections = 40; this.sockets = new Set();
      server.on('connection', (s) => { if (!this.allowed(s.remoteAddress)) { s.destroy(); return; } this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });
      server.on('secureConnection', (s) => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); });
      const open = (port) => new Promise((ok, no) => { server.once('error', no); server.listen(port, at, () => { server.off('error', no); ok(); }); });
      try { await open(this.data.port || (this.loopback ? 0 : PORT)); } catch (e) {
        if (e.code !== 'EADDRINUSE' || this.data.devices.length) throw e; // paired phones only know the old port
        await open(0);
      }
      server.on('error', () => {}); server.on('tlsClientError', () => {}); server.on('clientError', (_e, s) => s.destroy());
      if (!this.data.on) { server.close(); return; } // turned off meanwhile
      this.server = server; this.problem = '';
      if (this.data.port !== server.address().port) { this.data.port = server.address().port; this.save(); }
    } catch (e) { this.problem = `The phone remote could not start: ${e.message}`; } finally { this.busy = false; }
  }
  allowed(ip) { return tailnet(ip) || (this.loopback && /^(::ffff:)?127\./.test(ip || '')); }
  async shut() {
    this.pairing = null; const s = this.server; this.server = null; if (!s) return;
    for (const x of [...this.streams]) x.res.destroy();
    for (const x of this.sockets) x.destroy();
    await new Promise((ok) => { s.close(ok); });
  }
  async close() {
    clearInterval(this.watch); clearTimeout(this.timer); clearTimeout(this.beat); this.timer = null; this.beat = null;
    if (this.attached) { this.attached = false; for (const [k, f] of Object.entries(this.listeners)) this.engine.off(k, f); }
    this.partial.clear(); this.ring = []; this.ringBytes = 0; this.epoch = crypto.randomBytes(6).toString('hex'); this.problem = '';
    await this.shut();
  }

  // ---- who is asking ----
  strike(ip) {
    if (this.fails.size > 1000) this.fails.clear();
    const f = this.fails.get(ip); if (f && f.until > this.now()) f.n += 1; else this.fails.set(ip, { n: 1, until: this.now() + FAIL_MS });
  }
  locked(ip) { const f = this.fails.get(ip); return !!f && f.until > this.now() && f.n >= FAILS; }
  device(req) {
    const m = /^Bearer ([\w-]{1,64})\.([\w-]{20,100})$/.exec(req.headers.authorization || '');
    const d = m && this.data.devices.find((x) => x.id === m[1]);
    const good = crypto.timingSafeEqual(hash(m ? m[2] : ''), Buffer.from(d ? d.hash : '0'.repeat(64), 'hex')); // always compared, so timing says nothing
    return d && good ? d : null;
  }

  async handle(req, res) {
    const ip = req.socket.remoteAddress; const reply = (status, body) => { if (res.destroyed || res.headersSent) return; const b = JSON.stringify(body); res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b), 'cache-control': 'no-store', ...(status >= 400 ? { connection: 'close' } : {}) }); res.end(b); };
    try {
      if (this.locked(ip)) throw fault(429, 'Too many wrong tries. Wait five minutes, then try again.');
      const url = new URL(req.url, 'https://duo'); const route = Object.hasOwn(ROUTES, `${req.method} ${url.pathname}`) ? ROUTES[`${req.method} ${url.pathname}`] : null;
      let device = null;
      if (!route || !route.open) {
        device = this.device(req);
        if (!device) { this.strike(ip); throw fault(401, 'This phone is not paired with Duo.'); }
        req.socket.duoDevice = device.id;
        if (!device.seenAt || this.now() - device.seenAt > 60000) { device.seenAt = this.now(); this.save(); this.changed(); }
      }
      if (!route) throw fault(404, 'Duo does not offer that to phones.');
      const input = req.method === 'POST' ? await this.body(req) : Object.fromEntries(url.searchParams);
      if (device && !this.data.devices.includes(device)) throw fault(401, 'This phone is not paired with Duo.'); // removed while it was sending
      const out = await route.go.call(this, input, { device, ip, req, res });
      if (out !== undefined) reply(200, out);
    } catch (e) { if (!e.status) this.emit('problem', e.message); reply(e.status || 500, { error: e.status ? e.message : 'Something went wrong in Duo on your Mac.' }); }
  }
  body(req) {
    return new Promise((ok, no) => {
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) { no(fault(415, 'Expected JSON.')); return; }
      let n = 0; const parts = [];
      req.on('data', (d) => { n += d.length; if (n > BODY) { no(fault(413, 'That message is too long to send from the phone.')); req.pause(); } else parts.push(d); });
      req.on('error', no); req.on('close', () => no(fault(400, 'Cut off.')));
      req.on('end', () => { try { const v = JSON.parse(Buffer.concat(parts).toString('utf8')); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(); ok(v); } catch { no(fault(400, 'Not readable.')); } });
    });
  }
  thread(id) { const t = typeof id === 'string' && this.store.thread(id); if (!t) throw fault(404, 'That chat is no longer in Duo.'); return t; }

  // The phone makes an id for everything it sends. When it repeats one, because the answer got lost, it gets
  // the first result again and nothing happens twice. Kept on disk, so this holds when Duo restarts.
  once(device, id, act) {
    if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id)) throw fault(400, 'Missing id.');
    const key = `${device.id}:${id}`; const old = this.data.seen.find((s) => s.key === key);
    if (old) return { ...old.out, again: true };
    const row = { key, out: { ok: true } }; this.data.seen.push(row); if (this.data.seen.length > 300) this.data.seen.splice(0, 100);
    this.save();
    try { const out = act(); if (out) { row.out = { ok: true, ...out }; this.save(); } } catch (e) { this.data.seen = this.data.seen.filter((s) => s !== row); this.save(); throw e; }
    return row.out;
  }

  // ---- live updates ----
  record(threadId, event, data) {
    this.seq += 1; const e = { seq: this.seq, threadId, event, data: JSON.stringify(data) };
    this.ring.push(e); this.ringBytes += e.data.length;
    while (this.ring.length > RING || (this.ringBytes > RING_BYTES && this.ring.length > 1)) this.ringBytes -= this.ring.shift().data.length;
    for (const s of this.streams) if (s.chat === threadId) this.write(s, e);
  }
  cursor() { return `${this.epoch}.${this.seq}`; }
  write(s, e) {
    if (s.res.destroyed) return;
    s.res.write(`${e.seq ? `id: ${this.epoch}.${e.seq}\n` : ''}event: ${e.event}\ndata: ${e.data.replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n\n`); // those three also end a line on iOS
    if (s.res.writableLength > 4e6) s.res.destroy(); // too slow to keep up: it reconnects and catches up
  }
  // Words arrive one by one; phones get them in small batches.
  delta(m) {
    let p = this.partial.get(m.id);
    if (!p) { p = { threadId: m.threadId, id: m.id, kind: m.kind, text: '', sent: 0, accountId: m.accountId, provider: kind(m.provider) }; this.partial.set(m.id, p); }
    p.text += m.text;
    if (!this.beat) this.beat = setTimeout(() => this.flush(), 80);
  }
  flush() {
    clearTimeout(this.beat); this.beat = null;
    for (const p of this.partial.values()) if (p.text.length > p.sent) { const at = p.sent; p.sent = p.text.length; this.record(p.threadId, 'delta', { id: p.id, kind: p.kind, at, text: p.text.slice(at), accountId: p.accountId, provider: p.provider }); }
  }
  soon() { if (!this.timer) this.timer = setTimeout(() => { this.timer = null; for (const s of this.streams) this.tell(s); }, 120); }
  // Everything that is a state and not a history is sent whole when it changes, so missing one never matters.
  tell(s) {
    const o = this.overview(); const rows = o.chats.filter((c) => s.rows.get(c.id) !== JSON.stringify(c)); const ids = new Set(o.chats.map((c) => c.id)); const gone = [...s.rows.keys()].filter((id) => !ids.has(id));
    if (rows.length || gone.length || !s.told) { s.told = true; for (const c of rows) s.rows.set(c.id, JSON.stringify(c)); for (const id of gone) s.rows.delete(id); this.write(s, { event: 'chats', data: JSON.stringify({ chats: rows, gone }) }); }
    const parts = { about: { mac: this.name, projects: o.projects, accounts: o.accounts, combined: o.combined } };
    if (s.chat && this.store.thread(s.chat)) parts.live = this.live(s.chat);
    for (const [event, v] of Object.entries(parts)) { const data = JSON.stringify(v); if (s.last[event] !== data) { s.last[event] = data; this.write(s, { event, data }); } }
  }
  overview() {
    const d = this.store.data; const { asks, running } = this.engine;
    const waiting = new Map(); for (const a of asks.values()) waiting.set(a.threadId, (waiting.get(a.threadId) || 0) + 1);
    const tint = (a) => (a ? { provider: a.provider, shade: a.shade || 1 } : null);
    const main = d.accounts.find((x) => x.enabled && x.signedIn);
    const now = this.now();
    return {
      projects: d.projects.map((p) => ({ id: p.id, name: p.name })),
      chats: d.threads.filter((t) => !t.fresh).map((t) => {
        const a = this.store.account(t.lastAccountId) || (t.model ? d.accounts.find((x) => (x.provider === 'local' ? `local:${x.id}` : x.provider) === t.model.provider) : main);
        return { id: t.id, project: t.projectId, title: String(t.title).slice(0, 120), updatedAt: t.updatedAt, working: running.has(t.id), asks: waiting.get(t.id) || 0, mode: t.mode, account: a ? label(a.name) : null, model: t.lastModel || null, tint: tint(a) };
      }),
      accounts: d.accounts.map((a) => {
        const u = d.usage[a.id]; const b = d.blocks[a.id];
        return { id: a.id, name: label(a.name), ...tint(a), plan: a.plan || (u && u.plan) || null, on: !!(a.enabled && a.signedIn), signedIn: !!a.signedIn, backAt: b && b.until > now && !b.scope ? b.until : null, windows: ((u && u.windows) || []).map((w) => ({ label: w.label, used: Math.round(usedNow(w, now)), resetsAt: w.resetsAt })) };
      }),
      combined: (({ all }) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v && { used: Math.round(v.used), resetsAt: v.nextReset }])))(combine(d.accounts, d.usage, now)),
    };
  }
  live(id) {
    const r = this.engine.running.get(id);
    return { working: !!r, status: r ? r.status : '', queue: r ? r.queue.map((q) => cut(q.text, 2000)) : [], asks: [...this.engine.asks].filter(([, a]) => a.threadId === id).map(([k, a]) => slimAsk(k, a)) };
  }
}

// What Duo's window can ask for, on the settings page.
Remote.prototype.ui = async function ui(what, x) {
  if (what === 'on' || what === 'off') await this.set(what === 'on');
  else if (what === 'pair') this.pair(); else if (what === 'cancel') this.stopPairing(); else if (what === 'remove') this.remove(String(x));
  return this.state();
};

// Everything a phone can do. `open` needs no token.
const ROUTES = {
  'POST /v1/pair': { open: true, go({ secret, name }, { ip }) {
    const p = this.pairing;
    if (p && p.until <= this.now()) { this.pairing = null; this.changed(); }
    if (!this.pairing || typeof secret !== 'string' || !same(secret, p.secret)) {
      this.strike(ip); if (this.pairing) { p.wrong += 1; if (p.wrong >= 5) this.stopPairing(); }
      throw fault(403, 'This code has expired or was already used. Show a new one in Duo on your Mac.');
    }
    this.pairing = null;
    const token = random(); const base = String(name || 'iPhone').replace(/[^\p{L}\p{N} .,'’()-]/gu, '').trim().slice(0, 40) || 'iPhone';
    let n = 1; let own = base; while (this.data.devices.some((d) => d.name === own)) { n += 1; own = `${base} ${n}`; }
    const d = { id: crypto.randomUUID(), name: own, hash: hash(token).toString('hex'), pairedAt: this.now(), seenAt: null };
    this.data.devices.push(d); this.save(); this.changed();
    return { token: `${d.id}.${token}`, mac: this.name };
  } },
  // One chat, newest page first. `cursor` is where live updates carry on from.
  'GET /v1/chat': { go({ id, before }) {
    this.thread(id); this.flush();
    const all = this.store.getEntries(id); const at = before ? all.findIndex((e) => e.id === before) : -1; const end = at < 0 ? all.length : at; const from = Math.max(0, end - PAGE);
    return { cursor: this.cursor(), more: from > 0, entries: all.slice(from, end).map(slim), partial: before ? [] : [...this.partial.values()].filter((p) => p.threadId === id).map(({ id: i, kind: k, text, accountId, provider }) => ({ id: i, kind: k, text, accountId, provider })), live: this.live(id) };
  } },
  'GET /v1/events': { go({ chat, after }, { device, req, res }) {
    if (chat) this.thread(chat);
    const mine = [...this.streams].filter((s) => s.device === device.id); if (mine.length > 2) mine[0].res.destroy(); // left over from a dropped connection
    const s = { device: device.id, res, chat: chat || null, rows: new Map(), last: {} };
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); req.socket.setNoDelay(true);
    this.flush();
    if (s.chat) {
      const [epoch, n] = String(after || '').split('.'); const seq = Number(n); const oldest = this.ring.length ? this.ring[0].seq : this.seq + 1;
      if (epoch !== this.epoch || !Number.isInteger(seq) || seq > this.seq || seq < oldest - 1) this.write(s, { event: 'reload', data: '{}' }); // too long ago: load the chat again
      else for (const e of this.ring) if (e.seq > seq && e.threadId === s.chat) this.write(s, e);
    }
    this.tell(s); this.write(s, { event: 'ready', data: '{}' });
    this.streams.add(s); const beat = setInterval(() => res.write(': still here\n\n'), 15000); beat.unref();
    res.on('close', () => { clearInterval(beat); this.streams.delete(s); this.changed(); });
    this.changed();
  } },
  'POST /v1/send': { go({ chat, id, text }, { device }) {
    this.thread(chat); if (typeof text !== 'string' || !text.trim()) throw fault(400, 'Nothing to send.');
    if (text.length > TEXT) throw fault(413, 'That message is too long to send from the phone.');
    return this.once(device, id, () => { this.engine.send(chat, text); });
  } },
  'POST /v1/stop': { go({ chat }) { this.engine.stop(this.thread(chat).id); return { ok: true }; } },
  'POST /v1/new': { go({ project, id }, { device }) {
    if (typeof project !== 'string' || !this.store.project(project)) throw fault(404, 'That project is no longer in Duo.');
    return this.once(device, id, () => { const t = this.store.addThread(project); this.engine.emit('state'); return { chat: t.id }; });
  } },
  'POST /v1/answer': { go({ ask, id, decision, answers }, { device }) {
    if (typeof ask !== 'string' || !['allow', 'always', 'deny'].includes(decision)) throw fault(400, 'Not an answer.');
    return this.once(device, id, () => {
      const a = this.engine.asks.get(ask); if (!a) return { gone: true }; // answered on the Mac, or the chat moved on
      const k = a.ask; const out = { decision };
      if (decision === 'always' && !k.canAlways) throw fault(400, 'That cannot be allowed for the whole chat.');
      if (decision !== 'deny' && slimAsk(ask, a).tooLong) throw fault(400, 'This request is too long to check on a phone. Answer it on your Mac.');
      if (k.type === 'question') {
        if (decision === 'deny') out.message = 'The user skipped this question. Use your best judgment.';
        else {
          out.answers = {};
          for (const q of k.questions) { const l = answers && Object.hasOwn(answers, q.id) ? answers[q.id] : null; if (!Array.isArray(l) || !l.length || l.length > 20 || !l.every((x) => typeof x === 'string' && x.trim() && x.length <= 4000)) throw fault(400, 'Answer each question first.'); out.answers[q.id] = l; }
        }
      }
      if (k.type === 'plan') { if (decision === 'deny') out.message = 'Keep planning. Ask me what to change.'; else { const t = this.store.thread(a.threadId); if (t && t.mode === 'plan') { t.mode = 'edits'; this.engine.state(); } } }
      this.engine.answer(ask, out); return {};
    });
  } },
  'POST /v1/unpair': { go(_, { device }) { setTimeout(() => this.remove(device.id), 200); return { ok: true }; } },
};

module.exports = { Remote, tailscaleAddress, tailnet, slim, slimAsk, plain, PAIR_MS, ROUTES };
