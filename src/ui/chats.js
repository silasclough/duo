'use strict';
/* global S, h, menu, call, go, show, newChat, openProject, remove, side, view, cur, tint, speaker, rename */
// The two tabs of the sidebar: Chat (no project folder, latest first) and Projects (folders and their chats, `code` in here).
// Each project shows the chats used most lately; the rest wait behind "Show more".
const Chats = (() => {
  const TOP = 3; const DAY = 864e5; const all = new Set();
  let folded; try { folded = new Set(JSON.parse(localStorage.folded || '[]')); } catch { folded = new Set(); }
  const save = () => { localStorage.folded = JSON.stringify([...folded]); };
  const kept = () => S.threads.filter((t) => !t.fresh); // a new chat is not in the list before something is sent
  const asks = (t) => S.asks.some((a) => a.threadId === t.id); const here = (t) => view === 'chat' && t.id === cur;
  const order = (a, b) => !!b.pinned - !!a.pinned || (b.heat ?? -1) - (a.heat ?? -1) || b.updatedAt - a.updatedAt;
  // Pinned chats, the most used ones, and any that would be odd to lose sight of: open, working, asking, or used today.
  function main(list) {
    const rest = list.filter((t) => !t.pinned); const used = rest.filter((t) => t.said); const top = new Set((used.length ? used : rest).slice(0, TOP));
    const few = list.filter((t) => t.pinned || top.has(t) || here(t) || S.running[t.id] || asks(t) || Date.now() - Math.max(t.sentAt || 0, t.newAt || 0, t.importedFrom ? 0 : t.createdAt) < DAY);
    return list.length - few.length > 1 ? few : list;
  }
  function row(t) {
    const a = S.accounts.find((x) => x.id === t.lastAccountId); const when = new Date(t.updatedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
    return h('button.thread', { class: here(t) ? `${speaker(t)} on` : a ? tint(a) : 'plain', title: `${t.title}\n${t.said ? `${t.said} message${t.said > 1 ? 's' : ''} from you, last used` : 'Last used'} ${when}`, onclick: () => go(t.id), oncontextmenu: (e) => { e.preventDefault(); menu(e.currentTarget, [{ name: 'Rename…', go: () => rename(t.id) }, { name: t.pinned ? 'Unpin' : 'Pin to the top', go: () => call('setThread', t.id, { pinned: !t.pinned }) }, { name: 'Delete chat…', go: () => remove(t.id) }]); } },
      h('i.dot', { class: `${a ? tint(a) : ''} ${S.running[t.id] ? 'busy' : ''}` }), h('span.grow.cut', {}, t.title), asks(t) ? h('span.tag', {}, 'Asks') : t.pinned ? h('span.small.dim', {}, 'Pinned') : null);
  }
  function project(p) {
    const list = kept().filter((t) => t.projectId === p.id).sort(order); const shut = folded.has(p.id); const few = main(list); const show = shut ? [] : all.has(p.id) ? list : few; const more = list.length - few.length;
    const fold = () => { if (shut) folded.delete(p.id); else folded.add(p.id); save(); side(); };
    return h('div.project', { class: shut ? 'shut' : '' }, h('header', {},
      h('button.fold', { title: p.path, 'aria-expanded': String(!shut), onclick: fold }, h('span.cut', {}, p.name), shut && list.length ? h('span.small.dim', {}, String(list.length)) : null, shut && list.some(asks) ? h('span.tag', {}, 'Asks') : shut && list.some((t) => S.running[t.id]) ? h('span.tag', {}, 'Working') : null),
      h('button', { title: `New chat in ${p.name}`, 'aria-label': `New chat in ${p.name}`, onclick: () => newChat(p.id) }, '＋'),
      h('button', { title: 'Project options', 'aria-label': 'Project options', onclick: (e) => menu(e.currentTarget, [{ name: shut ? 'Show chats' : 'Hide chats', go: fold }, { name: 'Show in Finder', go: () => call('reveal', p.id) }, { name: 'Remove from Duo…', go: async () => { if (await call('removeProject', p.id)) go(null); } }]) }, '···')),
    show.map(row), !shut && more ? h('button.more', { onclick: () => { if (all.has(p.id)) all.delete(p.id); else all.add(p.id); side(); } }, all.has(p.id) ? 'Show fewer' : `Show ${more} more`) : null);
  }
  const last = (p) => kept().reduce((n, t) => (t.projectId === p.id ? Math.max(n, t.updatedAt, t.sentAt || 0) : n), 0);
  const recent = () => S.settings.projectOrder !== 'added';
  const loose = (t) => { const p = S.projects.find((x) => x.id === t.projectId); return !!p && !!p.loose; }; const projects = () => { const l = S.projects.filter((p) => !p.loose); if (!recent()) return l; const at = new Map(l.map((p) => [p, last(p)])); return l.sort((a, b) => at.get(b) - at.get(a)); };
  let tab = localStorage.kind; let was = ''; // was: the open chat and its folder, to follow it when either changes
  const pick = (t) => { tab = t; localStorage.kind = t; };
  function follow() {
    const t = S.threads.find((x) => x.id === cur); const is = t ? `${t.id} ${t.projectId}` : ''; if (is !== was && t) pick(loose(t) ? 'chats' : 'code');
    if (t) localStorage[`last_${loose(t) ? 'chats' : 'code'}`] = t.id; was = is; if (!['chats', 'code'].includes(tab)) tab = projects().length ? 'code' : 'chats';
  }
  // Where a new chat on the Code tab goes: the project of the open chat, or else the one used most lately.
  function target() {
    const t = S.threads.find((x) => x.id === cur); if (t && !loose(t)) return S.projects.find((p) => p.id === t.projectId);
    const top = S.threads.filter((x) => !loose(x)).sort((a, b) => (b.heat ?? -1) - (a.heat ?? -1))[0]; return top ? S.projects.find((p) => p.id === top.projectId) : projects()[0];
  }
  function start() { follow(); if (tab === 'chats') return newChat(); const p = target(); return p ? newChat(p.id) : openProject(); }
  // A tab brings back the chat that was open there last, or else its start screen.
  function to(id) {
    pick(id); const of = (t) => loose(t) === (id === 'chats'); const t = S.threads.find((x) => x.id === cur);
    if (t && of(t)) { if (view !== 'chat') show('chat'); } else { const last = S.threads.find((x) => x.id === localStorage[`last_${id}`] && of(x)) || kept().filter(of).sort((a, b) => b.updatedAt - a.updatedAt)[0]; go(last ? last.id : null); }
    side(); document.querySelector('#side .kinds .on').focus();
  }
  function tabs() {
    follow(); const one = (id, name) => { const l = S.threads.filter((t) => loose(t) === (id === 'chats')); const on = tab === id; const says = on ? '' : l.some(asks) ? 'Asks' : l.some((t) => S.running[t.id]) ? 'Working' : '';
      return h('button', { role: 'tab', class: on ? 'on' : '', 'aria-selected': String(on), onclick: () => to(id) }, name, says ? h('span.tag', {}, says) : null); };
    return h('div.kinds.plain', { role: 'tablist', 'aria-label': 'Kind of chat' }, one('chats', 'Chat'), one('code', 'Projects'));
  }
  function fresh() { const p = tab === 'code' && target(); return tab === 'code' && !p ? null : h('button', { class: view === 'chat' && S.threads.some((t) => t.id === cur && t.fresh) ? 'on' : '', onclick: start, title: p ? `New chat in ${p.name}` : 'New chat without a project folder' }, h('span.cut', {}, p ? `＋  New chat in ${p.name}` : '＋  New chat')); }
  // Search: every chat in both tabs, by name and by what was said.
  let find = ''; let hits = null; let field; let soon;
  function finder() {
    field ||= h('div.find', {}, h('input.field', { type: 'search', placeholder: 'Search chats', 'aria-label': 'Search all chats', spellcheck: false, oninput: (e) => { find = e.target.value.trim(); if (!find) hits = null; clearTimeout(soon); soon = setTimeout(async () => { const q = find; if (q) { const r = await call('search', q); if (q === find) hits = r || []; } side(); }, find ? 180 : 0); }, onkeydown: (e) => { if (e.key === 'Escape' && find) { e.stopPropagation(); clear(); } else if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector('.projects button')?.focus(); } } }));
    return field;
  }
  function clear() { find = ''; hits = null; field.firstChild.value = ''; side(); }
  function results() {
    if (!hits) return h('p.none.small.dim', {}, 'Looking…'); const l = hits.map((x) => [x, S.threads.find((t) => t.id === x.id)]).filter(([, t]) => t); if (!l.length) return h('p.none.small.dim', {}, `No chat has “${find}” in it.`);
    return l.map(([x, t]) => { const a = S.accounts.find((k) => k.id === t.lastAccountId); const p = S.projects.find((k) => k.id === t.projectId); return h('button.thread.hit', { class: `${here(t) ? 'on ' : ''}${a ? tint(a) : 'plain'}`, title: t.title, onclick: () => go(t.id, x.entryId, find) }, h('i.dot', { class: a ? tint(a) : '' }), h('span.grow', {}, h('span.cut', {}, t.title), x.hit ? h('span.small.quote', {}, x.before, h('mark', {}, x.hit), x.after) : null, p && !p.loose ? h('span.small.cut.dim', {}, p.name) : null)); });
  }
  function list() {
    if (find) return results();
    if (tab === 'code') return projects().length ? projects().map(project) : h('p.none.small.dim', {}, 'Open a project folder to work on its files.');
    const l = kept().filter(loose).sort((a, b) => !!b.pinned - !!a.pinned || b.updatedAt - a.updatedAt); return l.length ? l.map(row) : h('p.none.small.dim', {}, 'No chats yet.');
  }
  // A chat that gets opened must be visible.
  function reveal(id) { const t = S.threads.find((x) => x.id === id); if (!t) return; was = ''; if (folded.delete(t.projectId)) save(); }
  // bare: on the Projects tab without a single project
  return { tabs, fresh, start, list, finder, reveal, code: () => tab === 'code', bare: () => tab === 'code' && !projects().length };
})();
