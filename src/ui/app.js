'use strict';
/* global marked, DOMPurify, duo, Media, Steps, Sounds, Look, Agents, Dictate, Talk, Web, Sim, Import, Find */
const $ = (s) => document.querySelector(s);
const NAME = { claude: 'Claude', codex: 'ChatGPT' };
let S = null; // latest snapshot from the app
let view = localStorage.view || 'chat'; let cur = localStorage.chat || null; let tab = localStorage.tab || ''; let entries = [];
const nodes = new Map(); const drafts = new Map(); const streams = new Map(); const thumbs = new Map();
let fileCache = {}; let mention = null;

function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.'); const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'class') el.className += ` ${v}`; else if (k in el && k !== 'list' && k !== 'style') el[k] = v; else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false)); return el;
}
function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { e.hidden = true; }, 5000); }
async function call(name, ...a) { const r = await duo.call(name, ...a); if (r.error) { toast(r.error); return undefined; } return r.ok; }
const md = (t) => { const d = h('div.md'); d.innerHTML = DOMPurify.sanitize(marked.parse(t, { gfm: true, breaks: true }), { FORBID_TAGS: ['style', 'form', 'input', 'img', 'iframe'], FORBID_ATTR: ['style', 'id', 'class'] }); return d; };
document.addEventListener('click', (e) => { const a = e.target.closest('a'); if (a) { e.preventDefault(); if (a.href) call('openLink', a.href); } });
const thread = () => S.threads.find((t) => t.id === cur);
const project = () => { const t = thread(); return t && S.projects.find((p) => p.id === t.projectId); };
const keyOf = (a) => (a.provider === 'local' ? `local:${a.id}` : a.provider); const kindOf = (key) => key.split(':')[0]; // each local server has its own model list
const ready = (key) => S.accounts.some((a) => keyOf(a) === key && a.enabled && a.signedIn);
const sources = () => ['claude', 'codex', ...S.accounts.filter((a) => a.provider === 'local').map(keyOf)];
const sourceName = (key) => NAME[key] || (S.accounts.find((a) => keyOf(a) === key) || { name: 'Local' }).name;

// ---- who is who: each account has a mark, a colour and a page colour (see style.css) ----
const tint = (a) => (a ? `${a.provider} n${((a.shade || 1) - 1) % 4 + 1}` : 'plain');
const tintOf = (key) => tint(S.accounts.find((a) => keyOf(a) === key && a.enabled && a.signedIn) || S.accounts.find((a) => keyOf(a) === key) || { provider: kindOf(key) });
const tintBy = (id, provider) => tint(S.accounts.find((a) => a.id === id) || (provider && { provider: kindOf(provider) }));
// Before anyone has answered: whoever is about to.
const tintNext = (t) => { const n = t.next && S.accounts.find((x) => x.id === t.next.id); return n ? tint(n) : t.model ? tintOf(t.model.provider) : tint(S.accounts.find((x) => x.enabled && x.signedIn)); };
const speaker = (t) => { const a = S.accounts.find((x) => x.id === t.lastAccountId); return a ? tint(a) : tintNext(t); };
const svg = (tag, props, ...kids) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) el.setAttribute(k, v); el.append(...kids); return el; };
const order = (a) => { const i = S.accounts.filter((x) => x.enabled).indexOf(a); return i < 0 ? null : i + 1; };

