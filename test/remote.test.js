'use strict';
const test = require('node:test'); const assert = require('node:assert'); const https = require('https'); const crypto = require('crypto'); const fs = require('fs'); const path = require('path');
const { make, last } = require('./setup'); const { Remote, tailnet, slimAsk, plain, slim, ROUTES } = require('../src/core/remote'); const { qr } = require('../src/core/qr');
const A = { email: 'a@example.test', used: 40, week: 10 };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const till = async (f, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`waited too long for ${f}`); await wait(15); } };

// A stand-in for the iPhone app: pins the certificate, keeps the token, follows live updates.
class Phone {
  constructor(code) { const q = new URL(code).searchParams; this.host = q.get('h'); this.port = q.get('p'); this.pin = q.get('f'); this.secret = q.get('s'); this.streams = []; }
  open(method, url, body, headers = {}) {
    return new Promise((ok, no) => {
      const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
      const r = https.request({ host: this.host, port: this.port, method, path: url, agent: false, rejectUnauthorized: false, headers: { ...(data != null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...headers } }, ok);
      r.on('socket', (s) => s.on('secureConnect', () => { if (crypto.createHash('sha256').update(s.getPeerCertificate().raw).digest('base64url') !== this.pin) r.destroy(new Error('WRONG CERTIFICATE')); }));
      r.on('error', no); r.end(data);
    });
  }
  async call(method, url, body, headers) { const r = await this.open(method, url, body, headers); let t = ''; for await (const c of r) t += c; return { status: r.statusCode, ...JSON.parse(t), raw: t }; }
  async pair(name = 'iPhone') { const r = await this.call('POST', '/v1/pair', { secret: this.secret, name }); if (r.token) this.token = r.token; return r; }
  async follow(chat, after) {
    const r = await this.open('GET', `/v1/events?${new URLSearchParams({ ...(chat ? { chat } : {}), ...(after ? { after } : {}) })}`); const s = { events: [], ended: false, cursor: after, stop: () => r.destroy() }; let buf = '';
    r.setEncoding('utf8'); r.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const e = {}; for (const l of buf.slice(0, i).split('\n')) { const m = /^(id|event|data): (.*)$/.exec(l); if (m) e[m[1]] = m[2]; } buf = buf.slice(i + 2); if (e.event) { if (e.id) s.cursor = e.id; s.events.push({ event: e.event, id: e.id, data: JSON.parse(e.data) }); } } });
    r.on('error', () => {}); r.on('close', () => { s.ended = true; }); s.last = (n) => s.events.filter((e) => e.event === n).pop()?.data; s.all = (n) => s.events.filter((e) => e.event === n).map((e) => e.data); s.status = r.statusCode;
    if (s.status === 200) await till(() => s.last('ready')); return s;
  }
}
const rig = async (specs = [['claude', A]]) => {
  const x = await make(specs); const clock = { skew: 0 };
  const remote = new Remote(x.store, x.engine, { address: () => '127.0.0.1', loopback: true, now: () => Date.now() + clock.skew, name: 'Test Mac' });
  await remote.set(true); assert.equal(remote.problem, '');
  const code = () => { remote.pair(); return remote.state().pairing.code; };
  const paired = async (n) => { const p = new Phone(code()); assert.equal((await p.pair(n)).status, 200); return p; };
  return { ...x, remote, clock, code, paired, close: async () => { await remote.close(); x.close(); } };
};
const id = () => crypto.randomUUID();

