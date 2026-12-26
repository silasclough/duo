'use strict';
// Hands-free conversation with one chat: hears a sentence, sends it, reads the reply aloud, listens again.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { Reader, plain, askLine, askAnswer } = require('./spoken');
const { newId } = require('./store');

const QUICK = 'parakeet'; // a conversation cannot wait for the slower Whisper
const SPEAKERS = [['af_heart', 'Heart'], ['af_bella', 'Bella'], ['am_michael', 'Michael'], ['am_fenrir', 'Fenrir'], ['bf_emma', 'Emma (British)'], ['bm_george', 'George (British)']];

class Voice extends EventEmitter {
  constructor(store, engine, dictation) {
    super();
    Object.assign(this, { store, engine, dictation });
    this.kokoro = process.env.DUO_KOKORO || path.join(store.root, 'kokoro');
    this.script = [path.join(__dirname, 'speak.py'), path.join(__dirname, '../../native/speak.py')].find((f) => fs.existsSync(f));
    engine.on('delta', (m) => this.live && m.threadId === this.live.threadId && m.kind === 'assistant' && this.reader(m.id).push(m.text));
    engine.on('entry', (m) => this.live && m.threadId === this.live.threadId && this.entry(m.entry));
    engine.on('ask', (m) => this.live && m.threadId === this.live.threadId && this.asked(m));
    engine.on('ask-gone', (m) => { if (this.live && this.live.ask && this.live.ask.id === m.id) { this.live.ask = null; this.show(); } });
    engine.on('finished', (m) => { if (this.live && m.threadId === this.live.threadId) this.finished(); });
  }
  speakers() { return fs.existsSync(path.join(this.kokoro, 'voices-v1.0.bin')) && fs.existsSync(this.dictation.python) && this.script ? SPEAKERS : []; }
  get prefs() { return { speaker: 'af_heart', rate: 1, ...this.store.data.settings.voice }; }