// ---- usage meters ----
// A disc with a shadow of the same size over it. What stays bright is exactly the share that is left, which is also what every number says.
function lit(used, r) {
  const u = Math.max(0, Math.min(1, used / 100)); if (u <= 0.004) return `M0 ${r}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`; if (u >= 0.996) return '';
  let a = 0; let b = 2; for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if ((2 * Math.acos(m / 2) - (m / 2) * Math.sqrt(4 - m * m)) / Math.PI > u) a = m; else b = m; }
  const x = (r + a * r / 2).toFixed(2); const y = Math.sqrt(r * r - (a * r) ** 2 / 4); const top = (r - y).toFixed(2); const low = (r + y).toFixed(2);
  return `M${x} ${top}A${r} ${r} 0 1 0 ${x} ${low}A${r} ${r} 0 0 1 ${x} ${top}Z`;
}
function disc(used, size, provider) {
  const r = size / 2 - 1; const turn = { claude: 0, codex: 180 }[provider] ?? -90;
  return svg('svg', { class: `disc${used == null ? ' unknown' : used >= 99.6 ? ' out' : ''}`, width: size, height: size, viewBox: `-1 -1 ${size} ${size}`, 'aria-hidden': 'true' }, svg('g', { transform: `rotate(${turn} ${r} ${r})` }, svg('circle', { class: 'spent', cx: r, cy: r, r }), svg('path', { class: 'left', d: used == null ? '' : lit(used, r) })));
}
const until = (ms) => { if (!ms) return ''; const m = Math.round((ms - Date.now()) / 60000); if (m <= 0) return 'now'; if (m < 60) return `${m} min`; if (m < 1440) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; return new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); };
function meter(label, used, reset, provider, big) {
  const n = 100 - Math.round(used); const when = reset > Date.now() && n < 100 ? `esets ${/^\d/.test(until(reset)) ? 'in ' : ''}${until(reset)}` : '';
  return h('div.meter', { class: big ? 'big' : '', title: reset ? `Resets ${new Date(reset).toLocaleString()}` : '', role: 'meter', 'aria-label': label, 'aria-valuenow': n, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuetext': `${n}% left${when ? `, r${when}` : ''}` }, disc(used, big || 22, provider),
    big ? [h('span.n', { class: n <= 5 ? 'bad' : '' }, `${n}% `, h('small', {}, 'left')), h('span.reset', {}, label, when ? `, r${when}` : '')] : [h('span', {}, label), h('span.n', { class: n <= 5 ? 'bad' : '' }, `${n}% left`), when ? h('span.reset', {}, `R${when}`) : null]);
}
const now = (w) => (w.resetsAt && w.resetsAt <= Date.now() ? 0 : Math.min(100, w.used));
const group = (g, provider, big) => [g.five_hour && meter('5-hour', g.five_hour.used, g.five_hour.nextReset, provider, big), g.weekly && meter('Weekly', g.weekly.used, g.weekly.nextReset, provider, big)];
// What one account has left, in a few words. Used up means what it means when Duo picks who answers.
function room(a) {
  if (!a.enabled) return { text: 'Off' }; if (!a.signedIn) return { text: a.provider === 'local' ? 'Not running' : 'Signed out' }; if (a.provider === 'local') return { text: 'No limit' };
  const w = (a.usage ? a.usage.windows : []).filter((x) => !x.scope); const block = a.block && !a.block.scope && a.block.until > Date.now() ? a.block.until : 0; const full = w.filter((x) => now(x) >= S.settings.threshold);
  if (block || full.length) { const back = Math.max(block, ...full.map((x) => x.resetsAt || 0)); const m = Math.round((back - Date.now()) / 60000); return { used: 100, bad: true, text: m > 0 ? `back ${m < 60 ? `in ${m} min` : m < 1440 ? `in ${Math.round(m / 60)} h` : until(back)}` : 'out' }; }
  if (!w.length) return { text: 'No numbers yet' };
  const used = Math.max(...w.map(now)); return { used, text: `${100 - Math.round(used)}% left` };
}
// Bottom left: a line for each account, and under them the limits of all accounts together, or of the one the pointer or keyboard is on.
// Every set sits in the same place, so nothing moves while going from one to the other.
let peek = null;
const limit = (label, used, reset) => h('div.row.small', {}, h('span', {}, label), h('b', { class: used >= 95 ? 'bad' : '' }, `${100 - Math.round(used)}% left`), used > 0 && reset > Date.now() ? h('span.dim.grow.cut', {}, `resets ${/^\d/.test(until(reset)) ? 'in ' : ''}${until(reset)}`) : null);
function meters() {
  const on = S.accounts.filter((a) => a.enabled && a.signedIn && a.provider !== 'local' && a.usage).length; const c = S.combined.all;
  const set = (id, cls, name, body) => h('div.set-of', { class: `${cls} ${peek === id ? 'on' : ''}`, 'data-of': id || '' }, h('b.whose.cut', {}, name), body);
  return h('div.sets', {}, set(null, 'plain', on > 1 ? `All ${on} plans together` : 'Usage', [c.five_hour && limit('5-hour', c.five_hour.used, c.five_hour.nextReset), c.weekly && limit('Weekly', c.weekly.used, c.weekly.nextReset)]),
    S.accounts.map((a) => set(a.id, tint(a), a.name, a.signedIn && a.usage && a.usage.windows.length ? a.usage.windows.map((x) => limit(x.label, now(x), x.resetsAt)) : h('div.small.dim', {}, room(a).text))));
}
function look(id) { peek = id; for (const e of document.querySelectorAll('.set-of')) e.classList.toggle('on', e.dataset.of === (id || '')); }
// Watched on the document because the sidebar is often redrawn under the pointer.
const unlook = () => { if (peek && !$('.totals .each:hover') && !$('.totals .each :focus-visible')) look(null); };
document.addEventListener('mouseover', unlook); document.documentElement.addEventListener('mouseleave', unlook);
const mark = (a, size) => (a.provider === 'local' ? h('i.dot.local.tall') : disc(room(a).used ?? null, size, a.provider));
const each = () => h('div.each', {}, S.accounts.map((a) => { const r = room(a); return h('button.row', { class: `${tint(a)} ${!a.enabled || !a.signedIn ? 'off' : ''}`, 'data-id': a.id, onmouseenter: () => look(a.id), onfocus: () => look(a.id), onblur: () => look(null), onclick: (e) => { e.stopPropagation(); view = 'accounts'; draw(); const el = document.querySelector(`.acct[data-id="${a.id}"]`); if (el) el.scrollIntoView({ block: 'center' }); } }, mark(a, 18), h('span.grow.cut', {}, a.name), h('span.small', { class: r.bad ? 'bad' : 'dim' }, r.bad && r.text !== 'out' ? h('span.out', {}, 'out, ') : null, r.text)); }));
// The accounts in order as moons, for the start screen.
const lineUp = () => h('div.line-up', {}, S.accounts.map((a) => h('span', { class: `${tint(a)} ${!a.enabled || !a.signedIn ? 'off' : ''}`, title: `${a.name}: ${room(a).text}`, role: 'img', 'aria-label': `${a.name}: ${room(a).text}` }, mark(a, 26))));

// ---- sidebar ----
// Only what changed places is replaced: the search box stays, so typing in it goes on.
function side() {
  unlook(); const el = $('#side');
  const keep = $('.projects') ? $('.projects').scrollTop : 0; const n = S.accounts.filter((a) => a.enabled && a.signedIn).length;
  const next = [h('div.drag'),
    Chats.tabs(), h('nav', {}, Chats.fresh(), Chats.code() ? h('button', { onclick: projectMenu, 'aria-haspopup': 'menu' }, 'Open project…') : null, h('button', { class: view === 'agents' ? 'on' : '', title: 'Helpers your chats have handed work to', onclick: () => show('agents') }, h('span.grow', {}, 'Agents'), S.agents ? h('span.tag', {}, `${S.agents} working`) : null), h('button', { class: view === 'settings' ? 'on' : '', onclick: () => show('settings') }, 'Settings')),
    Chats.finder(), h('div.projects', {}, Chats.list()),
    h('div.totals.plain', { onclick: () => { view = 'accounts'; draw(); } }, h('button.row', { title: 'Accounts and usage' }, h('b.grow.small', {}, 'Accounts'), h('span.small.dim', {}, n ? `${n} active` : 'Add one')), S.accounts.length ? [each(), meters()] : null)];
  if (el.children.length === next.length) next.forEach((x, i) => { if (el.children[i] !== x) el.children[i].replaceWith(x); }); else el.replaceChildren(...next);
  $('.projects').scrollTop = keep;
}
const projectMenu = (e) => menu(e.currentTarget, [{ name: 'Choose a folder…', go: openProject }, { name: 'Import from Claude Code…', note: 'Projects and chats already on this Mac', go: Import.open }]);
async function openProject() { const p = await call('addProject'); if (p) newChat(p.id); }
// Without a project it starts in no folder, on the main account or the next one with usage left.
// A new chat is not in the list until something is sent, and there is only one: what was typed in it moves along.
let making = null;
async function newChat(pid) {
  if (!S.accounts.length) { view = 'chat'; go(null); return; }
  if (making) { await making; return; }
  const t = thread(); if (t && t.fresh && (pid ? t.projectId === pid : project().loose)) { if (view !== 'chat') show('chat'); $('textarea.say')?.focus(); return; }
  making = (async () => {
    const old = S.threads.find((x) => x.fresh); const box = $('textarea.say'); if (old && old.id === cur && box) draft().text = box.value; const typed = old && drafts.get(old.id);
    const made = await call('newThread', pid || null, t && pid ? { model: t.model, effort: t.effort, mode: t.mode } : {}); if (!made) return; S = await call('state'); if (typed) { drafts.delete(old.id); drafts.set(made, typed); } await go(made);
  })();
  try { await making; } finally { making = null; } $('textarea.say')?.focus();
}
async function remove(id) { if (await call('deleteThread', id) && id === cur) go(null); }
async function rename(id) { if (id !== cur || view !== 'chat') await go(id); const i = $('input.title'); if (i) { i.focus(); i.select(); } }
const copy = async (text) => { await call('copy', text); toast('Copied'); };
// `at`: the message to show, with `words` marked in it.
async function go(id, at, words) {
  if (editing) unedit(); const box = $('textarea.say'); if (box && cur) drafts.set(cur, { ...drafts.get(cur), text: box.value });
  Media.close(); cur = id; Chats.reveal(id); Dictate.left(); Talk.left(); view = 'chat'; localStorage.chat = id || ''; nodes.clear(); streams.clear(); fileCache = {}; entries = id ? await call('entries', id) || [] : []; draw(true);
  const el = at && nodes.get(at); if (el && cur === id) { stuck = false; el.scrollIntoView({ block: 'center' }); Find.open(words, el); }
}

// ---- transcript ----
const diffView = (d) => h('div.diff', {}, d.split('\n').slice(0, 1500).map((l) => h('div', { class: l[0] === '+' ? 'a' : l[0] === '-' ? 'd' : l.startsWith('@@') ? 'h' : '' }, l || ' ')));
function fileChips(list, drop) {
  return h('div.files', {}, list.map((f, i) => { const n = f.path.split('/').pop(); const isImg = /\.(png|jpe?g|gif|webp)$/i.test(n); const el = isImg && thumbs.get(f.path) ? h('img', { src: thumbs.get(f.path), alt: n, title: n }) : h('span', { title: f.path }, n);
    if (isImg && !thumbs.has(f.path)) { thumbs.set(f.path, null); call('thumb', f.path).then((u) => { if (u) { thumbs.set(f.path, u); el.replaceWith(h('img', { src: u, alt: n, title: n })); } }); }
    return drop ? h('button', { title: `Remove ${n}`, onclick: () => drop(i) }, el, ' ×') : el; }));
}
const sent = (list) => { const seen = list.filter((f) => Media.isMedia(f.path)); const rest = list.filter((f) => !Media.isMedia(f.path)); return [seen.length ? Media.gallery(seen.map((f) => f.path)) : null, rest.length ? fileChips(rest) : null]; };
// Two accounts meeting, drawn like the icon. The one that ran out is empty.
function meeting(e) {
  const from = tintBy(e.fromId, e.fromProvider); const to = tintBy(e.toId, e.provider); const lens = 'M45.5 5.2A29.2 29.2 0 0 1 45.5 54.8A29.2 29.2 0 0 1 45.5 5.2Z'; const local = /local/.test(from + to);
  return svg('svg', { class: 'pair', width: 92, height: 60, viewBox: '0 0 92 60', 'aria-hidden': 'true' }, svg('g', { class: from }, svg('circle', { class: e.why === 'limit' ? 'gone' : 'disc-on', cx: 30.5, cy: 30, r: 28.4 })), svg('g', { class: `${to} in` }, svg('circle', { class: 'disc-on', cx: 60.5, cy: 30, r: 29.2 })),
    local ? svg('g', {}, svg('path', { class: `${from} half`, d: lens })) : svg('path', { class: 'lens', d: lens }));
}
const step = (e) => [h('i.mark', { class: e.status === 'ok' ? '' : e.status }), h('b', {}, e.name), h('code.grow.cut.dim', {}, e.title.split('\n')[0]), e.status !== 'ok' ? h('span.small.dim', {}, { running: 'Running', error: 'Failed', stopped: 'Stopped' }[e.status]) : null];
function show(v) { const box = $('textarea.say'); if (box && cur) drafts.set(cur, { ...drafts.get(cur), text: box.value }); view = v; draw(); }
// Who wrote an answer: the model and the account.
function byline(e) {
  const a = S.accounts.find((x) => x.id === e.accountId); const name = e.by || ((a && S.models[keyOf(a)]) || []).find((x) => x.id === e.model)?.name || '';
  return [a && a.provider === 'local' ? short(name) : name, a ? a.name : ''].filter(Boolean).join(' · ');
}
// Local models that come in several builds have the build in their name. The menu shows it, a button has no room for it.
const short = (name) => name.replace(/ \([^()]*\)$/, '');
// Under a run of answers only the last one says who wrote it. The newest answer can also be asked for again.
function feet() {
  $('.again')?.remove(); if (S.running[cur]) return; for (const x of document.querySelectorAll('.md.new')) x.classList.remove('new');
  const i = entries.findLastIndex((e) => e.type === 'user'); if (i < 0) return; const mine = entries[i]; const e = entries.slice(i + 1).findLast((x) => ['assistant', 'error', 'notice'].includes(x.type)); const el = e && nodes.get(e.id); if (!el) return;
  (el.querySelector(':scope>.foot') || el).append(h('button.again', { title: 'Asks the same again and replaces this answer. Changes to files stay.', onclick: () => call('redo', cur, mine.id, mine.text, mine.files || []) }, 'Try again'));
}
// Changing an earlier message: it goes back in the box, and sending it replaces everything from there on.
let editing = null;
function edit(e) {
  if (S.running[cur]) { toast('Wait until this reply is finished, or stop it first.'); return; }
  const box = $('textarea.say'); if (!box) return; const d = draft(); editing = { chat: cur, id: e.id, was: editing ? editing.was : { text: box.value, files: d.files } }; box.value = e.text; d.text = e.text; d.files = [...(e.files || [])]; drawFiles(); dock(); box.focus();
}
function unedit() { const x = editing; editing = null; drafts.set(x.chat, x.was); if (x.chat !== cur) return; const box = $('textarea.say'); if (box) { box.value = x.was.text; drawFiles(); dock(); } }
function entryView(e) {
  if (e.type === 'user') return h('div.user', {}, e.text, e.files && e.files.length ? sent(e.files) : null, h('div.foot', {}, h('button', { title: 'Copy this message', onclick: () => copy(e.text) }, 'Copy'), h('button', { title: 'Change this message and ask again from here', onclick: () => edit(e) }, 'Edit')));
  if (e.type === 'assistant') { const el = md(e.text); const refs = Media.refs(e.text); if (refs.length) el.append(Media.gallery(refs, 'large')); el.append(h('div.foot', {}, h('span.by', {}, [byline(e), e.speed ? pace(e.speed) : ''].filter(Boolean).join(' · ')), h('button', { title: 'Copy this answer', onclick: () => copy(e.text) }, 'Copy'))); return el; }
  if (e.type === 'thinking') return h('details.think', {}, h('summary', {}, 'Thinking'), md(e.text));
  if (e.type === 'switch') return h('div.switch', {}, meeting(e), h('span.said', {}, h('span', {}, { limit: `${e.from} ran out. Now on `, back: 'Back to ', model: 'Now on ' }[e.why]), h('span', {}, h('b', {}, e.to), ` · ${e.model}`)));
  if (e.type === 'error') return h('div.error', { role: 'alert' }, e.text);
  if (e.type === 'notice') return h('div.notice', {}, e.text);
  if (e.type === 'tool') return h('details.step', {}, h('summary', {}, step(e)), h('div.body', {}, e.diff ? diffView(e.diff) : null, !e.diff && e.title.includes('\n') ? h('pre.out', {}, e.title) : null, e.detail ? h('pre.out', {}, e.detail) : null, e.output ? h('pre.out', {}, e.output) : e.diff || e.detail ? null : h('span.dim', {}, 'No output')));
  if (e.type === 'helper') return h('details.step', {}, h('summary', {}, h('i.mark', { class: e.status === 'ok' ? '' : e.status }), h('i.dot', { class: tint(S.accounts.find((a) => a.name === e.account && a.provider === e.provider) || { provider: kindOf(e.provider) }) }), h('b.cut', {}, `Agent: ${e.title}`), h('span.grow.cut.dim', {}, [e.model, e.account].filter(Boolean).join(' · ')), h('span.small.dim', {}, e.status === 'running' ? `Working, ${e.steps.length} step${e.steps.length === 1 ? '' : 's'}` : { ok: 'Done', error: 'Failed', stopped: 'Stopped' }[e.status])),
    h('div.body', {}, h('p.dim', { style: 'white-space:pre-wrap;margin-top:0' }, e.task), e.steps.map((s) => h('div.row.small', {}, step(s))), e.media ? Media.gallery(e.media) : null, e.text ? md(e.text) : null));
  return h('div');
}
const nearEnd = () => { const l = $('.log'); return !l || l.scrollHeight - l.scrollTop - l.clientHeight < 90; };
const toEnd = () => { const l = $('.log'); if (l) l.scrollTop = l.scrollHeight; stuck = true; };
// Whoever is reading the newest message keeps seeing it when the window or the message box changes size.
let stuck = true; const sized = new ResizeObserver(() => { if (stuck) toEnd(); });
// Entries sit in sections, one per turn of an account, so the page takes the colour of whoever is answering.
function section(e, live) {
  if ($('.log.start')) { $('.log').classList.remove('start'); $('.log>.empty')?.remove(); }
  const col = $('.log .items'); let s = col.lastElementChild;
  const id = e && (e.type === 'switch' ? e.toId : e.accountId); const provider = e && e.provider && kindOf(e.provider); const known = provider && ['switch', 'assistant', 'thinking'].includes(e.type);
  const same = s && (!s.who || !known || (s.who.provider === provider && (!s.who.id || !id || s.who.id === id)));
  if (!s || (e && e.type === 'switch') || !same) {
    const old = s; if (old && !old.who && e.fromProvider) { old.who = { id: e.fromId, provider: e.fromProvider }; old.className = `turn ${tintBy(e.fromId, e.fromProvider)}`; } // it ran out before it said anything
    s = h('section.turn'); s.className = `turn ${speaker(thread())}`; col.append(s);
    if (live && old && e.type === 'switch' && !matchMedia('(prefers-reduced-motion: reduce)').matches) { col.style.background = getComputedStyle(old).backgroundColor; s.fresh = true; s.addEventListener('animationend', (ev) => { if (ev.target === s) { s.fresh = false; s.classList.remove('fresh'); col.style.background = ''; } }); }
  }
  if (known && (!s.who || !s.who.id)) { s.who = { id: id || null, provider }; s.className = `turn ${tintBy(id, provider)}`; }
  if (s.fresh) s.classList.add('fresh');
  return s;
}
function headTint() { const l = $('.log'); const head = $('#main>header'); if (!l || !head) return; const top = l.getBoundingClientRect().top + 4; const all = $('.items').children; let i = all.length - 1; while (i > 0 && all[i].getBoundingClientRect().top > top) i -= 1; const c = all[i] ? all[i].className.replace(/\b(turn|fresh)\b/g, '').trim() : ''; if (head.className !== c) head.className = c; }
const headSoon = () => { if (!headSoon.on) { headSoon.on = true; requestAnimationFrame(() => { headSoon.on = false; headTint(); }); } };
function putEntry(e, live, all) {
  if (!$('.log .items')) return; const stick = !all && nearEnd(); let g = null;
  const el = entryView(e); el.entry = e; const old = nodes.get(e.id);
  if (Steps.joins(e)) el.open = Steps.level() === 'full'; if (old) { if (Steps.joins(e)) el.open = old.open; else if (old.open) el.open = true; const b = old.querySelector('.body'); const top = b ? b.scrollTop : 0; old.replaceWith(el); if (top) el.querySelector('.body').scrollTop = top; g = el.closest('.steps'); } else { const s = e.streamId && streams.get(e.streamId); if (s) { s.el.replaceWith(el); streams.delete(e.streamId); g = el.closest('.steps'); } else if (Steps.joins(e)) g = Steps.add(section(e, live), el); else section(e, live).append(el); }
  if (g) { if (all) all.add(g); else Steps.paint(g, Media.gallery); }
  if (e.type === 'assistant') { if (live && S.running[cur]) el.classList.add('new'); let b = el.previousElementSibling; while (b && !b.matches('.user,.md')) b = b.previousElementSibling; if (b && b.matches('.md') && b.querySelector(':scope>.foot')) b.querySelector(':scope>.foot').hidden = true; }
  nodes.set(e.id, el); if (stick) toEnd(); headSoon(); if (live) { Find.again(); if (!S.running[cur]) feet(); }
}
// The open chat was continued in Claude Code: add what is new, or show it afresh when its past changed too.
function catchUp(list, id) {
  if (id !== cur) return; const old = entries; entries = list; if (view !== 'chat' || !$('.log .items')) return;
  if (old.every((e, i) => list[i] && list[i].id === e.id)) { list.forEach((e, i) => { if (!old[i] || JSON.stringify(old[i]) !== JSON.stringify(e)) putEntry(e, true); }); return; }
  const box = $('textarea.say'); const at = document.activeElement === box && box.selectionStart; const log = $('.log'); const top = nearEnd() ? null : log.scrollTop; if (box) draft().text = box.value; draw(true); if (at !== false) { $('textarea.say').focus(); $('textarea.say').selectionStart = at; } if (top != null) $('.log').scrollTop = top;
}
function delta(m) {
  if (m.threadId !== cur || !$('.log .items')) return;
  let s = streams.get(m.id);
  if (!s) { s = { text: '', el: m.kind === 'thinking' ? h('details.think', {}, h('summary', {}, 'Thinking…'), h('div')) : h('div.md') }; streams.set(m.id, s); if (m.kind === 'thinking') Steps.paint(Steps.add(section(), s.el), Media.gallery); else section().append(s.el); }
  s.text += m.text;
  if (!s.wait) s.wait = requestAnimationFrame(() => { s.wait = null; const stick = nearEnd(); if (m.kind === 'thinking') s.el.lastChild.textContent = s.text; else s.el.replaceChildren(...md(s.text).childNodes); if (stick) toEnd(); });
}
function askView({ id, ask }) {
  const answer = (a) => call('answer', id, a); const from = ask.from ? h('div.small.dim', {}, ask.from) : null;
  if (ask.type === 'switch') return h('div.ask', {}, h('b', {}, ask.text), h('span', {}, ask.wait ? `Load ${ask.model} now anyway?` : `Carry on with ${ask.to} using ${ask.model}?`, ask.note ? h('div.small.dim', {}, ask.note) : null), h('div.row', {}, h('button.primary', { onclick: () => answer({ decision: 'allow' }) }, ask.wait ? 'Load it anyway' : 'Switch and continue'), h('button.line', { onclick: () => answer({ decision: 'deny' }) }, ask.other ? `Skip to ${ask.other}` : 'Stop here')));
  if (ask.type === 'plan') return h('div.ask', {}, from, h('b', {}, 'Plan ready'), h('div.scroll', {}, md(ask.plan)), h('div.row', {}, h('button.primary', { onclick: () => { call('setThread', cur, { mode: 'edits' }); answer({ decision: 'allow' }); } }, 'Approve and start'), h('button.line', { onclick: () => answer({ decision: 'deny', message: 'Keep planning. Ask me what to change.' }) }, 'Keep planning')));
  if (ask.type === 'question') {
    const picks = {}; const other = {};
    const box = h('form.ask', { onsubmit: (ev) => { ev.preventDefault(); const out = {}; for (const q of ask.questions) { out[q.id] = [...(picks[q.id] || []), ...(other[q.id] ? [other[q.id]] : [])]; if (!out[q.id].length) { toast('Answer each question first.'); return; } } answer({ decision: 'allow', answers: out }); } }, from,
      ask.questions.map((q) => h('div.opts', {}, h('b', {}, q.question), q.options.map((o) => h('label.opt', {}, h('input', { type: q.multi ? 'checkbox' : 'radio', name: q.id, onchange: (ev) => { const l = picks[q.id] || []; picks[q.id] = q.multi ? (ev.target.checked ? [...l, o.label] : l.filter((x) => x !== o.label)) : [o.label]; } }), h('span', {}, o.label, o.description ? h('div.small.dim', {}, o.description) : null))), q.other ? h('input.field', { type: q.secret ? 'password' : 'text', placeholder: 'Something else…', 'aria-label': `Other answer: ${q.question}`, oninput: (ev) => { other[q.id] = ev.target.value.trim(); if (!q.multi && other[q.id]) { picks[q.id] = []; box.querySelectorAll('input[type=radio]').forEach((r) => { if (r.name === q.id) r.checked = false; }); } } }) : null)),
      h('div.row', {}, h('button.primary', { type: 'submit' }, 'Send answer'), h('button.line', { type: 'button', onclick: () => answer({ decision: 'deny', message: 'The user skipped this question. Use your best judgment.' }) }, 'Skip')));
    return box;
  }
  return h('div.ask', {}, from, h('b', {}, ask.name === 'Command' || ask.name === 'Bash' ? 'Run this command?' : `Allow ${ask.name}?`), h('div.scroll', {}, h('pre.out', {}, ask.title), ask.diff ? diffView(ask.diff) : null, ask.detail ? h('pre.out', {}, ask.detail) : null), ask.reason ? h('span.small.dim', {}, ask.reason) : null,
    h('div.row', {}, h('button.primary', { onclick: () => answer({ decision: 'allow' }) }, 'Allow once'), ask.canAlways ? h('button.line', { onclick: () => answer({ decision: 'always' }) }, 'Allow for this chat') : null, h('button.line', { onclick: () => answer({ decision: 'deny' }) }, 'Don’t allow')));
}

// ---- menus ----
function menu(at, items) {
  const p = $('#pop'); if (!p.hidden && p.at === at) { p.hidden = true; return; }
  p.at = at; p.replaceChildren(...items.map((i) => (i.head ? h('h4', {}, i.dot ? h('i.dot', { class: i.dot }) : null, h('span.cut', { title: i.head }, i.head)) : h('button', { class: `${i.on ? 'on' : ''} ${i.sub ? 'sub' : ''}`, title: i.name, disabled: i.off, onclick: () => { p.hidden = true; i.go(); } }, i.dot ? h('i.dot', { class: i.dot }) : null, h('span', {}, h('span.name', {}, i.name), i.note ? h('small', {}, i.note) : null), i.on ? '✓' : null))));
  p.hidden = false; const r = at.getBoundingClientRect(); const q = p.getBoundingClientRect();
  p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - q.width - 8))}px`; p.style.top = `${r.top > innerHeight / 2 ? Math.max(8, r.top - q.height - 6) : Math.min(innerHeight - q.height - 8, r.bottom + 6)}px`; (p.querySelector('.on') || p.querySelector('button:enabled'))?.focus({ preventScroll: false });
}
document.addEventListener('mousedown', (e) => { const p = $('#pop'); if (!p.hidden && !p.contains(e.target) && !(p.at && p.at.contains(e.target))) p.hidden = true; });
document.addEventListener('keydown', (e) => {
  const p = $('#pop');
  if (e.key === 'Escape') { if (!p.hidden) { p.hidden = true; p.at?.focus?.(); } else if (S && view === 'chat' && $('#modal').hidden) { if (S.running[cur]) call('stop', cur); else if (editing) unedit(); } }
  if (!p.hidden && ['ArrowDown', 'ArrowUp'].includes(e.key) && p.contains(document.activeElement)) { e.preventDefault(); const l = [...p.querySelectorAll('button:enabled')]; l[(l.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length]?.focus(); }
});
const MODES = { ask: ['Asks first', 'Asks before it changes files'], edits: ['Can edit files', 'Edits this project freely, asks for riskier steps'], plan: ['Plan only', 'Looks around and writes a plan'], full: ['Full access', 'Never asks. Can change anything on this Mac'] };
const findModel = (m) => m && (S.models[m.provider] || []).find((x) => x.id === m.id);
function activeModel(t) { if (t.model) return { key: t.model.provider, provider: kindOf(t.model.provider), m: findModel(t.model) || { name: t.model.id, efforts: [] } }; const a = S.accounts.find((x) => x.id === t.startWith && x.enabled && x.signedIn) || S.accounts.find((x) => x.enabled && x.signedIn); if (!a) return { key: 'claude', provider: 'claude', m: null }; const l = S.models[keyOf(a)] || []; return { key: keyOf(a), provider: a.provider, m: l.find((x) => x.id === S.settings.fallbackModels[keyOf(a)]) || l.find((x) => x.isDefault) }; }
const onMac = (key) => { const a = S.accounts.find((x) => x.provider === 'local' && keyOf(x) === key); return !!a && /^https?:\/\/(localhost|127\.|\[::1\])/.test(a.url || ''); };
const rows = (p, keep, chosen, pick) => (S.models[p] || []).filter(keep).map((m) => ({ name: m.name, sub: true, note: m.loaded ? 'Loaded' : null, off: !ready(p), on: chosen && chosen.provider === p && chosen.id === m.id, go: () => pick({ provider: p, id: m.id }) }));
const modelItems = (chosen, pick) => sources().flatMap((p) => [{ dot: kindOf(p) === 'local' ? tintOf(p) : p, head: ready(p) ? sourceName(p) + (onMac(p) ? ', on this Mac' : '') : `${sourceName(p)} (${kindOf(p) === 'local' ? 'not running' : 'no account signed in'})` }, ...rows(p, (m) => !m.older, chosen, pick), ...((S.models[p] || []).some((m) => m.older) ? [{ head: `Older ${sourceName(p)} models` }, ...rows(p, (m) => m.older, chosen, pick)] : [])]);
const set = (c) => call('setThread', cur, c);
// An account chosen for one company says nothing about another's models, so it is let go when the model moves there.
function modelMenu(at) {
  const t = thread(); const start = S.accounts.find((a) => a.id === t.startWith); const usual = activeModel({ startWith: 'auto' }).m;
  menu(at, [{ name: 'Automatic', note: `Your first account’s usual model${usual ? `, ${usual.name}` : ''}`, on: !t.model, go: () => set({ model: null, startWith: 'auto' }) }, ...modelItems(t.model, (model) => set({ model, ...(start && keyOf(start) !== model.provider ? { startWith: 'auto' } : {}) }))]);
}
// Who answers the next message, as the app works it out from what is left: not always what was chosen.
function answers(t) {
  const n = t.next || {}; const a = S.accounts.find((x) => x.id === n.id); const c = activeModel(t); if (!a) return { ...c, a: null, name: c.m ? c.m.name : 'Choose model' };
  const l = S.models[keyOf(a)] || []; return { key: keyOf(a), provider: a.provider, a, name: n.model, m: l.find((x) => x.id === n.modelId) || l.find((x) => x.isDefault) || null };
}
// Why it is not the first choice, or nobody at all.
function outNote(t) {
  const n = t.next || {}; const out = n.out || []; if (!n.id && n.reason === 'local') return 'Not running'; if (!n.id && n.reason === 'none') return 'No account is ready';
  if (!n.id) { const back = Math.min(...out.map((x) => x.until).filter(Boolean)); return `Used up${Number.isFinite(back) ? `, back ${/^\d/.test(until(back)) ? 'in ' : ''}${until(back)}` : ''}`; }
  if (out.length) return out.length > 2 ? `${out.length} accounts are used up` : `${out.map((x) => x.name).join(' and ')} ${out.length > 1 ? 'are' : 'is'} used up`;
  return n.missing && t.model ? `no ${sourceName(t.model.provider)} account is ready` : '';
}
// Which plan pays. Only a button when there is something to choose: never for a local model, and not with a single plan.
function accountChip(t, w) {
  const note = outNote(t); if (w.provider === 'local') return note ? h('span.cut.via', {}, note) : null;
  const plans = S.accounts.filter((a) => a.enabled && a.signedIn && a.provider !== 'local'); const own = t.model ? plans.filter((a) => keyOf(a) === t.model.provider) : plans; const kind = t.model ? `${sourceName(t.model.provider)} ` : ''; const start = own.find((a) => a.id === t.startWith);
  if (plans.length < 2 && !note) return null; const says = w.a ? ['on ', h('b', {}, w.a.name), note ? ` (${note})` : ''] : note; const full = w.a ? `Answers next: ${w.a.name}${note ? ` (${note})` : ''}` : note;
  if (own.length < 2) return h('span.cut.via', { title: full }, says);
  return h('button.cut.planbtn', { title: full, onclick: (e) => menu(e.currentTarget, [{ name: 'Automatic', note: S.settings.switchMode === 'off' ? `Your first ${kind}account` : 'Goes down your account list when one runs out', on: !start, go: () => set({ startWith: 'auto' }) }, { head: `Start with this ${kind}account` }, ...own.map((a) => ({ name: a.name, dot: tint(a), note: `${room(a).bad && room(a).text !== 'out' ? 'Out, ' : ''}${room(a).text}`, on: a === start, go: () => set({ startWith: a.id }) }))]) }, says);
}
// Effort and agents: set once in a while, so they wait behind one button that says what is not as usual.
function moreButton(t, w) {
  const picked = t.helpers && t.helpers.id ? t.helpers : null; const help = findModel(picked); const alone = !!(t.helpers && t.helpers.off); const local = !picked && w.provider === 'local'; const efforts = (w.m && w.m.efforts) || []; const say = (x) => (x === 'xhigh' ? 'Extra high' : x === 'default' ? 'Usual' : x[0].toUpperCase() + x.slice(1));
  const now_ = [t.effort !== 'default' ? `${say(t.effort).toLowerCase()} effort` : '', t.fast && !local && !help ? 'quick agents' : '', help ? `${t.fast ? 'quick ' : ''}agents on ${help.name}` : alone ? 'no agents' : ''].filter(Boolean).join(', ');
  const open = (e) => { const at = e.currentTarget; menu(at, [
    ...(efforts.length || t.effort !== 'default' ? [{ head: 'Effort: how long it thinks first' }, ...['default', ...efforts].map((x) => ({ name: say(x), sub: true, on: t.effort === x, go: () => set({ effort: x }) }))] : []),
    { head: 'Agents: helpers it can hand work to' },
    { name: 'Automatic', sub: true, note: local ? 'Off while this chat uses a local model' : 'It decides. You can also name a model in your message', on: !t.helpers && !(t.fast && !local), go: () => set({ helpers: null, fast: false }) },
    { name: 'Several quick ones', sub: true, off: local, note: local ? 'Choose a model for them first, so nothing leaves this Mac by surprise' : 'Splits bigger jobs between small, fast agents working at the same time', on: !!t.fast && !local, go: () => set({ fast: !t.fast, ...(alone ? { helpers: null } : {}) }) },
    { name: 'One model for all of them…', sub: true, note: help ? `Now ${help.name}` : null, on: !!help, go: () => menu($('.morebtn'), [{ head: 'Hand parts of the work to' }, ...modelItems(picked, (helpers) => set({ helpers })).filter((i) => !i.off)]) },
    { name: 'None', sub: true, note: 'This chat works alone', on: alone, go: () => set({ helpers: { off: true }, fast: false }) }]); };
  return h('button.cut.morebtn', { title: `Effort and agents${now_ ? `: ${now_}` : ''}`, 'aria-haspopup': 'menu', onclick: open }, 'More', now_ ? [' ', h('b', {}, now_)] : '');
}
const pace = (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)} tokens per second`;