test('phone remote', { concurrency: 6 }, async (t) => {
  const it = (name, fn, specs) => t.test(name, async () => { const x = await rig(specs); try { await fn(x); } finally { await x.close(); } });
  await Promise.all([
    it('pairs once, keeps only a hash of the token, and a used code is worthless', async ({ remote, code, store }) => {
      const c = code(); const p = new Phone(c); const r = await p.pair('Test iPhone'); assert.equal(r.status, 200); assert.equal(r.mac, 'Test Mac');
      assert.equal((await new Phone(c).pair()).status, 403);
      const disk = fs.readFileSync(path.join(store.root, 'remote/remote.json'), 'utf8'); assert.ok(!disk.includes(p.token.split('.')[1])); assert.ok(!disk.includes(p.secret));
      for (const f of ['remote.json', 'key.pem']) assert.equal(fs.statSync(path.join(store.root, 'remote', f)).mode & 0o77, 0);
      assert.equal(remote.state().devices[0].name, 'Test iPhone'); assert.equal(remote.state().devices[0].seenAt, null); (await p.follow()).stop(); assert.ok(remote.state().devices[0].seenAt);
    }),
    it('an expired code is refused', async ({ code, clock }) => { const p = new Phone(code()); clock.skew = 2 * 60 * 1000 + 1; assert.equal((await p.pair()).status, 403); assert.equal(p.token, undefined); }),
    it('five wrong secrets cancel the code on screen', async ({ code, remote }) => {
      const p = new Phone(code()); const good = p.secret; p.secret = 'x'; for (let i = 0; i < 5; i += 1) assert.equal((await p.pair()).status, 403);
      assert.equal(remote.state().pairing, null); p.secret = good; assert.equal((await p.pair()).status, 403);
    }),
    it('wrong tokens get nothing, and too many lock the address out for a while', async ({ paired, clock, thread }) => {
      const p = await paired(); const real = p.token; const [dev] = real.split('.');
      for (const bad of ['', 'x.y', `${dev}.${'A'.repeat(43)}`, `${crypto.randomUUID()}.${real.split('.')[1]}`]) { p.token = bad; const r = await p.call('GET', `/v1/chat?id=${thread.id}`); assert.equal(r.status, 401); assert.equal(r.entries, undefined); }
      p.token = 'x.y'; for (let i = 0; i < 6; i += 1) assert.equal((await p.call('POST', '/v1/send', {})).status, 401);
      p.token = real; assert.equal((await p.call('GET', `/v1/chat?id=${thread.id}`)).status, 429);
      clock.skew = 5 * 60 * 1000 + 1; assert.equal((await p.call('GET', `/v1/chat?id=${thread.id}`)).status, 200);
    }),
    it('a removed phone is cut off at once and the others are not', async ({ paired, remote, thread }) => {
      const p = await paired('One'); const q = await paired('Two'); const s = await p.follow(thread.id); const u = await q.follow(thread.id);
      remote.remove(remote.state().devices.find((d) => d.name === 'One').id); await till(() => s.ended, 500);
      assert.equal((await p.call('GET', `/v1/chat?id=${thread.id}`)).status, 401); assert.equal(u.ended, false); assert.equal((await q.call('GET', `/v1/chat?id=${thread.id}`)).status, 200); u.stop();
    }),
    it('a phone can remove itself', async ({ paired, remote }) => { const p = await paired(); assert.equal((await p.call('POST', '/v1/unpair', {})).status, 200); await till(() => !remote.data.devices.length); assert.equal((await p.call('POST', '/v1/unpair', {})).status, 401); }),
    it('another certificate is refused before anything is said', async ({ code, remote }) => { const p = new Phone(code()); p.pin = crypto.randomBytes(32).toString('base64url'); await assert.rejects(p.pair(), /WRONG CERTIFICATE/); assert.ok(remote.state().pairing); }),
    it('only the listed actions exist, with size and type limits', async ({ paired, thread, engine }) => {
      const p = await paired();
      for (const [m, u] of [['GET', '/v1/state'], ['POST', '/v1/setAccount'], ['GET', '/v1/files'], ['GET', '/'], ['GET', '/v1/../../etc/passwd'], ['DELETE', '/v1/chat'], ['GET', '/constructor']]) assert.equal((await p.call(m, u)).status, 404);
      assert.equal((await p.call('POST', '/v1/send', { chat: thread.id, id: id(), text: 'x'.repeat(32001) })).status, 413);
      const big = await p.call('POST', '/v1/send', { chat: thread.id, id: id(), text: 'x'.repeat(200000) }).catch((e) => ({ status: e.code })); assert.ok([413, 'EPIPE', 'ECONNRESET'].includes(big.status), String(big.status));
      assert.equal((await p.call('POST', '/v1/send', { chat: thread.id, id: id(), text: 'hi' }, { 'content-type': 'text/plain' })).status, 415);
      assert.equal((await p.call('POST', '/v1/send', '[1]')).status, 400); assert.equal((await p.call('POST', '/v1/send', { chat: thread.id, text: 'no id' })).status, 400);
      assert.equal((await p.call('GET', '/v1/chat?id=../duo')).status, 404); assert.equal((await p.call('POST', '/v1/new', { project: '/etc', id: id() })).status, 404);
      assert.equal(engine.running.size, 0); assert.equal(Object.keys(ROUTES).length, 8);
    }),
    it('shows projects, chats and usage without emails, folders or sign-in details', async ({ paired, thread, project, say, store, root }) => {
      store.data.accounts[0].name = 'someone@example.test'; const p = await paired(); const s = await p.follow(thread.id); const about = s.last('about');
      assert.deepEqual(about.projects, [{ id: project.id, name: 'proj' }]); assert.equal(about.accounts[0].windows[0].used, 40); assert.equal(about.combined.five_hour.used, 40); assert.equal(s.last('chats').chats[0].title, 'New chat');
      assert.doesNotMatch(JSON.stringify(s.events), /example\.test/); assert.ok(!JSON.stringify(s.events).includes(root)); assert.doesNotMatch(JSON.stringify(s.events), /"(email|dir|path|legs)"/);
      await say('hello'); await till(() => s.events.some((e) => e.event === 'chats' && e.data.chats.some((c) => c.title === 'hello' && !c.working))); s.stop();
    }),
    it('sends live, and repeating a send does nothing twice, even after a restart', async ({ paired, thread, store, engine, remote, list }) => {
      const p = await paired(); const s = await p.follow(thread.id, (await p.call('GET', `/v1/chat?id=${thread.id}`)).cursor); const m = { chat: thread.id, id: id(), text: 'hello from the phone' };
      const [a, b] = await Promise.all([p.call('POST', '/v1/send', m), p.call('POST', '/v1/send', m)]); assert.deepEqual([a.status, b.status], [200, 200]); assert.equal([a, b].filter((r) => r.again).length, 1);
      await till(() => s.last('finished')); assert.deepEqual(s.all('entry').map((e) => e.type), ['user', 'assistant']); assert.equal(s.all('delta').map((d) => d.text).join(''), s.all('entry')[1].text); s.stop();
      await remote.close(); const two = new Remote(store, engine, { address: () => '127.0.0.1', loopback: true }); await two.start();
      try { assert.equal((await p.call('POST', '/v1/send', m)).again, true); await wait(50); assert.equal(list[0].prompts().length, 1); } finally { await two.close(); }
    }),
    it('after a drop it catches up exactly: nothing missing, nothing twice', async ({ paired, thread, engine, store }) => {
      const p = await paired(); const s = await p.follow(thread.id, (await p.call('GET', `/v1/chat?id=${thread.id}`)).cursor);
      await p.call('POST', '/v1/send', { chat: thread.id, id: id(), text: 'long story' }); await till(() => s.all('delta').length > 2); s.stop(); const seen = s.all('delta');
      await wait(700); const u = await p.follow(thread.id, s.cursor); await till(() => u.all('delta').length > 3);
      await p.call('POST', '/v1/stop', { chat: thread.id }); await till(() => u.last('finished')); assert.equal(u.last('reload'), undefined);
      let text = ''; for (const d of [...seen, ...u.all('delta')]) { assert.equal(d.at, text.length); text += d.text; }
      assert.equal(last(store.getEntries(thread.id), 'assistant').text, text); assert.equal(s.all('entry').filter((e) => e.type === 'user').length + u.all('entry').filter((e) => e.type === 'user').length, 1); u.stop();
      assert.equal(engine.running.size, 0);
    }, [['claude', { ...A, long: 1 }]]),
    it('opening a chat mid-reply shows the words so far and carries on from there', async ({ paired, thread, engine }) => {
      const p = await paired(); engine.send(thread.id, 'long story'); const c = await till(async () => { const r = await p.call('GET', `/v1/chat?id=${thread.id}`); return r.partial.length && r; }); assert.match(c.partial[0].text, /^Part 1/); assert.equal(c.live.working, true);
      const s = await p.follow(thread.id, c.cursor); await till(() => s.last('delta')); assert.equal(s.all('delta')[0].at, c.partial[0].text.length); await p.call('POST', '/v1/stop', { chat: thread.id }); await till(() => s.last('finished')); s.stop();
    }, [['claude', { ...A, long: 1 }]]),
    it('away for too long, or Duo restarted: told to load the chat again', async ({ paired, thread }) => { const p = await paired(); for (const c of ['', 'old.3', 'x']) { const s = await p.follow(thread.id, c); assert.ok(s.last('reload')); s.stop(); } }),
    it('queued messages show, and come back when the chat is stopped', async ({ paired, thread }) => {
      const p = await paired(); const s = await p.follow(thread.id); const say = (text) => p.call('POST', '/v1/send', { chat: thread.id, id: id(), text });
      await say('long story'); await say('and then?'); await till(() => s.last('live').queue[0] === 'and then?'); await p.call('POST', '/v1/stop', { chat: thread.id }); await till(() => s.last('unsent')); assert.equal(s.last('unsent').text, 'and then?'); s.stop();
    }, [['claude', { ...A, long: 1 }]]),
    it('answers permission requests, once', async ({ paired, thread, list, engine }) => {
      const p = await paired(); const s = await p.follow(thread.id);
      for (const [decision, behavior] of [['allow', 'allow'], ['deny', 'deny'], ['always', 'allow']]) {
        await p.call('POST', '/v1/send', { chat: thread.id, id: id(), text: 'need permission' }); const ask = await till(() => s.last('live').asks[0]);
        assert.equal(ask.type, 'permission'); assert.equal(ask.title, 'ls'); assert.ok(s.events.some((e) => e.event === 'chats' && e.data.chats.some((c) => c.asks === 1)));
        const a = { ask: ask.id, id: id(), decision }; assert.equal((await p.call('POST', '/v1/answer', a)).ok, true); assert.equal((await p.call('POST', '/v1/answer', a)).gone, undefined); assert.equal((await p.call('POST', '/v1/answer', { ...a, id: id() })).gone, true);
        await till(() => !engine.running.size && !s.last('live').asks.length); assert.equal(list[0].log().filter((x) => x.answer).pop().answer.behavior, behavior);
      }
      assert.equal(list[0].log().filter((x) => x.answer).length, 3); s.stop();
    }),
    it('answers questions, and refuses half an answer', async ({ paired, thread, store, engine }) => {
      const p = await paired(); const s = await p.follow(thread.id); await p.call('POST', '/v1/send', { chat: thread.id, id: id(), text: 'question time' }); const ask = await till(() => s.last('live').asks[0]);
      assert.equal(ask.questions[0].options[1].label, 'B'); for (const answers of [undefined, {}, { 'Which?': 'B' }, { 'Which?': [] }]) assert.equal((await p.call('POST', '/v1/answer', { ask: ask.id, id: id(), decision: 'allow', answers })).status, 400);
      assert.equal((await p.call('POST', '/v1/answer', { ask: ask.id, id: id(), decision: 'always' })).status, 400);
      await p.call('POST', '/v1/answer', { ask: ask.id, id: id(), decision: 'allow', answers: { 'Which?': ['B'] } }); await till(() => !engine.running.size); assert.match(last(store.getEntries(thread.id), 'assistant').text, /"Which\?":"B"/); s.stop();
    }),
    it('starts one chat in an existing project, never with full access', async ({ paired, project, store }) => { const p = await paired(); const n = { project: project.id, id: id(), mode: 'full' }; const a = await p.call('POST', '/v1/new', n); const b = await p.call('POST', '/v1/new', n); assert.equal(a.chat, b.chat); assert.equal(store.data.threads.length, 2); assert.equal(store.thread(a.chat).mode, 'edits'); }),
    it('off means closed, and it never listens anywhere but Tailscale', async ({ remote, paired, thread }) => {
      const p = await paired(); assert.equal(remote.server.address().address, '127.0.0.1'); await remote.set(false); await assert.rejects(p.call('GET', `/v1/chat?id=${thread.id}`), /ECONNREFUSED/);
      for (const bad of ['0.0.0.0', '192.168.1.5', '::']) { remote.address = () => bad; await remote.set(true); assert.equal(remote.server, null); assert.match(remote.problem, /not a Tailscale/); }
      remote.address = () => null; await remote.set(true); assert.match(remote.problem, /Tailscale is not connected/);
    }),
  ]);
});