  start(threadId) {
    if (this.live) throw new Error('Voice mode is already on.');
    if (this.dictation.now) this.dictation.cancel();
    if (!this.dictation.native) throw new Error('Voice mode is missing from this copy of Duo.');
    const dir = path.join(this.store.root, 'voice');
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const args = ['--voice-mode', dir, '--rate', String(this.prefs.rate)];
    if (process.env.DUO_VOICE_TEST) args.push('--test');
    const proc = spawn(this.dictation.native, args, { env: { ...process.env, DUO_WORDS: this.dictation.words(this.store.data.projects.map((p) => p.name)) }, stdio: ['pipe', 'pipe', 'ignore'] });
    const on = { threadId, dir, proc, state: 'starting', text: '', readers: new Map(), known: new Set(this.store.getEntries(threadId).map((e) => e.id)), making: new Map(), n: 0, gen: 0, talking: false, cut: false, hushed: new Set(), ask: null, muted: false };
    this.live = on;
    this.dictation.warm(QUICK);
    if (this.speakers().length) this.mouth(on);
    proc.stdin.on('error', () => {});
    readline.createInterface({ input: proc.stdout }).on('line', (l) => { let m; try { m = JSON.parse(l); } catch { return; } if (this.live === on) this.helper(m); });
    const over = () => { if (this.live === on) this.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
    proc.on('error', over); proc.on('close', over);
    this.show();
  }
  stop() {
    const on = this.live;
    if (!on) return;
    this.live = null;
    clearTimeout(on.wait);
    on.proc.stdin.end(); setTimeout(() => on.proc.kill(), 1500).unref();
    if (on.mouth) on.mouth.kill();
    this.emit('event', { state: 'off', threadId: on.threadId });
  }
  mute(yes) { if (this.live) { this.live.muted = !!yes; this.live.text = ''; this.tell({ cmd: 'mute', on: !!yes }); this.show(); } }
  hush() { if (this.live) { this.quiet(); this.show(); } }
  setPrefs(p) { this.store.data.settings.voice = { ...this.prefs, ...p }; this.store.save(); if (this.live) this.tell({ cmd: 'voice', rate: this.prefs.rate }); }
  tell(m) { this.live.proc.stdin.write(`${JSON.stringify(m)}\n`); }

  // ---- state shown in the window ----
  show(extra) {
    const on = this.live;
    if (!on) return;
    const busy = on.talking || on.making.size;
    on.state = !on.ready ? 'starting' : busy ? 'speaking' : on.ask ? 'asking' : this.engine.running.has(on.threadId) ? 'working' : 'listening';
    this.emit('event', { threadId: on.threadId, state: on.state, text: on.text, saying: on.saying || '', muted: on.muted, ...extra });
  }
  helper(m) {
    const { live: on } = this;
    if (m.type === 'level') { this.emit('event', { threadId: on.threadId, level: m.level, way: m.way }); return; }
    if (m.type === 'ready') on.ready = true;
    else if (m.type === 'partial') { on.text = m.text; if (!m.text) on.cut = false; this.dictation.warm(QUICK); } else if (m.type === 'speaking') on.talking = true;
    else if (m.type === 'saying') on.saying = m.text; else if (m.type === 'spoken') { on.talking = false; on.saying = ''; } else if (m.type === 'interrupted') { on.cut = this.engine.running.has(on.threadId); this.quiet(); } else if (m.type === 'utterance') { this.said(m).catch((e) => this.emit('event', { threadId: on.threadId, error: e.message })); return; } else if (m.type === 'error') { this.emit('event', { threadId: on.threadId, error: m.message }); this.stop(); return; }
    this.show();
  }

  // ---- what the user said ----
  async said({ text, file }) {
    const { live: on } = this;
    const better = await this.dictation.improve(file, [], QUICK).catch(() => '');
    fs.rmSync(file, { force: true });
    if (this.live !== on) return;
    const t = better || text; const p = plain(t);
    on.text = '';
    if (!p) { on.cut = false; this.show(); return; }
    if (/^(stop|end|exit|quit|close|turn off|leave) (the )?voice( mode)?$/.test(p)) { this.stop(); return; }
    this.emit('heard', t);
    if (on.ask) { this.reply(t); return; }
    if (this.engine.running.has(on.threadId)) {
      const redirect = on.cut; on.cut = false;
      if (/^(please )?(stop|cancel|never ?mind|wait|pause|quiet|be quiet)( it| that| please)?$/.test(p)) { this.engine.stop(on.threadId); return; }
      // Talking over a reply replaces it. Talking while it works quietly adds to the queue.
      if (redirect) { on.next = t; this.engine.stop(on.threadId); return; }
    }
    if (/^(stop|quiet|be quiet|wait|pause)$/.test(p)) { this.show(); return; }
    this.engine.send(on.threadId, t, [], { voice: true });
    this.show();
  }
  reply(t) {
    const { live: on } = this; const { id, ask, voice } = on.ask;
    if (!voice) { this.speak('That one needs a click on the screen.'); return; }
    const a = askAnswer(ask, t);
    if (!a) { this.speak('Sorry, was that a yes or a no?'); return; }
    if (ask.type === 'plan' && a.decision === 'allow') { this.store.thread(on.threadId).mode = 'edits'; this.store.save(); }
    on.ask = null;
    this.engine.answer(id, a);
    this.show();
  }

  // ---- what Duo says ----
  asked({ id, ask }) { const l = askLine(ask); this.live.ask = { id, ask, voice: l.voice }; clearTimeout(this.live.wait); this.speak(l.text); }
  reader(id) {
    const { live: on } = this;
    // The rest of a reply that was cut short stays quiet, and so does anything new until what the user is saying has been dealt with.
    if (on.cut || on.next) on.hushed.add(id);
    if (!on.readers.has(id)) { const gen = on.hushed.has(id) ? -1 : on.gen; on.readers.set(id, new Reader((t) => { if (this.live === on && gen === on.gen) this.speak(t); })); }
    return on.readers.get(id);
  }
  entry(e) {
    const { live: on } = this;
    if (on.known.has(e.id)) return;
    on.known.add(e.id);
    if (e.type === 'user') {
      on.gen += 1; on.readers.clear(); on.hushed.clear(); clearTimeout(on.wait);
      on.wait = setTimeout(() => { if (this.live === on && on.state === 'working') this.speak('Working on it.'); }, 7000);
    } else if (e.type === 'assistant') { const r = this.reader(e.streamId || e.id); r.end(e.text); } else if (e.type === 'switch') this.speak(e.why === 'limit' ? `${e.from} ran out. Now on ${e.to}.` : `Now on ${e.to}.`);
    else if (e.type === 'error') this.speak(`There was a problem. ${e.text.split(/(?<=[.!?])\s/).slice(0, 2).join(' ')}`);
    this.show();
  }
  finished() {
    const { live: on } = this;
    clearTimeout(on.wait); on.cut = false;
    if (on.next) { const t = on.next; on.next = null; setImmediate(() => { if (this.live === on) this.engine.send(on.threadId, t, [], { voice: true }); }); }
    this.show();
  }
  speak(text) {
    const { live: on } = this;
    clearTimeout(on.wait);
    const id = (on.n += 1);
    if (!on.mouth) { this.tell({ cmd: 'say', id, text }); on.talking = true; this.show(); return; }
    on.making.set(id, text);
    const { speaker, rate } = this.prefs;
    on.mouth.stdin.write(`${JSON.stringify({ id, text, voice: SPEAKERS.some((s) => s[0] === speaker) ? speaker : 'af_heart', speed: rate, file: path.join(on.dir, `${newId()}.wav`) })}\n`);
    this.show();
  }
  // The Kokoro voice. If it is missing or fails, the helper falls back to the Mac's own voice.
  mouth(on) {
    const p = spawn(this.dictation.python, ['-I', this.script, this.kokoro], { stdio: ['pipe', 'pipe', 'ignore'] });
    on.mouth = p;
    p.stdin.on('error', () => {});
    readline.createInterface({ input: p.stdout }).on('line', (l) => {
      const m = JSON.parse(l);
      if (this.live !== on || m.ready) return;
      const text = on.making.get(m.id);
      if (text == null) { if (m.file) fs.rmSync(m.file, { force: true }); return; } // interrupted meanwhile
      on.making.delete(m.id); on.talking = true;
      this.tell({ cmd: 'say', id: m.id, text, file: m.file });
    });
    const gone = () => { if (on.mouth !== p) return; on.mouth = null; if (this.live === on) for (const [id, text] of on.making) this.tell({ cmd: 'say', id, text }); on.making.clear(); };
    p.on('error', gone); p.on('close', gone);
  }
  quiet() { const { live: on } = this; for (const id of on.readers.keys()) on.hushed.add(id); on.gen += 1; on.readers.clear(); on.making.clear(); on.talking = false; on.saying = ''; this.tell({ cmd: 'hush' }); }
  close() { this.stop(); }
}

module.exports = { Voice, SPEAKERS };