// ---- chat view ----
function chips() {
  const t = thread(); const w = answers(t); const run = S.running[cur]; const asked = t.model && findModel(t.model);
  const p = project(); const plain = p.loose; /* just chatting: what it may do to files only shows when it is set to something */ const folder = entries.length || plain ? null : h('button.cut', { title: p.loose ? 'This chat has no project folder' : p.path, onclick: (e) => menu(e.currentTarget, [{ name: 'No folder', note: 'Just a chat', on: !!p.loose, go: () => call('setFolder', cur, null) }, { head: 'Work in a project' }, ...S.projects.filter((x) => !x.loose).map((x) => ({ name: x.name, note: x.path, on: x.id === p.id, go: () => call('setFolder', cur, x.id) })), { name: 'Choose a folder…', go: async () => { const made = await call('addProject'); if (made) call('setFolder', cur, made.id); } }]) }, 'Folder ', h('b', {}, p.loose ? 'none' : p.name));
  return h('div.chips', {}, h('button', { title: 'Attach files', 'aria-label': 'Attach files', onclick: async () => attach(await call('pickFiles') || []) }, '＋'), folder,
    plain && t.mode === 'edits' ? null : h('button', { title: 'What it may do without asking you', class: t.mode === 'full' ? 'danger' : '', onclick: (e) => menu(e.currentTarget, Object.entries(MODES).map(([k, [name, note]]) => ({ name, note, on: t.mode === k, go: () => set({ mode: k }) }))) }, h('b', {}, MODES[t.mode][0])),
    h('button.modelbtn.cut', { title: asked && asked.name !== w.name ? `${w.name} answers next. You chose ${asked.name}, which is used again as soon as there is room.` : `Which model answers: ${w.name}`, onclick: (e) => modelMenu(e.currentTarget) }, h('i.dot', { class: w.a ? tint(w.a) : tintOf(w.key) }), h('b', {}, w.provider === 'local' ? short(w.name) : w.name), w.provider === 'local' ? ` on ${sourceName(w.key)}` : ''),
    accountChip(t, w), moreButton(t, w),
    // Send and Stop share a place, and what comes and goes does so on the left: the microphone is never where Stop just was.
    h('span.act', {}, run ? h('button.line', { onclick: send, title: 'Send when this reply ends (Return)' }, 'Queue') : null, Dictate.button(), Talk.button(), run ? h('button.primary.go', { onclick: () => call('stop', cur), title: 'Stop this reply (Esc)' }, 'Stop') : h('button.primary.go', { onclick: () => { if (Date.now() - ended > 500) send(); }, title: 'Send (Return)' }, 'Send')));
}
let ended = 0; // a click meant for Stop must not send what is in the box
const draft = () => { if (!drafts.has(cur)) drafts.set(cur, { text: '', files: [] }); const d = drafts.get(cur); d.files ||= []; return d; };
function attach(list) { draft().files.push(...list); drawFiles(); }
function drawFiles() { const el = $('.pending'); if (el) el.replaceChildren(draft().files.length ? fileChips(draft().files, (i) => { draft().files.splice(i, 1); drawFiles(); }) : ''); }
async function send() {
  if (Dictate.active()) await Dictate.stop();
  const box = $('textarea.say'); const d = draft(); if (!box.value.trim() && !d.files.length) return;
  if (!S.accounts.some((a) => a.enabled && a.signedIn)) { view = 'accounts'; drafts.set(cur, { ...d, text: box.value }); draw(); toast('Add an account or start a local server first.'); return; }
  const text = box.value; const list = d.files; const from = editing && !S.running[cur] ? editing.id : null; if (from) editing = null; drafts.set(cur, { text: '', files: [] }); box.value = ''; drawFiles(); toEnd(); if (from) { dock(); await call('redo', cur, from, text, list); } else await call('send', cur, text, list);
}
async function mentions(box) {
  const m = box.value.slice(0, box.selectionStart).match(/(^|\s)@([^\s@]*)$/); if (!m) { if (mention) { mention = null; $('#pop').hidden = true; } return; }
  const p = project(); fileCache[p.id] ||= await call('files', p.id) || []; const q = m[2].toLowerCase(); const hits = fileCache[p.id].filter((f) => f.toLowerCase().includes(q)).sort((a, b) => a.length - b.length).slice(0, 9); const el = $('#pop');
  if (!hits.length) { el.hidden = true; mention = null; return; }
  const put = (f) => { const at = box.selectionStart; const s = at - m[2].length; box.setRangeText(`${f} `, s, at, 'end'); el.hidden = true; mention = null; box.focus(); };
  el.hidden = true; el.at = null; menu(box, hits.map((f) => ({ name: f, go: () => put(f) }))); box.focus(); mention = () => put(hits[0]);
}
// Messages written while a reply is going on. They stay in sight, and can be changed until they are sent.
function queued(list) {
  const back = async (q) => { const x = await call('unqueue', cur, q.id); if (!x) toast('That message has just been sent.'); return x; };
  return [h('div.row.small', {}, h('b.grow', {}, list.length > 1 ? `${list.length} messages waiting` : 'Message waiting'), h('span.dim', {}, 'Sent when this reply ends'), h('button.line', { title: 'Stop this reply and send now', onclick: () => call('sendNow', cur) }, 'Send now')),
    ...list.map((q) => h('div.waits', {}, h('span.grow.words', { title: q.text }, q.text || 'Attached files', q.files.length ? h('small.dim', {}, ` · ${q.files.length} file${q.files.length > 1 ? 's' : ''}`) : null),
      h('button', { onclick: async () => { const x = await back(q); const b = $('textarea.say'); if (!x || !b) return; b.value = [x.text, b.value].filter(Boolean).join('\n\n'); draft().text = b.value; attach(x.files); b.focus(); } }, 'Edit'), h('button', { title: 'Remove', 'aria-label': 'Remove this message', onclick: () => back(q) }, '×')))];
}
const lasted = (since) => { const s = Math.max(0, Math.floor((Date.now() - since) / 1000)); return s < 3 ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
setInterval(() => { const w = $('.working .time'); const run = S && S.running[cur]; if (w && run && run.began) w.textContent = lasted(run.began); }, 1000);
function dock() {
  const run = S.running[cur]; const w = $('.working'); if (!w) return; const who = speaker(thread()); $('#main').className = who; const end = $('.items').lastElementChild; if (end && !end.who) end.className = `turn ${who}`; headSoon();
  w.replaceChildren(...(run ? [h('i.dot.busy', { class: who }), S.asks.some((a) => a.threadId === cur) ? 'Waiting for your answer' : run.status || 'Working…', h('span.time', { title: 'How long this reply has taken' }, lasted(run.began)), h('span.pace', {}, run.speed ? pace(run.speed) : '')] : []));
  const wait = $('.queue'); const qkey = run ? run.queue.map((q) => q.id).join() : ''; if (wait.dataset.key !== qkey) { const stick = nearEnd(); wait.dataset.key = qkey; wait.replaceChildren(...(qkey ? queued(run.queue) : [])); if (stick) toEnd(); }
  const ed = $('.editing'); ed.hidden = !editing; const head = $('#main>header .where'); if (head) head.textContent = project().loose ? '' : project().name;
  $('.chips').replaceWith(chips()); Talk.draw(); Dictate.shown(); feet();
  const asks = S.asks.filter((a) => a.threadId === cur); const holder = $('.asks'); const key = asks.map((a) => a.id).join();
  if (holder.dataset.key !== key) { const stick = nearEnd(); holder.dataset.key = key; holder.replaceChildren(...asks.map(askView)); if (stick || asks.length) toEnd(); }
}
async function toClaude() {
  const r = await call('openInClaude', cur); if (!r) return;
  toast(`Opening in the Claude app. ${r.part ? 'Replies from other models are not in it. ' : ''}${r.back ? 'What you do there comes back here.' : 'What you do there stays there, because “Keep up with Claude Code” is off.'}`);
}
// A page the assistant made can be looked at right away.
function showPage(file) { Web.wanted(); if (tab !== 'browser') panel('browser'); call('browser', cur, 'go', file); }
const TABS = { changes: 'What was changed in this project', files: 'The files of this project', notes: 'What every chat in this project should know' };
function chat() {
  const t = thread(); const p = project();
  if (!t && !S.accounts.length) return h('div.empty', {}, h('h1', {}, 'Add your first plan'), h('span.dim', {}, 'Sign in to any Claude or ChatGPT plans you have, or use models on this Mac. Duo uses them in the order you choose.'), h('div.venn', {}, addMain()), existing());
  if (!t) { if (!Chats.bare()) { setTimeout(() => { if (view === 'chat' && !thread()) Chats.start(); }, 0); return h('div.empty'); } return h('div.empty', {}, lineUp(), h('h1', {}, 'Open your first project'), h('span.dim', {}, 'A project is a folder on this Mac. Chats in it can read and change its files.'), h('button.primary', { onclick: projectMenu }, 'Open project…')); }
  const hello = entries.length ? null : h('div.empty', {}, lineUp(), h('h1', {}, p.loose ? 'What are you working on?' : `New chat in ${p.name}`), p.loose ? [h('span.dim', {}, 'Just ask, or open a project folder to work on its files.'), h('button.line', { onclick: projectMenu }, 'Open project…')] : h('span.dim', {}, 'It can read and change the files in this folder.'));
  const box = h('textarea.say', { placeholder: p.loose ? 'Ask anything' : 'Ask anything. Type @ to mention a file', 'aria-label': 'Message', value: draft().text, oninput: (e) => { draft().text = e.target.value; mentions(e.target); },
    onkeydown: (e) => { if (e.isComposing) return; if (mention && ['Enter', 'Tab'].includes(e.key)) { e.preventDefault(); mention(); } else if (mention && e.key === 'ArrowDown') { e.preventDefault(); $('#pop button')?.focus(); } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } },
    onpaste: async (e) => { for (const f of e.clipboardData.files) { e.preventDefault(); const path = duo.pathOf(f); if (path) attach([{ path }]); else if (f.type.startsWith('image/')) { const r = new FileReader(); r.onload = async () => { const s = await call('saveImage', r.result); if (s) attach([s]); }; r.readAsDataURL(f); } } } });
  return [h('header', {}, h('input.title', { value: t.title, 'aria-label': 'Chat title', onchange: (e) => set({ title: e.target.value.trim() || 'New chat' }) }), h('span.dim.small.grow.cut.where', { title: p.loose ? '' : p.path }, p.loose ? '' : p.name), h('button', { title: 'How much of the work this chat shows: only the answers, or every step', onclick: (e) => menu(e.currentTarget, [['replies', 'Replies only', 'Hides the steps'], ['folded', 'Folded steps', 'One line for each group of steps'], ['steps', 'Every step', 'A line for each command and file'], ['full', 'Everything', 'Every step with its output']].map(([v, name, note]) => ({ name, note, on: Steps.level() === v, go: async () => { await call('setSettings', { detail: v }); S.settings.detail = v; draw(true); } }))) }, 'Steps'), p.loose ? null : Object.entries(TABS).map(([x, title]) => h('button.totab', { title, onclick: () => panel(x) }, x[0].toUpperCase() + x.slice(1))), h('button.totab', { onclick: () => panel('browser') }, 'Browser'), S.tools.simulator && !p.loose ? h('button.totab', { onclick: () => panel('simulator') }, 'Simulator') : null, S.tools.claudeApp && t.claude ? h('button.toclaude', { title: 'Carry on in the Claude app, for example to make artifacts. What you do there comes back here.', onclick: toClaude }, 'Claude app ↗') : null),
    h('div.log', { class: hello ? 'start' : '', onscroll: () => { stuck = nearEnd(); headSoon(); Media.scrolled(); } }, hello, h('div.items'), h('div.asks')), h('div.dock', {}, h('div.col', {}, h('div.working', { role: 'status' }), h('div.queue'), h('div.editing.row.small', { hidden: true }, h('b', {}, 'Changing an earlier message'), h('span.dim.grow', {}, 'Sending it replaces what came after. Changes to files stay.'), h('button.line', { onclick: () => unedit() }, 'Cancel')), h('div.composer', {}, h('div.pending'), box, Dictate.wave(), h('div.chips'))))];
}

