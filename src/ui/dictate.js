'use strict';
/* global S, menu, $, h, call, toast, draft, thread, cur, Sounds */
// The microphone button. Words land where the cursor is. Typing, switching chats or Escape ends it.
const Dictate = (() => {
  let run = null; // { id, chat, pre, post, shown, ours, state, level, ended }
  const MIC = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="5.6" y="1.4" width="4.8" height="8" rx="2.4"/><path d="M3 7.6a5 5 0 0 0 10 0M8 12.6v2"/></svg>';
  const box = () => $('textarea.say');
  // The waveform: one bar per 25 ms, newest on the right. A flat line means nothing is being heard.
  const Wave = (() => {
    let bars = []; let wait = []; let timer = null; let heard = 0;
    const el = () => $('.wave');
    function draw() {
      const w = el(); if (!w) return; const c = w.firstChild; const r = devicePixelRatio || 1; const W = c.clientWidth; const H = c.clientHeight; if (!W) return;
      if (c.width !== Math.round(W * r)) { c.width = Math.round(W * r); c.height = Math.round(H * r); }
      const x = c.getContext('2d'); x.setTransform(r, 0, 0, r, 0, 0); x.clearRect(0, 0, W, H); x.fillStyle = getComputedStyle(w).color; const n = Math.floor(W / 5);
      for (let i = 0; i < n; i++) { const v = bars[bars.length - n + i] || 0; const t = Math.max(2.5, v * H); x.globalAlpha = v > 0.02 ? 1 : 0.3; x.beginPath(); x.roundRect(i * 5 + 1, (H - t) / 2, 3, t, 1.5); x.fill(); }
    }
    function tick() {
      if (wait.length) { bars.push(...wait.splice(0, wait.length > 12 ? 3 : 1)); bars = bars.slice(-600); draw(); }
      const w = el(); if (w && run && run.state === 'on') w.lastChild.textContent = Date.now() - heard > 3000 ? 'No sound. Check your microphone.' : '';
    }
    return {
      show() { const w = el(); if (!w) return; w.hidden = !(run && run.chat === cur && run.state !== 'checking'); if (!w.hidden) draw(); },
      start() { bars = []; wait = []; heard = Date.now(); clearInterval(timer); timer = setInterval(tick, 25); },
      add(m) { const l = m.bars || [m.level]; if (Math.max(...l) > 0.03) heard = Date.now(); wait.push(...l); },
      stop() { clearInterval(timer); timer = null; wait = []; }, size: () => bars.filter((b) => b > 0.05).length,
    };
  })();
  const here = () => run && run.chat === cur && box();
  function put(text) {
    const b = here(); if (!b || !run.ours) return;
    const gap = run.pre && !/\s$/.test(run.pre) && text ? ' ' : ''; const after = run.post && !/^\s/.test(run.post) && text ? ' ' : '';
    b.value = run.pre + gap + text + after + run.post; run.shown = b.value; const at = (run.pre + gap + text).length; b.setSelectionRange(at, at);
    draft().text = b.value; b.scrollTop = b.scrollHeight;
  }
  function paint() { const old = $('.mic'); if (old) old.replaceWith(button()); Wave.show(); }
  function button() {
    const s = run ? run.state : ''; const label = { '': 'Dictate', starting: 'Starting…', on: 'Listening', checking: 'Checking…' }[s];
    const el = h('button.mic', { class: s, title: s ? 'Stop dictating (Esc)' : `Dictate (⌘⇧D)\nMicrophone: ${S.settings.mic ? S.settings.mic.name : 'same as this Mac'}. Right-click to change it.`, oncontextmenu: (e) => { e.preventDefault(); choose(); }, 'aria-label': s ? 'Stop dictating' : 'Dictate', 'aria-pressed': String(!!s), disabled: s === 'checking', onclick: toggle }); const icon = h('span.micicon'); icon.innerHTML = MIC; el.append(icon, ...(s ? [label] : [])); return el;
  }
  // Right-click: which microphone to use. A change while dictating counts from the next time.
  async function choose() {
    const m = await call('microphones'); const at = $('.mic'); if (!m || !at) return; const now = S.settings.mic; const set = (mic) => () => { call('setSettings', { mic }); if (run) toast('The new microphone is used from your next dictation.'); };
    $('#pop').hidden = true; menu(at, [{ head: 'Microphone' }, { name: 'Same as this Mac', note: m.default ? `Now: ${m.default}` : '', on: !now, go: set(null) }, ...m.list.map((x) => ({ name: x.name, on: !!now && now.id === x.id, go: set(x) })), ...(now && !m.list.some((x) => x.id === now.id) ? [{ name: now.name, note: 'Not connected. Duo uses the Mac’s until it is back.', on: true, go: set(now) }] : [])]);
  }
  async function start() {
    const b = box(); if (!b || !thread() || run) return;
    run = { chat: cur, pre: b.value.slice(0, b.selectionStart), post: b.value.slice(b.selectionEnd), ours: true, state: 'starting' }; run.shown = b.value; run.ended = new Promise((ok) => { run.end = ok; });
    paint(); b.focus(); const mine = run; const id = await call('dictate', 'start'); if (!id) { if (run === mine) { run = null; mine.end(); paint(); } } else mine.id = id;
  }
  function stop() { if (!run) return Promise.resolve(); quiet(); if (run.state !== 'checking') call('dictate', 'stop'); return run.ended; }
  // The microphone went off: say so once, whether the user stopped it or it stopped by itself.
  function quiet() { Wave.stop(); if (run.live) { run.live = false; Sounds.play('off'); } }
  function toggle() { if (run) { stop(); box()?.focus(); } else start(); }
  function event(m) {
    if (!run || (run.id && m.id !== run.id)) return; run.id = m.id;
    if (m.type === 'ready') { run.state = 'on'; run.live = true; Sounds.play('on'); Wave.start(); paint(); } else if (m.type === 'level') { Wave.add(m); $('.mic')?.style.setProperty('--level', m.level.toFixed(2)); } else if (m.type === 'text') put((m.final && m.partial && !/\s$/.test(m.final) && !/^\s/.test(m.partial) ? `${m.final} ${m.partial}` : m.final + m.partial).trim());
    else if (m.type === 'status') toast(m.text); else if (m.type === 'checking') { quiet(); run.state = 'checking'; paint(); } else if (m.type === 'error') toast(m.message);
    else if (m.type === 'done') { quiet(); const b = here(); if (m.text && b && b.value === run.shown) put(m.text); const r = run; run = null; Wave.stop(); r.end(); paint(); }
  }
  document.addEventListener('input', (e) => { if (run && e.target === box()) { run.ours = false; stop(); } }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && run) { e.stopImmediatePropagation(); e.preventDefault(); stop(); } }, true);
  const wave = () => h('div.wave', { hidden: true, role: 'img', 'aria-label': 'Microphone level' }, h('canvas'), h('span.small', { role: 'status' }));
  return { button, event, stop, toggle, wave, shown: Wave.show, bars: Wave.size, active: () => !!here(), left: () => { if (run && run.chat !== cur) { run.ours = false; stop(); } } };
})();
