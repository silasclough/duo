'use strict';
/* global h, S, Media, showPage */
// Steps taken one after another share a single line that says what was done. Click it to see each one.
const Steps = (() => {
  const KIND = { Read: 'read', 'View image': 'look', Edit: 'edit', Write: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Bash: 'run', Command: 'run', Grep: 'search', Glob: 'search', ToolSearch: 'search', WebSearch: 'web', 'Web search': 'web', WebFetch: 'page', ...Object.fromEntries(['Open page', 'Read page', 'Click', 'Type', 'Press key', 'Scroll', 'Go back', 'Look at page'].map((n) => [n, 'browse'])), ...Object.fromEntries(['List simulators', 'Open simulator', 'Look at simulator', 'Run app', 'Tap', 'Swipe', 'Type in app', 'Press', 'Open link'].map((n) => [n, 'phone'])) };
  const SAY = { read: ['Read', 'Reading', 'file'], look: ['Viewed', 'Viewing', 'picture'], edit: ['Edited', 'Editing', 'file'], run: ['Ran', 'Running', 'command'], search: ['Searched', 'Searching', 'time'], web: ['Searched the web', 'Searching the web', 'time'], browse: ['Used the browser', 'Using the browser', 'time'], phone: ['Used the simulator', 'Using the simulator', 'time'], page: ['Opened', 'Opening', 'web page'], other: ['Used', 'Using', 'tool'] };
  const kind = (e) => KIND[e.name] || 'other'; const joins = (e) => e.type === 'tool' || e.type === 'thinking';
  function sum(list) {
    const by = new Map(); for (const e of list) { const k = kind(e); if (!by.has(k)) by.set(k, []); by.get(k).push(e); }
    const s = [...by].map(([k, l]) => { const n = ['read', 'edit', 'look'].includes(k) ? new Set(l.map((e) => e.title)).size : l.length; const [did, , what] = SAY[k]; return what === 'time' && n === 1 ? did : `${did} ${n} ${what}${n === 1 ? '' : 's'}`; }).join(', ');
    return s ? s[0] + s.slice(1).toLowerCase() : 'Thinking';
  }
  const level = () => S.settings.detail || 'folded';
  function make() {
    const head = h('button.stepshead', { type: 'button', 'aria-expanded': 'false', onclick: () => { const on = g.classList.toggle('open'); head.setAttribute('aria-expanded', String(on)); } });
    const g = h('div.steps', {}, head, h('div.steplist')); if (['steps', 'full'].includes(level())) { g.classList.add('open'); head.setAttribute('aria-expanded', 'true'); }
    g.classList.toggle('quiet', level() === 'replies'); return g;
  }
  // Puts a step in the group at the end of a section, or starts a new group there.
  function add(section, el) { let g = section.lastElementChild; if (!g || !g.classList.contains('steps')) { g = make(); section.append(g); } g.children[1].append(el); return g; }
  function paint(g, gallery) {
    const items = [...g.children[1].children]; if (!items.length) { g.remove(); return; }
    const list = items.map((x) => x.entry).filter((e) => e && e.type === 'tool'); g.classList.toggle('one', items.length === 1);
    const busy = list.filter((e) => e.status === 'running').pop(); const bad = list.filter((e) => e.status === 'error').length;
    g.children[0].replaceChildren(h('i.mark', { class: busy ? 'running' : '' }), h('b', {}, busy ? SAY[kind(busy)][1] : sum(list)), busy ? h('code.cut.dim', {}, busy.title.split('\n')[0] || busy.name) : '', busy && list.length > 1 ? h('span.small.dim', {}, `step ${list.length}`) : '', bad ? h('span.small.dim', {}, `${bad} failed`) : '', h('i.chev', { 'aria-hidden': 'true' }));
    // Pictures stay in view while the steps are folded away. One already shown is not shown again when it is read back.
    const refs = []; for (const e of list) { if (e.name === 'Read' && refs.some((r) => r === e.title || r.endsWith(`/${e.title}`))) continue; refs.push(...(e.media || (e.name === 'Read' && Media.isMedia(e.title) ? [e.title] : []))); } const key = refs.join('\n');
    const pages = [...new Set(list.filter((e) => kind(e) === 'edit' && e.status === 'ok').flatMap((e) => e.paths || []).filter((p) => /\.(html?|svg)$/i.test(p)))].slice(-3); const had = g.querySelector(':scope>.pages');
    if ((had ? had.dataset.key : '') !== pages.join('\n')) { had?.remove(); if (pages.length) g.append(h('div.pages', { 'data-key': pages.join('\n') }, pages.map((p) => h('button.line', { title: p, onclick: () => showPage(p) }, `Preview ${p.split('/').pop()}`)))); }
    if ((g.dataset.media || '') !== key) { g.dataset.media = key; g.shots?.remove(); g.shots = null; if (refs.length) { g.shots = gallery(refs); g.append(g.shots); } }
  }
  return { joins, add, paint, sum, level };
})();