// ---- accounts view ----
const addMain = () => [h('button.primary.claude', { disabled: !S.tools.claude, onclick: () => add('claude') }, h('i.dot.claude'), 'Add Claude account'), h('button.primary.codex', { disabled: !S.tools.codex, onclick: () => add('codex') }, h('i.dot.codex'), 'Add ChatGPT account'),
  h('button.primary.local', { disabled: !S.tools.local, onclick: (e) => menu(e.currentTarget, [{ name: 'LM Studio', note: 'localhost:1234', go: () => addLocal('lmstudio') }, { name: 'Ollama', note: 'localhost:11434', go: () => addLocal('ollama') }, { name: 'Another address…', note: 'A server on this Mac or your network', go: () => { adding = true; loginSheet(); } }]) }, h('i.dot.local'), 'Add local models')];
const existing = () => h('button.line', { onclick: (e) => menu(e.currentTarget, [{ name: 'Codex sign-in on this Mac', note: 'Uses the ChatGPT account your Codex already has', off: !S.tools.codex, go: () => add('codex', true) }, { name: 'Claude Code sign-in on this Mac', note: 'Uses the account the claude command already has', off: !S.tools.claude, go: () => add('claude', true) }]) }, 'Use a sign-in already on this Mac…');
const addButtons = () => h('div.row.adds', {}, addMain(), existing());
let opened = false; // whether the sign-in page has been opened
async function add(p, system) { opened = false; view = 'accounts'; await call('addAccount', p, !!system); draw(); }
let adding = false;
async function addLocal(which) { const id = await call('addLocal', which); if (!id) return false; adding = false; view = 'accounts'; S = await call('state'); draw(); return true; }
function addressSheet(m) {
  if (m.dataset.key === 'address') return; m.dataset.key = 'address'; let url; const close = () => { adding = false; loginSheet(); };
  m.replaceChildren(h('form.sheet.local', { role: 'dialog', 'aria-label': 'Add local models', onsubmit: async (e) => { e.preventDefault(); const b = e.target.querySelector('.primary'); b.disabled = true; if (!await addLocal(url.value)) b.disabled = false; }, onkeydown: (e) => { if (e.key === 'Escape') close(); } }, h('h2', {}, h('i.dot.local'), 'Add local models'), h('p.dim', {}, 'Works with LM Studio, Ollama and other servers that accept Claude-style messages.'),
    url = h('input.field', { placeholder: 'http://localhost:1234', 'aria-label': 'Server address', spellcheck: false }), h('p.small.dim', {}, 'Chats that use this server send it your messages and the project files they read.'), h('div.row', {}, h('button.primary', { type: 'submit' }, 'Add server'), h('button.line', { type: 'button', onclick: close }, 'Cancel'))));
  m.hidden = false; url.focus();
}
const localBody = (a) => {
  const l = S.models[keyOf(a)] || []; const pick = S.settings.fallbackModels[keyOf(a)] || '';
  return h('div.server', {}, h('i.dot.local.tall', { class: tint(a) }), h('span.grow', {}, h('b', {}, 'No usage limit'), h('span.dim', {}, `${a.signedIn ? 'Running' : 'Not running'} · ${l.length} model${l.length === 1 ? '' : 's'}`)),
    l.length ? h('label.small.dim', {}, 'Model ', h('select', { title: (l.find((x) => x.id === pick) || l.find((x) => x.isDefault) || l[0]).name, onchange: (e) => call('setSettings', { fallbackModels: { [keyOf(a)]: e.target.value } }) }, [['', `Automatic (${(l.find((x) => x.isDefault) || l[0]).name})`], ...l.map((x) => [x.id, x.name])].map(([v, n]) => h('option', { value: v, selected: pick === v }, n)))) : null);
};
const reorder = (id, to) => { const ids = S.accounts.map((a) => a.id).filter((x) => x !== id); ids.splice(to, 0, id); return call('order', ids); };
function account(a, i) {
  const blocked = a.block && a.block.until > Date.now() && !a.block.scope; const w = a.usage ? a.usage.windows : [];
  const el = h('div.acct', { 'data-id': a.id, class: `${tint(a)} ${a.enabled ? '' : 'off'}`, ondragover: (e) => { e.preventDefault(); el.classList.add('over'); }, ondragleave: () => el.classList.remove('over'), ondrop: (e) => { e.preventDefault(); const id = e.dataTransfer.getData('text/plain'); if (S.accounts.some((x) => x.id === id)) reorder(id, i); } },
    h('div.place', {}, order(a) ? h('span', { title: `${order(a)}${ { 1: 'st', 2: 'nd', 3: 'rd' }[order(a)] || 'th'} in line` }, String(order(a))) : null, h('span.grip', { draggable: true, title: 'Drag to reorder', ondragstart: (e) => { e.dataTransfer.setData('text/plain', a.id); e.dataTransfer.setDragImage(el, 10, 10); } }, '⠿')),
    h('div', {}, h('div.row', {}, h('i.dot', { class: tint(a) }), h('input.name', { value: a.name, 'aria-label': 'Account name', onchange: (e) => call('setAccount', a.id, { name: e.target.value }) }),
      !a.enabled ? h('span.tag', {}, 'Off') : order(a) === 1 ? h('span.tag', {}, 'Main') : null, a.signedIn ? null : h('span.tag.bad', {}, a.provider === 'local' ? 'Not running' : 'Signed out'), blocked ? h('span.tag.bad', {}, `Out until ${new Date(a.block.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`) : null, a.paying ? h('span.tag.bad', { title: 'This account is past its plan limit and using paid credits' }, 'Using paid credits') : null, h('span.acts', {}, h('button', { disabled: i === 0, title: 'Move up', 'aria-label': `Move ${a.name} up`, onclick: () => reorder(a.id, i - 1) }, '↑'), h('button', { disabled: i === S.accounts.length - 1, title: 'Move down', 'aria-label': `Move ${a.name} down`, onclick: () => reorder(a.id, i + 1) }, '↓'),
      a.signedIn ? null : h('button.primary', { onclick: () => (a.system || a.provider === 'local' ? call('refresh') : call('login', a.id)) }, a.system || a.provider === 'local' ? 'Check again' : 'Sign in'), h('label.row.small', {}, h('input', { type: 'checkbox', checked: a.enabled, onchange: (e) => call('setAccount', a.id, { enabled: e.target.checked }) }), 'Use'), h('button', { onclick: () => call('removeAccount', a.id) }, 'Remove…'))),
    h('div.row.small.dim', {}, h('span.grow.cut', {}, [a.email, a.url, a.plan && `${a.plan[0].toUpperCase()}${a.plan.slice(1)} plan`, a.system && 'shared with this Mac'].filter(Boolean).join(' · ')), h('label', {}, 'Switch to this one ', h('select', { title: 'What happens when the accounts above it run out', onchange: (e) => call('setAccount', a.id, { askFirst: e.target.value === 'ask' }) }, [['auto', 'By itself'], ['ask', 'Ask me first']].map(([v, n]) => h('option', { value: v, selected: (v === 'ask') === !!a.askFirst }, n)))), a.provider === 'local' ? null : h('label', {}, 'Plan size ', h('select', { title: 'How much this plan counts when all accounts are added up', onchange: (e) => call('setAccount', a.id, { size: e.target.value }) }, [['', `Automatic (${{ 1: '$20 plan', 5: '$100 plan', 20: '$200 plan' }[a.weight] || `${a.weight} × a $20 plan`})`], [1, '$20 plan'], [5, '$100 plan'], [20, '$200 plan']].map(([v, n]) => h('option', { value: v, selected: String(a.size || '') === String(v) }, n))))),
    a.twin ? h('div.small', { style: 'color:var(--warn)' }, `This is the same login as ${a.twin}, so it adds no extra usage. Sign out in the browser, or use a private window, then sign in with a different account.`) : null, a.problem && a.signedIn ? h('div.small.dim', {}, `Could not refresh: ${a.problem}`) : null,
    a.provider === 'local' ? localBody(a) : a.signedIn ? h('div.windows', {}, w.length ? w.map((x) => meter(x.label, now(x), x.resetsAt, a.provider, 46)) : h('span.small.dim', {}, 'Usage not available yet')) : null));
  return el;
}
// The usual model of a company: also in Settings, where people look for it.
function usualModel(p) {
  const l = S.models[p] || []; const own = l.find((m) => m.isDefault); const v = S.settings.fallbackModels[p] || '';
  return h('label.set', {}, h('span', {}, `${NAME[p]} model`, h('div.small.dim', {}, `For new chats, and when a chat moves to ${NAME[p]}.`)), h('select', { 'aria-label': `${NAME[p]} model`, onchange: (e) => call('setSettings', { fallbackModels: { [p]: e.target.value } }) }, [['', own ? `Automatic (${own.name})` : 'Automatic'], ...l.map((m) => [m.id, m.name])].map(([o, n]) => h('option', { value: o, selected: o === v }, n))));
}
function accountsPage() {
  const s = S.settings; const sel = (k, opts, v = s[k], save = (x) => call('setSettings', { [k]: x })) => h('select', { onchange: (e) => save(e.target.value) }, opts.map(([o, n]) => h('option', { value: o, selected: String(o) === String(v) }, n))); const row = (n, d, c) => h('label.set', {}, h('span', {}, n, h('div.small.dim', {}, d)), c);
  const c = S.combined; const some = (g) => g.five_hour || g.weekly; const both = some(c.claude) && some(c.codex);
  return [h('header', {}, h('b.grow', {}, 'Accounts'), h('button', { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; await call('refresh'); b.disabled = false; } }, 'Refresh usage'), h('button', { onclick: () => { view = 'chat'; draw(true); } }, 'Back to chat')),
    h('div.page', {}, h('div.col', {}, some(c.all) ? [h('h2', {}, 'All accounts together'), h('div.sum', {}, h('div.plain', {}, h('b', {}, both ? 'Everything' : 'Combined'), group(c.all, null, 40)), both ? h('div.claude', {}, h('b', {}, h('i.dot.claude'), 'Claude'), group(c.claude, 'claude', 40)) : null, both ? h('div.codex', {}, h('b', {}, h('i.dot.codex'), 'ChatGPT'), group(c.codex, 'codex', 40)) : null), h('p.small.dim', {}, 'An estimate, weighted by plan size. Each account’s own numbers are below and come straight from its provider.')] : null,
      h('h2', {}, 'Your accounts, in order'), S.accounts.length ? h('p.small.dim', {}, 'The first one is your main account. When it runs out, the next one down takes over. Local models never run out, so put them last to use them as a backup.') : h('p.dim', {}, 'Sign in to any Claude or ChatGPT plans you have.'), h('div.stack', {}, S.accounts.map(account)), addButtons(),
      h('h2', {}, 'Switching'), row('When an account runs out', 'The next account gets the whole conversation. Each account above says whether to ask you first.', sel('switchMode', [['auto', 'Carry on with the next one'], ['off', 'Stop']])), row('Who goes next', 'When you chose a model, other accounts that have it can go first, before a chat moves to another company.', sel('switchOrder', [['model', 'Same model first'], ['strict', 'Exactly my order']])), row('Count an account as used up at', 'A lower number moves new messages on before the limit interrupts one.', sel('threshold', [[100, '100%'], [95, '95%'], [90, '90%'], [80, '80%']], s.threshold, (x) => call('setSettings', { threshold: Number(x) }))), usualModel('claude'), usualModel('codex')))];
}
function loginSheet() {
  const l = S.login; const m = $('#modal'); if (!l && adding) { addressSheet(m); return; } if (!l) { m.hidden = true; m.dataset.key = ''; return; } const key = JSON.stringify([l, opened]); if (m.dataset.key === key) return; m.dataset.key = key; const more = S.accounts.some((a) => a.provider === l.provider && a.id !== l.accountId); const hidden_ = more && S.privateBrowser; let code;
  const open = (how) => async () => { await call('openLogin', how); if (how === 'copy') toast('Sign-in link copied'); opened = true; loginSheet(); }; const quit = async () => { opened = false; await call('cancelLogin'); };
  m.replaceChildren(h('div.sheet', { class: tintBy(l.accountId, l.provider), role: 'dialog', 'aria-label': 'Sign in' }, h('h2', {}, h('i.dot', { class: tintBy(l.accountId, l.provider) }), `Sign in to ${NAME[l.provider]}`), l.error ? [h('div.error', {}, l.error), h('div.row', {}, h('button.primary', { onclick: () => call('login', l.accountId) }, 'Try again'), h('button.line', { onclick: quit }, 'Cancel'))]
    : !l.ready ? [h('p.dim', {}, 'Preparing the sign-in page…'), h('div', {}, h('button.line', { onclick: quit }, 'Cancel'))]
      : [h('p', {}, `Sign in on ${NAME[l.provider]}’s own page. Duo never sees your password.`), more ? h('p.dim', {}, hidden_ ? 'It opens in a private window, because your browser may still be signed in to your other account.' : 'Your browser may still be signed in to your other account. Sign out there first, or paste the link into a private window.') : null,
        h('div.row', {}, h('button', { class: opened ? 'line' : 'primary', onclick: open(hidden_ ? 'private' : 'browser') }, opened ? 'Open it again' : 'Open the sign-in page'), h('button.line', { onclick: quit }, 'Cancel')), opened ? h('p.dim.small', { role: 'status' }, 'Waiting for you to finish in the browser…') : null,
        h('details.small', { open: loginSheet.more, ontoggle: (e) => { loginSheet.more = e.target.open; } }, h('summary', {}, 'Other ways'), h('div.row', { style: 'flex-wrap:wrap;margin-top:8px' }, S.privateBrowser ? h('button.line', { onclick: open(hidden_ ? 'browser' : 'private') }, hidden_ ? 'Open in a normal window' : 'Open in a private window') : null, h('button.line', { onclick: open('copy') }, 'Copy link')),
          l.manual ? h('form.row', { style: 'margin-top:8px', onsubmit: (e) => { e.preventDefault(); call('loginCode', code.value); } }, code = h('input.grow', { placeholder: 'Paste a sign-in code', 'aria-label': 'Sign-in code' }), h('button.line', { type: 'submit' }, 'Use code'), h('button.line', { type: 'button', onclick: open('manual') }, 'Get a code')) : null)]));
  m.hidden = false; m.querySelector('button')?.focus();
}

