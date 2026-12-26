'use strict';
/* global $, h, call, S, cur, tab, view, panel, drawPanel, toast */
// The Browser tab of the side panel. The page itself is drawn by the app on top of an empty space here,
// so it has to step aside whenever a menu or window of Duo's own needs that room.
const Web = (() => {
  const states = new Map(); const shut = new Set(); let last = ''; let soon = null;
  const blank = { url: '', title: '', loading: false, back: false, forward: false };
  const now = () => states.get(cur) || blank;
  const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  function place() {
    soon = null; const el = $('.webpage'); let box = null;
    if (el && el.offsetWidth && now().url && view === 'chat' && $('#modal').hidden && $('#view').hidden) { const r = el.getBoundingClientRect(); const p = $('#pop'); if (p.hidden || !hit(r, p.getBoundingClientRect())) box = { x: r.x, y: r.y, width: r.width, height: r.height }; }
    const key = JSON.stringify([cur, box]); if (key === last) return; last = key; if (cur) call('browserPlace', cur, box);
  }
  const placeSoon = () => { if (!soon) soon = setTimeout(place, 0); };
  function paint() {
    const bar = $('.webbar'); if (!bar) return; const s = now(); const [back, fwd, again, key, out] = bar.querySelectorAll('button'); key.hidden = !s.login; back.disabled = !s.back; fwd.disabled = !s.forward; again.disabled = out.disabled = !s.url; again.textContent = s.loading ? '×' : '↻'; again.title = s.loading ? 'Stop loading' : 'Reload';
    const i = bar.querySelector('input'); if (document.activeElement !== i) i.value = s.url; $('.webpage').firstChild.hidden = !!s.url; placeSoon();
  }
  function body() {
    const go = (w) => () => call('browser', cur, w);
    const el = h('div.web', {}, h('form.webbar', { onsubmit: (e) => { e.preventDefault(); const i = e.target.querySelector('input'); i.blur(); call('browser', cur, 'go', i.value); } }, h('button', { type: 'button', 'aria-label': 'Back', title: 'Back', onclick: go('back') }, '‹'), h('button', { type: 'button', 'aria-label': 'Forward', title: 'Forward', onclick: go('forward') }, '›'), h('button', { type: 'button', 'aria-label': 'Reload', onclick: go('reload') }, '↻'), h('input.field', { placeholder: 'Search or type an address', 'aria-label': 'Search or type an address', spellcheck: false, onfocus: (e) => e.target.select() }), h('button.keys', { type: 'button', hidden: true, title: 'Fill in a login from the Passwords app', onclick: go('passwords') }, 'Passwords'), h('button', { type: 'button', 'aria-label': 'Open in your own browser', title: 'Open in your own browser', onclick: go('outside') }, '↗')),
      h('div.webpage', {}, h('p.dim', {}, S.settings.browser ? 'Ask for something on a website and the assistant opens it here. You can watch, click along, and sign in where needed.' : 'You can browse here. Assistants cannot, because that is turned off in Settings.')));
    new ResizeObserver(placeSoon).observe(el.lastChild); last = ''; const id = cur; call('browserState', id).then((s) => { if (s) states.set(id, s); paint(); }); setTimeout(paint, 0); return el;
  }
  function event(m) {
    if (m.type === 'browser-note') { toast(m.text); return; }
    states.set(m.threadId, m.state); if (m.threadId !== cur) return;
    // Opens by itself the first time an assistant uses it, unless the user closed it in this chat.
    if (m.opened && tab !== 'browser' && view === 'chat' && !shut.has(cur)) panel('browser');
    paint();
  }
  // This file loads before app.js, so its $ is not there yet.
  for (const id of ['#pop', '#modal', '#view']) new MutationObserver(placeSoon).observe(document.querySelector(id), { attributes: true, childList: true });
  addEventListener('resize', placeSoon);
  return { body, event, placeSoon, closed: () => { shut.add(cur); }, wanted: () => { shut.delete(cur); } };
})();
