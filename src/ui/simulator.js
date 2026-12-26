'use strict';
/* global $, h, call, S, cur, tab, view, panel, toast */
// The Simulator tab of the side panel: the live screen of an iPhone or iPad simulator, to watch and to use.
const Sim = (() => {
  const states = new Map(); const shut = new Set(); let watching = ''; let devices = []; let down = false; let lastMove = 0;
  const now = () => states.get(cur) || { id: null, name: '', starting: false };
  const KEYS = { Enter: 'return', Escape: 'escape', Backspace: 'delete', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
  const send = (m) => call('simulator', cur, m);
  // Pictures only come while the screen is really on show.
  function sync() {
    const el = $('.simscreen'); const on = !!(el && el.offsetWidth && view === 'chat' && now().id && !now().starting); const key = on ? `${cur} ${now().id} ${Math.round(el.offsetWidth / 50)}` : '';
    if (key === watching) return; watching = key; call('simulatorWatch', on ? cur : null, on ? Math.min(900, Math.round(el.offsetHeight * 0.5 * devicePixelRatio)) : 0);
  }
  function options() {
    const s = $('.simbar select'); if (!s) return; const st = now(); const of = (l) => l.map((d) => h('option', { value: d.id, selected: d.id === st.id }, `${d.name} · ${d.system}`));
    s.replaceChildren(...[st.id ? null : h('option', { value: '' }, 'Choose a simulator'), ...of(devices.filter((d) => d.on || d.id === st.id)), ...of(devices.filter((d) => !d.on && d.id !== st.id))].filter(Boolean));
  }
  function paint() {
    const bar = $('.simbar'); if (!bar) return; const s = now(); for (const b of bar.querySelectorAll('button')) b.disabled = !s.id || s.starting;
    const el = $('.simscreen'); const img = el.querySelector('img'); const ready = s.id && !s.starting; if (!ready || img.dataset.of !== s.id) { img.hidden = true; img.removeAttribute('src'); }
    const p = el.querySelector('p'); p.hidden = !!ready && !img.hidden; p.textContent = s.starting ? `Starting ${s.name}… The first time can take a minute.` : ready ? 'Waiting for the screen…' : S.settings.simulator ? 'Choose a simulator, or ask for something in an iPhone app and the assistant opens it here.' : 'Choose a simulator to use it here. Assistants cannot, because that is turned off in Settings.';
    options(); sync();
  }
  function body() {
    const at = (e) => { const r = e.currentTarget.getBoundingClientRect(); return { x: (e.clientX - r.x) / r.width, y: (e.clientY - r.y) / r.height }; };
    const img = h('img', { hidden: true, alt: 'Simulator screen', tabindex: '0', draggable: false,
      onpointerdown: (e) => { if (e.button) return; e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); down = true; send({ do: 'down', ...at(e) }); },
      onpointermove: (e) => { if (!down || e.timeStamp - lastMove < 18) return; lastMove = e.timeStamp; send({ do: 'move', ...at(e) }); },
      onpointerup: (e) => { if (down) { down = false; send({ do: 'up', ...at(e) }); } }, onpointercancel: (e) => { if (down) { down = false; send({ do: 'up', ...at(e) }); } },
      onkeydown: (e) => { if (e.metaKey || e.ctrlKey) return; if (KEYS[e.key]) send({ do: 'key', key: KEYS[e.key], shift: e.shiftKey }); else if (e.key.length === 1) send({ do: 'type', text: e.key }); else return; e.preventDefault(); e.stopPropagation(); },
      onpaste: (e) => { e.preventDefault(); const t = e.clipboardData.getData('text/plain'); if (t) send({ do: 'type', text: t }); } });
    const el = h('div.web', {}, h('div.webbar.simbar', {}, h('select', { 'aria-label': 'Simulator', onchange: (e) => { if (e.target.value) call('simulator', cur, { do: 'open', device: e.target.value }); } }), h('button', { onclick: () => send({ do: 'home' }) }, 'Home'), h('button', { title: 'Shuts this simulator down', onclick: () => send({ do: 'shutdown' }) }, 'Turn off')), h('div.simscreen', {}, img, h('p.dim', {}, '')));
    new ResizeObserver(sync).observe(el.lastChild); const id = cur; call('simulatorState', id).then((r) => { if (!r) return; states.set(id, r.state); devices = r.devices; paint(); }); setTimeout(paint, 0); return el;
  }
  function event(m) {
    if (m.type === 'simulator-note') { toast(m.text); return; }
    if (m.type === 'simulator-frame') { const img = $('.simscreen img'); if (img && now().id === m.device) { img.src = `data:image/jpeg;base64,${m.data}`; if (img.hidden) { img.dataset.of = m.device; img.hidden = false; $('.simscreen p').hidden = true; } } return; }
    states.set(m.threadId, m.state); if (m.threadId !== cur) return;
    if (m.opened && tab !== 'simulator' && view === 'chat' && !shut.has(cur)) panel('simulator'); // unless the user closed it in this chat
    paint();
  }
  return { body, event, sync, closed: () => { shut.add(cur); }, wanted: () => { shut.delete(cur); } };
})();