// ---- side panel ----
function panel(t) { const own = { browser: Web, simulator: Sim }[t]; if (own) { if (tab === t) own.closed(); else own.wanted(); } tab = tab === t ? '' : t; localStorage.tab = tab; drawPanel(); }
async function drawPanel() {
  if (tab === 'simulator' && !S.tools.simulator) tab = ''; const el = $('#panel'); const p = project(); const own = ['browser', 'simulator']; el.hidden = !tab || view !== 'chat' || !p || (p.loose && !own.includes(tab)); el.classList.toggle('wide', tab === 'browser'); Web.placeSoon(); setTimeout(Sim.sync, 0); if (el.hidden) return; const want = `${tab}${cur}`; if (el.want === want && ((tab === 'browser' && $('.webpage')) || (tab === 'simulator' && $('.simscreen')))) return;
  const open = new Set(el.want === want ? [...el.querySelectorAll('details[open]')].map((d) => d.dataset.f).concat(el.open || []) : []); el.want = want; el.open = [...open]; // kept until the new list is in
  const body = h('div.in', {}, h('span.dim', {}, 'Loading…')); el.replaceChildren(h('div.tabs', {}, [...(p.loose ? [] : ['changes', 'files', 'notes']), 'browser', ...(S.tools.simulator && (!p.loose || tab === 'simulator') ? ['simulator'] : [])].map((x) => h('button', { class: x === tab ? 'on' : '', onclick: () => { if (x !== tab) panel(x); } }, x[0].toUpperCase() + x.slice(1))), h('span.grow'), h('button', { 'aria-label': 'Close panel', onclick: () => panel(tab) }, '×')), body);
  if (tab === 'browser') { body.replaceWith(Web.body()); return; }
  if (tab === 'simulator') { body.replaceWith(Sim.body()); return; }
  if (tab === 'notes') { body.replaceChildren(h('p.small.dim', { style: 'margin-top:0' }, 'Every account and agent reads these notes in every chat in this project. Good for goals, decisions and rules.'), h('textarea.field', { value: p.notes, 'aria-label': 'Project notes', placeholder: 'For example: the shop is closed on Mondays. Never touch the live site.', onchange: (e) => { p.notes = e.target.value; call('setNotes', p.id, p.notes); } })); return; }
  if (tab === 'files') {
    fileCache[p.id] = await call('files', p.id) || []; if (el.want !== want) return; const list = h('div'); const show = (q) => list.replaceChildren(...fileCache[p.id].filter((f) => f.toLowerCase().includes(q.toLowerCase())).slice(0, 400).map((f) => h('button.file.cut', { title: f, onclick: async () => { const r = await call('readFile', p.id, f); if (r) body.replaceChildren(h('div.row', {}, h('button', { onclick: drawPanel }, '‹ Files'), h('b.grow.cut.small', { title: f }, f), /\.(html?|svg)$/i.test(f) ? h('button.line', { title: 'Show this page in the Browser panel', onclick: () => showPage(f) }, 'Preview') : null, h('button', { onclick: () => call('reveal', p.id, f) }, 'Show in Finder')), h('pre.out', { style: 'user-select:text' }, r.text == null ? r.why : r.text)); } }, f)));
    body.replaceChildren(h('input.field', { style: 'width:100%;margin-bottom:8px', placeholder: 'Find a file', 'aria-label': 'Find a file', oninput: (e) => show(e.target.value) }), list); show(''); return;
  }
  const r = await call('changes', p.id); if (el.want !== want || !r) return; let list = r.files;
  if (!r.git) list = entries.filter((e) => e.type === 'tool' && e.diff).map((e) => ({ path: e.title, kind: 'changed', diff: e.diff }));
  body.replaceChildren(h('p.small.dim', { style: 'margin-top:0' }, r.git ? 'Everything changed in this project since its last saved version (git commit).' : 'What was changed in this chat.'), ...(list.length ? list.map((f) => h('details.step', { style: 'margin-bottom:6px', 'data-f': f.path, open: open.has(f.path) }, h('summary', {}, h('code.grow.cut', { title: f.path }, f.path), h('span.small.dim', {}, f.kind)), f.diff ? diffView(f.diff) : h('div.body.dim', {}, 'Nothing to show'))) : [h('span.dim', {}, 'No changes')])); el.open = [];
}

