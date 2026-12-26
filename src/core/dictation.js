'use strict';
// Speech to text on this Mac. Apple's recognition shows words live; Whisper or Parakeet, when set up,
// then corrects the whole passage. No sound leaves the Mac, and the recording is deleted at once.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { newId } = require('./store');

const MODELS = { whisper: 'Whisper', parakeet: 'Parakeet' }; // the first one that is set up is used unless the user chose
const WARM_MS = 5 * 60 * 1000;
const WORDS = ['Claude', 'Claude Code', 'Opus', 'Sonnet', 'Haiku', 'Fable', 'ChatGPT', 'Codex', 'Astra', 'Qwen', 'Gemma', 'Ollama', 'LM Studio', 'Duo', 'GitHub', 'npm', 'JSON', 'API', 'refactor', 'commit', 'pull request'];

class Dictation extends EventEmitter {
  // choice() gives the model the user picked, or ''.
  constructor(root, choice = () => '') {
    super();
    this.root = root;
    this.dir = path.join(root, 'dictation');
    fs.rmSync(this.dir, { recursive: true, force: true }); // left over from a crash
    this.native = [path.join(__dirname, '../../../../MacOS/dictate'), path.join(__dirname, '../../native/build/dictate')].find((f) => fs.existsSync(f));
    Object.assign(this, { choice, up: {}, cool: {}, retry: {} });
    this.pythons = { whisper: process.env.DUO_WHISPER || path.join(root, 'whisper/bin/python'), parakeet: process.env.DUO_PARAKEET || path.join(root, 'parakeet/bin/python') };
    this.scripts = Object.fromEntries(Object.keys(MODELS).map((k) => [k, [path.join(__dirname, `${k}.py`), path.join(__dirname, `../../native/${k}.py`)].find((f) => fs.existsSync(f))]));
    this.python = this.pythons.parakeet; // Duo's voice shares it
  }

  words(more = []) { return [...new Set([...WORDS, ...more])].join('\n'); }
  // The microphones on this Mac: { default: name, list: [{ id, name }] }
  inputs() {
    return new Promise((ok) => { if (!this.native) { ok({ default: '', list: [] }); return; } execFile(this.native, ['--inputs'], { timeout: 8000 }, (e, out) => { try { ok(JSON.parse(out)); } catch { ok({ default: '', list: [] }); } }); });
  }
  start(words = [], mic = null) {
    if (!this.native) throw new Error('Dictation is missing from this copy of Duo.');
    if (this.now) throw new Error('Dictation is already on.');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const id = newId();
    const file = path.join(this.dir, `${id}.caf`);
    const args = ['--save', file];
    if (mic) args.push('--input', mic.id, '--input-name', mic.name);
    if (process.env.DUO_DICTATE_FILE) args.push('--file', process.env.DUO_DICTATE_FILE);
    const proc = spawn(this.native, args, { env: { ...process.env, DUO_WORDS: this.words(words) }, stdio: ['pipe', 'pipe', 'ignore'] });
    const run = { id, file, proc, finals: '', failed: false, model: this.best() };
    this.now = run;
    this.warm(run.model);
    proc.stdin.on('error', () => {});
    readline.createInterface({ input: proc.stdout }).on('line', (l) => {
      let m;
      try { m = JSON.parse(l); } catch { return; }
      if (m.type === 'final') { run.finals = join(run.finals, m.text); this.emit('event', { id, type: 'text', final: run.finals, partial: '' }); } else if (m.type === 'partial') this.emit('event', { id, type: 'text', final: run.finals, partial: m.text });
      else if (m.type === 'error') { run.failed = true; this.emit('event', { id, type: 'error', code: m.code, message: m.message }); } else if (m.type !== 'done') this.emit('event', { id, ...m });
    });
    proc.on('error', (e) => { run.failed = true; this.emit('event', { id, type: 'error', message: e.message }); });
    proc.on('close', async () => {
      if (this.now === run) this.now = null;
      let text = run.finals.trim();
      if (text && !run.failed && !run.dropped) {
        this.emit('event', { id, type: 'checking' });
        text = await this.improve(file, words, run.model).catch(() => '') || text;
      }
      fs.rmSync(file, { force: true });
      this.emit('event', { id, type: 'done', text });
    });
    return id;
  }
  stop() { if (this.now) this.now.proc.stdin.end(); }
  cancel() { if (this.now) { this.now.dropped = true; this.now.proc.kill(); } }

  // The models that can correct a passage and are set up here. Whisper is told which names to expect; Parakeet is quicker.
  models() { return Object.keys(MODELS).filter((k) => fs.existsSync(this.pythons[k]) && this.scripts[k]); }
  best() { const have = this.models(); return have.includes(this.choice()) ? this.choice() : have[0]; }
  // Loads the model while the user is still talking, so the wait at the end is short.
  warm(kind = this.best()) {
    if (!kind || !this.models().includes(kind)) return;
    clearTimeout(this.cool[kind]);
    if (this.up[kind] || Date.now() < (this.retry[kind] || 0)) return;
    const proc = spawn(this.pythons[kind], ['-I', this.scripts[kind]], { stdio: ['pipe', 'pipe', 'ignore'] });
    const m = { proc, waiting: [], up: false };
    this.up[kind] = m;
    m.ready = new Promise((ok, no) => { m.waiting.push({ ok, no }); });
    m.ready.then(() => { m.up = true; }, () => {});
    proc.stdin.on('error', () => {});
    readline.createInterface({ input: proc.stdout }).on('line', (l) => { const w = m.waiting.shift(); if (w) w.ok(JSON.parse(l)); });
    const end = () => { if (this.up[kind] === m) { this.up[kind] = null; if (!m.up) this.retry[kind] = Date.now() + 60000; } // not set up properly: do not start it over and over
      for (const w of m.waiting.splice(0)) w.no(new Error(`${MODELS[kind]} stopped.`)); };
    proc.on('error', end); proc.on('close', end);
  }
  async improve(file, words = [], kind = this.best()) {
    const m = kind && this.up[kind];
    if (!m) return '';
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => { m.proc.kill(); no(new Error(`${MODELS[kind]} took too long.`)); }, 30000); });
    try {
      return await Promise.race([late, (async () => {
        await m.ready;
        const answer = new Promise((ok, no) => { m.waiting.push({ ok, no }); });
        m.proc.stdin.write(`${JSON.stringify({ file, words: this.words(words).split('\n'), language: Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0] })}\n`);
        const r = await answer; if (r.error) throw new Error(r.error); return r.text || '';
      })()]);
    } finally {
      clearTimeout(timer); clearTimeout(this.cool[kind]);
      this.cool[kind] = setTimeout(() => { if (this.up[kind] === m) m.proc.kill(); }, WARM_MS);
      this.cool[kind].unref();
    }
  }
  close() { this.cancel(); for (const t of Object.values(this.cool)) clearTimeout(t); for (const m of Object.values(this.up)) if (m) m.proc.kill(); }
}
const join = (a, b) => (a && !/\s$/.test(a) && !/^\s/.test(b) ? `${a} ${b}` : a + b);

module.exports = { Dictation, MODELS };
