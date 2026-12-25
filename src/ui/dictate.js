'use strict';
/* global $, h, call, toast, draft, thread, cur */
// The microphone button. Words land where the cursor is. Typing, switching chats or Escape ends it.
const Dictate = (() => {
  let run = null; // { id, chat, pre, post, shown, ours, state, level, ended }
  const MIC = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="5.6" y="1.4" width="4.8" height="8" rx="2.4"/><path d="M3 7.6a5 5 0 0 0 10 0M8 12.6v2"/></svg>';
  const box = () => $('textarea.say');
  const here = () => run && run.chat === cur && box();
  function put(text) {
    const b = here(); if (!b || !run.ours) return;
    const gap = run.pre && !/\s$/.test(run.pre) && text ? ' ' : ''; const after = run.post && !/^\s/.test(run.post) && text ? ' ' : '';
    b.value = run.pre + gap + text + after + run.post; run.shown = b.value; const at = (run.pre + gap + text).length; b.setSelectionRange(at, at);
    draft().text = b.value; b.scrollTop = b.scrollHeight;
  }
  function paint() { const old = $('.mic'); if (old) old.replaceWith(button()); }
  function button() {
    const s = run ? run.state : ''; const label = { '': 'Dictate', starting: 'Starting…', on: 'Listening', checking: 'Checking…' }[s];
    const el = h('button.mic', { class: s, title: s ? 'Stop dictating (Esc)' : 'Dictate (⌘⇧D)', 'aria-label': s ? 'Stop dictating' : 'Dictate', 'aria-pressed': String(!!s), disabled: s === 'checking', onclick: toggle }); const icon = h('span.micicon'); icon.innerHTML = MIC; el.append(icon, ...(s ? [label] : [])); return el;
  }
  async function start() {
    const b = box(); if (!b || !thread() || run) return;
    run = { chat: cur, pre: b.value.slice(0, b.selectionStart), post: b.value.slice(b.selectionEnd), ours: true, state: 'starting' }; run.shown = b.value; run.ended = new Promise((ok) => { run.end = ok; });
    paint(); b.focus(); const mine = run; const id = await call('dictate', 'start'); if (!id) { if (run === mine) { run = null; mine.end(); paint(); } } else mine.id = id;
  }
  function stop() { if (!run) return Promise.resolve(); if (run.state !== 'checking') call('dictate', 'stop'); return run.ended; }
  function toggle() { if (run) { stop(); box()?.focus(); } else start(); }
  function event(m) {
    if (!run || (run.id && m.id !== run.id)) return; run.id = m.id;
    if (m.type === 'ready') { run.state = 'on'; paint(); } else if (m.type === 'level') { $('.mic')?.style.setProperty('--level', m.level.toFixed(2)); } else if (m.type === 'text') put((m.final && m.partial && !/\s$/.test(m.final) && !/^\s/.test(m.partial) ? `${m.final} ${m.partial}` : m.final + m.partial).trim());
    else if (m.type === 'status') toast(m.text); else if (m.type === 'checking') { run.state = 'checking'; paint(); } else if (m.type === 'error') toast(m.message);
    else if (m.type === 'done') { const b = here(); if (m.text && b && b.value === run.shown) put(m.text); const r = run; run = null; r.end(); paint(); }
  }
  document.addEventListener('input', (e) => { if (run && e.target === box()) { run.ours = false; stop(); } }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && run) { e.stopImmediatePropagation(); e.preventDefault(); stop(); } }, true);
  return { button, event, stop, toggle, active: () => !!here(), left: () => { if (run && run.chat !== cur) { run.ours = false; stop(); } } };
})();