test('a new Duo has the remote off', async () => { const x = await make([]); try { const r = new Remote(x.store, x.engine); assert.equal(r.enabled, false); r.on('changed', () => {}); assert.equal(r.server, undefined); assert.ok(!fs.existsSync(r.dir)); assert.throws(() => r.pair(), /Turn on/); } finally { x.close(); } });
test('what counts as a Tailscale address', () => { for (const a of ['100.64.0.1', '100.127.255.255', '::ffff:100.100.1.1']) assert.ok(tailnet(a)); for (const a of ['100.63.0.1', '100.128.0.1', '10.0.0.1', '0.0.0.0', '', undefined]) assert.ok(!tailnet(a)); });
test('a request too long to read, or with hidden characters, is not waved through', () => {
  const p = (x) => slimAsk('1', { ask: { type: 'permission', name: 'Bash', title: 'ls', detail: '', diff: null, canAlways: true, ...x } });
  assert.equal(p({}).tooLong, false); assert.equal(p({ title: `ls ${'a'.repeat(30001)}; rm x` }).tooLong, true); assert.equal(p({ detail: '{\n[… 9 more characters not shown …]' }).tooLong, true);
  assert.equal(plain('a\u202Eb\u200Bc\r\nd\te'), 'a⟨U+202E⟩b⟨U+200B⟩c⟨U+000D⟩\nd\te');
});
test('a phone gets picture counts and file names, not places', () => { assert.equal(slim({ type: 'tool', title: 'x', media: [{ path: '/a/b.png' }], paths: ['/a'] }).pictures, 1); assert.deepEqual(slim({ type: 'user', text: 'x', files: [{ path: '/Users/me/secret/a.txt' }] }).files, ['a.txt']); });
// Known answer: this exact pattern was read back by Apple's Vision barcode reader.
test('the QR code is drawn the same as when it was checked', () => { const q = qr.path('duo://pair?v=1&h=100.64.0.1&p=47615'); assert.equal(q.size, 29); assert.equal(crypto.createHash('sha256').update(q.d).digest('hex').slice(0, 16), 'e9e06f490dde0d66'); });
