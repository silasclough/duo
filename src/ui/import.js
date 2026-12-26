'use strict';
/* global h, call, go, show, toast, view */
// Picking Claude Code projects and chats to bring into Duo.
const Import = (() => {
  let list = null; let picked = new Set(); let open = new Set(); let busy = ''; let find = '';
  const FEW = 5; const key = (p, c) => `${p.dir}/${c.id}`;
  const day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', ...(new Date(t).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  async function load() { list = null; picked = new Set(); open = new Set(); find = ''; show('import'); list = await call('claudeProjects') || []; if (view === 'import') show('import'); }
  async function bring() {
    const want = list.map((p) => ({ dir: p.dir, chats: p.chats.filter((c) => picked.has(key(p, c))).map((c) => c.id), project: picked.has(p.dir) })).filter((p) => p.chats.length || p.project);
    const total = want.reduce((n, p) => n + p.chats.length, 0); let done = 0; let first = null; const failed = [];
    for (const p of want) {
      if (p.project && !p.chats.length) await call('importClaude', p.dir, null);
      for (const id of p.chats) { done += 1; busy = `Importing ${done} of ${total}…`; show('import'); const t = await call('importClaude', p.dir, id); if (t) first ||= t; else failed.push(id); }
    }
    busy = ''; if (first) { go(first); toast(failed.length ? `${total - failed.length} of ${total} chats imported` : total === 1 ? 'Chat imported' : `${total} chats imported`); } else if (total) load(); else { show('chat'); toast(want.length === 1 ? 'Project added' : 'Projects added'); }
  }
  function count() { const n = [...picked].filter((k) => k.includes('/')).length; const p = picked.size - n; return n ? `Import ${n} chat${n > 1 ? 's' : ''}` : p ? `Add ${p} project${p > 1 ? 's' : ''}` : 'Import'; }
  function project(p) {
    const free = p.chats.filter((c) => !c.duo); const on = free.filter((c) => picked.has(key(p, c))).length; const all = find || open.has(p.dir) ? p.chats : p.chats.slice(0, FEW);
    const box = h('input', { type: 'checkbox', checked: free.length ? on === free.length : picked.has(p.dir) || p.added, disabled: p.missing || !!busy || (!free.length && p.added), 'aria-label': `Everything in ${p.name}`, onchange: (e) => { const yes = e.target.checked; picked.delete(p.dir); if (!free.length && yes) picked.add(p.dir); for (const c of free) { if (yes) picked.add(key(p, c)); else picked.delete(key(p, c)); } show('import'); } }); box.indeterminate = on > 0 && on < free.length;
    return h('section.from', { class: p.missing ? 'off' : '' }, h('label.fromhead', {}, box, h('b.cut', {}, p.name), h('span.small.dim.grow.cut', { title: p.path }, p.missing ? 'This folder is gone, or its drive is not connected' : p.path.replace(/^\/Users\/[^/]+/, '~')), h('span.small.dim', {}, `${p.chats.length} chat${p.chats.length > 1 ? 's' : ''}`)),
      all.map((c) => h('label.fromchat', {}, h('input', { type: 'checkbox', checked: !!c.duo || picked.has(key(p, c)), disabled: !!c.duo || p.missing || !!busy, onchange: (e) => { if (e.target.checked) picked.add(key(p, c)); else picked.delete(key(p, c)); show('import'); } }), h('span.grow.cut', { title: c.title }, c.title), h('span.small.dim', {}, c.duo ? 'Already in Duo' : day(c.at)))),
      all.length < p.chats.length ? h('button.more', { onclick: () => { open.add(p.dir); show('import'); } }, `Show ${p.chats.length - all.length} older`) : null);
  }
  function rows() {
    const q = find.trim().toLowerCase(); const hit = (p) => (!q || p.name.toLowerCase().includes(q) ? p : { ...p, chats: p.chats.filter((c) => c.title.toLowerCase().includes(q)) });
    const l = list.map(hit).filter((p) => p.chats.length); const main = l.filter((p) => !p.scratch && !p.missing); const rest = l.filter((p) => p.scratch && !p.missing); const gone = l.filter((p) => p.missing);
    return l.length ? [main.map(project), rest.length ? [h('h2', {}, 'Chats without a project'), rest.map(project)] : null, gone.length ? [h('h2', {}, 'Folder missing'), gone.map(project)] : null] : h('p.dim', {}, q ? 'Nothing matches.' : 'No Claude Code chats were found on this Mac.');
  }
  function page() {
    const box = h('div.froms', {}, list ? rows() : h('p.dim', {}, 'Looking through your Claude Code chats…'));
    return [h('header', {}, h('b.grow', {}, 'Import from Claude Code'), h('button', { onclick: () => show('chat') }, 'Cancel'), h('button.primary', { disabled: !picked.size || !!busy, onclick: bring }, busy || count())),
      h('div.page.import', {}, h('div.col', {}, h('p.dim', {}, 'Pick the chats to bring in. Duo carries on from a copy, so the originals stay as they are. The first new message in a long chat uses more of your plan than usual, because Claude has to read it all again.'),
        list && list.length ? h('input.field', { type: 'search', value: find, placeholder: 'Find a project or chat', 'aria-label': 'Find a project or chat', oninput: (e) => { find = e.target.value; box.replaceChildren(...[rows()].flat(9).filter(Boolean)); } }) : null, box))];
  }
  return { page, open: load };
})();
