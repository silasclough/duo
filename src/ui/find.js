'use strict';
/* global $, h */
// Find in the open chat (Cmd+F). It marks the words without touching the messages.
const Find = (() => {
  let q = ''; let found = []; let at = 0; let soon = null;
  const bar = () => $('.findbar');
  // A match may run through bold words or links, so each message is read as one piece of text.
  function scan() {
    found = []; const want = q.toLowerCase(); if (!want) return;
    for (const el of document.querySelectorAll('.items .user,.items .md,.items .error')) {
      if (el.closest('.steps')) continue;
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest('.foot,.shots,.again') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
      const parts = []; let text = ''; while (walk.nextNode()) { parts.push([walk.currentNode, text.length]); text += walk.currentNode.data; }
      const low = text.toLowerCase(); if (low.length !== text.length) continue;
      const spot = (n, end) => { let i = parts.length - 1; while (i > 0 && (end ? parts[i][1] >= n : parts[i][1] > n)) i -= 1; return [parts[i][0], n - parts[i][1]]; };
      for (let p = low.indexOf(want); p >= 0; p = low.indexOf(want, p + want.length)) { const r = new Range(); r.setStart(...spot(p)); r.setEnd(...spot(p + want.length, true)); found.push(r); }
    }
  }
  function paint(move) {
    at = found.length ? (at + found.length) % found.length : 0;
    CSS.highlights.set('find', new Highlight(...found)); CSS.highlights.set('find-now', new Highlight(...(found[at] ? [found[at]] : [])));
    const b = bar(); if (b) b.querySelector('.count').textContent = !q ? '' : found.length ? `${at + 1} of ${found.length}` : 'Not found';
    if (move && found[at]) { const l = $('.log'); const r = found[at].getBoundingClientRect(); const box = l.getBoundingClientRect(); if (r.top < box.top + 40 || r.bottom > box.bottom - 40) l.scrollTop += r.top - box.top - box.height / 2; }
  }
  const step = (n) => { at += n; paint(true); };
  function close() { bar()?.remove(); q = ''; found = []; CSS.highlights.delete('find'); CSS.highlights.delete('find-now'); $('textarea.say')?.focus(); }
  function look(text) { q = text; scan(); at = found.length - 1; paint(true); } // the newest first
  // With `el`, the first match in that message is the current one.
  function open(text, el) {
    if (!$('.log') || $('.log.start')) return;
    if (!bar()) $('#main>header').after(h('div.findbar', { role: 'search' }, h('input.field.grow', { placeholder: 'Find in this chat', 'aria-label': 'Find in this chat', spellcheck: false, oninput: (e) => look(e.target.value), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? 1 : -1); } else if (e.key === 'Escape') { e.stopPropagation(); close(); } } }), h('span.small.dim.count', { role: 'status' }), h('button', { title: 'Earlier (Return)', 'aria-label': 'Earlier match', onclick: () => step(-1) }, '↑'), h('button', { title: 'Later (⇧Return)', 'aria-label': 'Later match', onclick: () => step(1) }, '↓'), h('button', { title: 'Close (Esc)', 'aria-label': 'Close', onclick: close }, '×')));
    const i = bar().querySelector('input'); if (text != null) { i.value = text; q = text; scan(); at = el ? Math.max(0, found.findIndex((r) => el.contains(r.startContainer))) : found.length - 1; paint(!el); } if (!el) { i.focus(); i.select(); }
  }
  // New words came in: keep the place.
  const again = () => { if (bar() && !soon) soon = setTimeout(() => { soon = null; if (bar()) { scan(); paint(false); } }, 300); };
  return { open, again };
})();