// ---- drawing and updates ----
function draw(end) {
  $('#main').className = view === 'chat' && thread() ? speaker(thread()) : 'plain';
  $('#app').classList.toggle('slim', localStorage.side === 'off'); $('#sidebtn').setAttribute('aria-expanded', String(localStorage.side !== 'off'));
  localStorage.view = view; side(); loginSheet(); const main = $('#main'); const top = $('.page') ? $('.page').scrollTop : 0;
  if (PAGES[view]) { const same = draw.page === view; main.replaceChildren(...PAGES[view]()); $('.page').scrollTop = same ? top : 0; } else { const c = chat(); main.replaceChildren(...[c].flat()); if (thread()) { nodes.clear(); const groups = new Set(); entries.forEach((e) => putEntry(e, false, groups)); groups.forEach((g) => Steps.paint(g, Media.gallery)); toEnd(); drawFiles(); dock(); if (end) toEnd(); sized.disconnect(); sized.observe($('.log')); } }
  draw.page = view; drawPanel();
}
function sidebar() { localStorage.side = localStorage.side === 'off' ? 'on' : 'off'; draw(); }
$('#sidebtn').addEventListener('click', sidebar);
const PAGES = { accounts: accountsPage, settings: Look.page, agents: Agents.page, import: Import.page };
if (!PAGES[view]) view = 'chat';
let typing;
duo.on(async (m) => {
  // Not when the user stopped it, when a queued message follows at once, or when the reply was read aloud.
  if (m.type === 'finished' && !m.stopped && !m.more && !Talk.active()) Sounds.play(m.failed ? 'error' : 'done');
  if (m.type === 'full') { document.documentElement.classList.toggle('full', m.on); return; }
  if (m.type.startsWith('browser')) { Web.event(m); return; }
  if (m.type.startsWith('simulator')) { Sim.event(m); return; }
  if (m.type === 'synced') { if (m.threadId === cur && S && thread()) catchUp(await call('entries', cur) || [], m.threadId); return; }
  if (m.type === 'state') {
    const busy = !!S.running[cur]; S = m.state; if (busy && !S.running[cur]) ended = Date.now(); Look.apply(); side(); loginSheet();
    if (view === 'agents') Agents.draw(); else if (PAGES[view]) { const a = document.activeElement; if (a && a.matches('.page input, .page select')) { typing = true; a.addEventListener('blur', () => { typing = false; if (PAGES[view]) draw(); }, { once: true }); } else draw(); } else if (making) { /* a new chat is about to open */ } else if (cur && !thread()) go(null); else if (thread() && $('.chips')) { dock(); const t = $('input.title'); if (t && t !== document.activeElement) t.value = thread().title; } else draw();
  } else if (m.type === 'entry' && m.entry.type === 'helper' && Agents.note(m) && m.threadId !== cur) { /* shown on the agents page */ } else if (m.type === 'entry' && m.threadId === cur) { const i = entries.findIndex((e) => e.id === m.entry.id); if (i < 0) entries.push(m.entry); else entries[i] = m.entry; if (view === 'chat') putEntry(m.entry, true); } else if (m.type === 'delta') { if (view === 'chat') delta(m); } else if (m.type === 'status') { if (S.running[m.threadId]) { S.running[m.threadId].status = m.text; if (m.threadId === cur && view === 'chat') { const w = $('.working'); if (w && w.childNodes[1]) w.childNodes[1].textContent = m.text || 'Working…'; } } } else if (m.type === 'speed') { if (S.running[m.threadId]) { S.running[m.threadId].speed = m.speed; const w = m.threadId === cur && view === 'chat' && $('.working .pace'); if (w) w.textContent = m.speed ? pace(m.speed) : ''; } } else if (m.type === 'finished' && m.threadId === cur) { for (const s of streams.values()) { const g = s.el.closest('.steps'); s.el.remove(); if (g) Steps.paint(g, Media.gallery); } streams.clear(); delete fileCache[project()?.id]; if (tab === 'changes') drawPanel(); } else if (m.type === 'unsent') { const text = m.items.map((x) => x.text).join('\n\n'); const d = drafts.get(m.threadId) || { text: '', files: [] }; d.text = [text, d.text].filter(Boolean).join('\n\n'); d.files = [...(d.files || []), ...m.items.flatMap((x) => x.files)]; drafts.set(m.threadId, d); if (m.threadId === cur && $('textarea.say')) { $('textarea.say').value = d.text; drawFiles(); } } else if (m.type === 'dictation') Dictate.event(m.event); else if (m.type === 'voice') Talk.event(m.event); else if (m.type === 'goto') { if (S) go(m.threadId); else cur = m.threadId; } else if (m.type === 'menu') { if (m.action === 'new') Chats.start(); if (m.action === 'project') openProject(); if (m.action === 'dictate') Dictate.toggle(); if (m.action === 'voice') Talk.toggle(); if (PAGES[m.action]) show(m.action); if (['browser', 'simulator'].includes(m.action) && thread()) { if (m.action === 'simulator' && !S.tools.simulator) toast('iOS simulators need Xcode on this Mac.'); else { if (view !== 'chat') show('chat'); panel(m.action); } } if (m.action === 'sidebar') sidebar(); if (m.action === 'search') { if (localStorage.side === 'off') sidebar(); $('#side .find input').focus(); } if (view === 'chat' && thread()) { if (m.action === 'find') Find.open(); if (m.action === 'stop') call('stop', cur); if (m.action === 'rename') rename(cur); if (m.action === 'delete' && !thread().fresh) remove(cur); } if (m.action === 'panel') panel($('#panel').hidden && project()?.loose ? 'browser' : tab || 'changes'); if (m.action === 'model' && $('.modelbtn')) modelMenu($('.modelbtn')); }
});
// While files are held over the window, it says what letting go will do. Dragging repeats "dragover", so silence means it is over.
let hold;
function dropping(on) {
  clearTimeout(hold); const el = $('#drop'); if (!on) { el.hidden = true; return; }
  hold = setTimeout(() => dropping(false), 700); const adds = view === 'chat' && thread(); const { left, top, width, height } = $('#main').getBoundingClientRect(); Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  if (el.hidden) { el.className = $('#main').className; el.replaceChildren(h('div.held', {}, h('div.marks', {}, h('i.dot.claude'), h('i.dot.local'), h('i.dot.codex')), h('h1', {}, adds ? 'Drop files and photos here' : 'Drop a folder here'), h('span.dim', {}, adds ? 'They go with your next message' : 'It opens as a project'))); el.hidden = false; }
}
// Right-click on a message. With text selected, macOS shows its own Copy (main.js).
document.addEventListener('contextmenu', (e) => {
  const el = e.target.closest('.items .user,.items .turn>.md'); if (!el || !el.entry || !getSelection().isCollapsed || e.target.closest('.shots')) return; e.preventDefault(); const x = el.entry; $('#pop').hidden = true;
  menu({ getBoundingClientRect: () => ({ left: e.clientX, top: e.clientY, bottom: e.clientY }), contains: () => false }, [{ name: x.type === 'user' ? 'Copy message' : 'Copy answer', go: () => copy(x.text) }, ...(x.type === 'user' ? [{ name: 'Edit and ask again…', go: () => edit(x) }] : [])]);
});
document.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) { e.dataTransfer.dropEffect = 'copy'; dropping(true); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dropping(false); });
document.addEventListener('drop', () => dropping(false), true);
document.addEventListener('drop', async (e) => { if (e.defaultPrevented || !e.dataTransfer.files.length) return; e.preventDefault(); const list = [...e.dataTransfer.files].map((f) => ({ path: duo.pathOf(f) })); if (view === 'chat' && thread()) attach(list); else { const p = await call('dropProject', list[0].path); if (p) { S = await call('state'); newChat(p.id); } } });
setInterval(() => { if (S && !typing) side(); }, 60000);
(async () => { S = await call('state'); Look.apply(); if (cur && !thread()) cur = null; if (!cur) cur = (S.threads.find((t) => !t.fresh) || {}).id || null; if (!S.accounts.length && view !== 'settings') view = 'chat'; if (cur) entries = await call('entries', cur) || []; draw(true); })();
