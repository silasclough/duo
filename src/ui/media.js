'use strict';
/* global $, h, call, project, toEnd, nearEnd */
// Pictures and videos inside a chat, and the large preview a click opens.
const Media = (() => {
  const EXT = 'png|jpe?g|gif|webp|avif|svg|mp4|m4v|mov|webm'; const isMedia = (p) => new RegExp(`\\.(${EXT})$`, 'i').test(p);
  const known = new Map(); // project and name -> what the app found, so a redraw does not flicker
  // Files a written reply points to: links, `names` and full paths. Code blocks do not count.
  function refs(text) {
    const t = text.replace(/^\s*(```|~~~)[\s\S]*?(^\s*\1|$(?![\s\S]))/gm, ''); const out = [];
    const add = (re, link) => { for (const m of t.matchAll(re)) { let p = m[1].trim(); if (link) { try { p = decodeURI(p); } catch { /* use it as written */ } } if (!/^(https?|data):/i.test(p)) out.push(p); } };
    add(new RegExp(`\\]\\(\\s*<?([^()<>\\n]+\\.(?:${EXT}))>?(?:\\s+"[^"\\n]*")?\\s*\\)`, 'gi'), true); add(new RegExp(`\`([^\`\\n]+\\.(?:${EXT}))\``, 'gi')); add(new RegExp(`(?:^|[\\s(])((?:~|\\.{0,2})/[^\\s\`"'()]+\\.(?:${EXT}))(?![\\w/])`, 'gim'));
    return [...new Set(out)].slice(0, 12);
  }
  function tile(m) {
    const el = h('button.shot', { title: m.name, 'aria-label': `Preview ${m.name}`, onclick: () => open(el) }); el.media = m;
    const grown = () => { if (pinned) toEnd(); }; const gone = () => { el.replaceChildren(h('span.small', {}, m.name)); el.classList.add('plainname'); };
    el.append(m.kind === 'video' ? h('video', { src: `${m.url}#t=0.1`, muted: true, preload: 'metadata', tabIndex: -1, onloadedmetadata: grown, onerror: gone }) : h('img', { src: m.url, alt: m.name, draggable: false, onload: grown, onerror: gone })); if (m.kind === 'video') el.append(h('i.play', { 'aria-hidden': 'true' }));
    return el;
  }
  // Fills itself in once the app has found the files. Names that lead nowhere show nothing.
  function gallery(list, cls = '') {
    const p = project(); const box = h('div.shots', { class: cls, hidden: true }); if (!p || !list.length) return box;
    const key = (r) => `${p.id} ${r}`; const fill = () => { const seen = new Set(); const all = list.map((r) => known.get(key(r))).filter((m) => m && !seen.has(m.path) && seen.add(m.path)); box.replaceChildren(...all.map(tile)); box.hidden = !all.length; };
    if (list.every((r) => known.get(key(r)))) fill(); else call('media', p.id, list).then((found) => { (found || []).forEach((m, i) => known.set(key(list[i]), m)); fill(); if (pinned) toEnd(); });
    return box;
  }
  let pinned = true; const scrolled = () => { pinned = nearEnd(); };

  // ---- preview ----
  let at = null; let from = null; const all = () => [...document.querySelectorAll('.log .shot:not(.plainname)')].filter((x) => x.offsetParent);
  function open(el) { if (!at) from = el; at = el; show(); }
  function close() { if (!at) return; at = null; $('#view').hidden = true; $('#view').replaceChildren(); from?.focus?.(); from = null; }
  function move(by) { const l = all(); const i = l.indexOf(at) + by; if (l[i]) { at = l[i]; show(); } }
  function show() {
    const m = at.media; const l = all(); const i = l.indexOf(at); const v = $('#view');
    const big = m.kind === 'video' ? h('video', { src: m.url, controls: true, autoplay: true }) : h('img', { src: m.url, alt: m.name, onclick: () => big.classList.toggle('full') });
    v.replaceChildren(h('header', {}, h('b.grow.cut', { title: m.path }, m.name), l.length > 1 ? h('span.small', {}, `${i + 1} of ${l.length}`) : null, h('button', { onclick: () => call('mediaReveal', m.id) }, 'Show in Finder'), h('button.shut', { 'aria-label': 'Close preview', onclick: close }, '×')),
      h('div.stage', { onclick: (e) => { if (e.target === e.currentTarget) close(); } }, big),
      i > 0 ? h('button.prev', { 'aria-label': 'Previous', onclick: () => move(-1) }, '‹') : '', i < l.length - 1 ? h('button.next', { 'aria-label': 'Next', onclick: () => move(1) }, '›') : '');
    v.hidden = false; v.querySelector('.shut').focus();
  }
  document.addEventListener('keydown', (e) => {
    if (!at) return; const video = e.target.tagName === 'VIDEO';
    if (e.key === 'Escape') close(); else if (e.key === 'ArrowLeft' && !video) move(-1); else if (e.key === 'ArrowRight' && !video) move(1);
    else if (e.key === 'Tab') { const f = [...$('#view').querySelectorAll('button,video')]; f[(f.indexOf(document.activeElement) + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus(); } else return;
    e.stopImmediatePropagation(); e.preventDefault(); // Escape must not also stop the chat
  }, true);
  return { refs, gallery, isMedia, scrolled, close };
})();
