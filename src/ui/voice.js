'use strict';
/* global $, h, call, toast, thread, cur, menu, Dictate, S */
// The voice screen: takes the composer's place while you talk with the chat.
const Talk = (() => {
  let v = null; // latest event from the app: { threadId, state, text, saying, muted }
  let prefs = null;
  const WAVE = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M2 6.6v2.8M5 4v8M8 1.8v12.4M11 4v8M14 6.6v2.8"/></svg>';
  const here = () => !!v && v.threadId === cur;
  const LABEL = { starting: 'Starting…', listening: 'Listening', working: 'Working', speaking: 'Speaking', asking: 'Yes or no?' };
  function label() { if (v.muted && v.state !== 'speaking') return 'Microphone off'; const a = S.asks.find((x) => x.threadId === cur); if (v.state === 'asking' && a) return a.ask.type === 'question' ? 'Your answer?' : LABEL.asking; return LABEL[v.state]; }
  function button() { const b = h('button.mic', { title: 'Voice mode (⌘⇧V)', 'aria-label': 'Voice mode', onclick: start }); const i = h('span.micicon'); i.innerHTML = WAVE; b.append(i); return b; }
  async function start() { if (v || !thread()) return; await Dictate.stop(); await call('voice', 'start', cur); }
  const stop = () => call('voice', 'stop');
  async function options(at) {
    prefs = await call('voice', 'options'); if (!prefs) return; const set = (p) => call('voice', 'set', p);
    menu(at, [...(prefs.speakers.length ? [{ head: 'Voice' }, ...prefs.speakers.map(([id, name]) => ({ name, on: id === prefs.speaker, go: () => set({ speaker: id }) }))] : []), { head: 'Speed' }, ...[[0.9, 'Slower'], [1, 'Normal'], [1.2, 'Faster'], [1.4, 'Fastest']].map(([rate, name]) => ({ name, on: rate === prefs.rate, go: () => set({ rate }) }))]);
  }
  function bar() {
    return h('div.talk', { class: v.muted ? 'muted' : '', 'data-state': v.state }, h('div.orb', { 'aria-hidden': 'true' }, h('i')),
      h('div.words', {}, h('b', { role: 'status' }, label()), h('span', {}, v.state === 'speaking' ? v.saying : v.text || (v.state === 'listening' ? 'Say what you need. Say “stop voice mode” to end.' : v.state === 'working' ? 'You can add something, or say “stop”.' : ''))),
      h('div.row', {}, v.state === 'speaking' ? h('button.line', { onclick: () => call('voice', 'hush') }, 'Skip') : null, h('button.line', { 'aria-pressed': String(!!v.muted), onclick: () => call('voice', 'mute', !v.muted) }, v.muted ? 'Unmute' : 'Mute'), h('button.line', { onclick: (e) => options(e.currentTarget) }, 'Voice'), h('button.primary', { onclick: stop }, 'End')));
  }
  function draw() {
    const box = $('.composer'); if (!box) return; const old = $('.talk'); box.hidden = here();
    if (!here()) { old?.remove(); return; } const el = bar();
    if (!old) { box.after(el); return; }
    // Keep the disc and the buttons in place while the words change, so nothing flickers or loses focus.
    const [, words, row] = el.children; old.className = el.className; old.dataset.state = el.dataset.state; old.children[1].replaceWith(words);
    if (old.children[2].textContent !== row.textContent) old.children[2].replaceWith(row);
  }
  function event(m) {
    if (m.error) { toast(m.error); return; }
    if (m.level != null) { $('.orb')?.style.setProperty('--level', m.level.toFixed(2)); return; }
    if (m.state === 'off') { v = null; draw(); $('textarea.say')?.focus(); return; }
    v = m; draw();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && here() && v.state === 'speaking' && $('#pop').hidden) { e.stopImmediatePropagation(); e.preventDefault(); call('voice', 'hush'); } }, true);
  return { button, event, draw, active: () => !!v, toggle: () => (v ? stop() : start()), left: () => { if (v && v.threadId !== cur) stop(); } };
})();
