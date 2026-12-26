'use strict';
/* global marked, DOMPurify, duo, Media, Steps, Sounds, Look, Agents, Dictate, Talk, Web, Sim, Import */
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
const md = (t) => { const d = h('div.md'); d.innerHTML = DOMPurify.sanitize(marked.parse(t, { gfm: true }), { FORBID_TAGS: ['style', 'form', 'input', 'img', 'iframe'], FORBID_ATTR: ['style', 'id', 'class'] }); return d; };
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
const speaker = (t) => { const a = S.accounts.find((x) => x.id === t.lastAccountId); return a ? tint(a) : t.model ? tintOf(t.model.provider) : tint(S.accounts.find((x) => x.id === t.startWith && x.enabled && x.signedIn) || S.accounts.find((x) => x.enabled && x.signedIn)); };
const svg = (tag, props, ...kids) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) el.setAttribute(k, v); el.append(...kids); return el; };
const order = (a) => { const i = S.accounts.filter((x) => x.enabled).indexOf(a); return i < 0 ? null : i + 1; };

// ---- usage meters ----
// A disc with a shadow of the same size over it. The shadow covers exactly the used share of the area.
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
const until = (ms) => { if (!ms) return ''; const m = Math.round((ms - Date.now()) / 60000); if (m <= 0) return 'now'; if (m < 60) return `${m} min`; if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60} min`; return new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); };
function meter(label, used, reset, provider, big) {
  const n = Math.round(used); const when = reset > Date.now() && n > 0 ? `esets ${/^\d/.test(until(reset)) ? 'in ' : ''}${until(reset)}` : '';
  return h('div.meter', { class: big ? 'big' : '', title: reset ? `Resets ${new Date(reset).toLocaleString()}` : '', role: 'meter', 'aria-label': label, 'aria-valuenow': n, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuetext': `${n}% used${when ? `, r${when}` : ''}` }, disc(used, big || 22, provider),
    big ? [h('span.n', { class: n >= 95 ? 'bad' : '' }, `${n}% `, h('small', {}, 'used')), h('span.reset', {}, label, when ? `, r${when}` : '')] : [h('span', {}, label), h('span.n', { class: n >= 95 ? 'bad' : '' }, `${n}% used`), when ? h('span.reset', {}, `R${when}`) : null]);
}
const now = (w) => (w.resetsAt && w.resetsAt <= Date.now() ? 0 : Math.min(100, w.used));
const group = (g, provider, big) => [g.five_hour && meter('5-hour', g.five_hour.used, g.five_hour.nextReset, provider, big), g.weekly && meter('Weekly', g.weekly.used, g.weekly.nextReset, provider, big)];
// Bottom left: the meters of all accounts together, or of the one account the pointer or keyboard is on.
// Every set sits in the same place, so nothing moves while going from one to the other.
let peek = null;
function meters() {
  const on = S.accounts.filter((a) => a.enabled && a.signedIn && a.provider !== 'local' && a.usage).length;
  const set = (id, cls, name, body) => h('div.set-of', { class: `${cls} ${peek === id ? 'on' : ''}`, 'data-of': id || '' }, h('b.whose.cut', {}, name), body);
  return h('div.sets', {}, set(null, 'plain', on > 1 ? `All ${on} accounts together` : 'Usage', group(S.combined.all)), S.accounts.map((a) => {
    const w = a.usage ? a.usage.windows : []; const plain = w.filter((x) => !x.scope);
    return set(a.id, tint(a), a.name, a.provider === 'local' ? h('p.small.dim', {}, a.signedIn ? 'No usage limit' : 'Not running') : !a.signedIn ? h('p.small.dim', {}, 'Signed out') : !w.length ? h('p.small.dim', {}, 'Usage not available yet') : [plain.map((x) => meter(x.label, now(x), x.resetsAt, a.provider)), w.filter((x) => x.scope).map((x) => h('div.row.small.scoped', {}, h('span.grow.cut', {}, x.label), h('b', { class: now(x) >= 95 ? 'bad' : '' }, `${Math.round(now(x))}% used`)))]);
  }));
}
function look(id) { peek = id; for (const e of document.querySelectorAll('.set-of')) e.classList.toggle('on', e.dataset.of === (id || '')); }
// Watched on the document because the sidebar is often redrawn under the pointer.
const unlook = () => { if (peek && !$('.totals .line-up:hover') && !$('.totals .line-up :focus-visible')) look(null); };
document.addEventListener('mouseover', unlook); document.documentElement.addEventListener('mouseleave', unlook);
// The accounts in order, each showing whichever of its limits is closest. With `live`, pointing at one shows its meters.
function lineUp(live) {
  const t = view === 'chat' && thread();
  return h('div.line-up', {}, S.accounts.map((a) => {
    const w = a.usage ? a.usage.windows : []; const says = !a.enabled ? 'off' : !a.signedIn ? (a.provider === 'local' ? 'not running' : 'signed out') : a.provider === 'local' ? 'no usage limit' : w.length ? w.map((x) => `${x.label} ${Math.round(now(x))}% used`).join(', ') : 'usage not available yet';
    return h(live ? 'button' : 'span', { ...(live && { onmouseenter: () => look(a.id), onfocus: () => look(a.id), onblur: () => look(null), onclick: (e) => { e.stopPropagation(); view = 'accounts'; draw(); const el = document.querySelector(`.acct[data-id="${a.id}"]`); if (el) el.scrollIntoView({ block: 'center' }); } }), class: `${tint(a)} ${!a.enabled || !a.signedIn ? 'off' : ''} ${t && t.lastAccountId === a.id ? 'now' : ''}`, title: live ? null : `${a.name}: ${says}`, role: live ? null : 'img', 'aria-label': `${a.name}: ${says}` }, a.provider === 'local' ? h('i.dot.local.tall') : disc(a.signedIn && w.length ? Math.max(...w.map(now)) : null, 26, a.provider), h('small', {}, order(a) ? String(order(a)) : 'Off'));
  }));
}

// ---- sidebar ----
function side() {
  unlook();
  const keep = $('.projects') ? $('.projects').scrollTop : 0;
  $('#side').replaceChildren(h('div.drag'),
    Chats.tabs(), h('nav', {}, Chats.fresh(), Chats.code() ? h('button', { onclick: projectMenu, 'aria-haspopup': 'menu' }, 'Open project…') : null, h('button', { class: view === 'agents' ? 'on' : '', onclick: () => show('agents') }, h('span.grow', {}, 'Agents'), S.agents ? h('span.tag', {}, `${S.agents} working`) : null), h('button', { class: view === 'settings' ? 'on' : '', onclick: () => show('settings') }, 'Settings')),
    h('div.projects', {}, Chats.list()),
    h('div.totals.plain', { onclick: () => { view = 'accounts'; draw(); } }, h('button.row', { title: 'Accounts and usage' }, h('b.grow.small', {}, 'Accounts'), h('span.small.dim', {}, S.accounts.filter((a) => a.enabled && a.signedIn).length ? `${S.accounts.filter((a) => a.enabled && a.signedIn).length} active` : 'Add one')), S.accounts.length ? [lineUp(true), meters()] : null));
  $('.projects').scrollTop = keep;
}
const projectMenu = (e) => menu(e.currentTarget, [{ name: 'Choose a folder…', go: openProject }, { name: 'Import from Claude Code…', note: 'Projects and chats already on this Mac', go: Import.open }]);
async function openProject() { const p = await call('addProject'); if (p) newChat(p.id); }
// Without a project it starts in no folder, on the main account or the next one with usage left.
async function newChat(pid) {
  if (!S.accounts.length) { view = 'chat'; go(null); return; }
  const t = thread(); const made = await call('newThread', pid || null, t && pid ? { model: t.model, effort: t.effort, mode: t.mode } : {}); if (!made) return; S = await call('state'); await go(made); $('textarea.say')?.focus();
}
async function remove(id) { if (await call('deleteThread', id) && id === cur) go(null); }
async function go(id) {
  const box = $('textarea.say'); if (box && cur) drafts.set(cur, { ...drafts.get(cur), text: box.value });
  Media.close(); cur = id; Chats.reveal(id); Dictate.left(); Talk.left(); view = 'chat'; localStorage.chat = id || ''; nodes.clear(); streams.clear(); fileCache = {}; entries = id ? await call('entries', id) || [] : []; draw(true);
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
function entryView(e) {
  if (e.type === 'user') return h('div.user', {}, e.text, e.files && e.files.length ? sent(e.files) : null);
  if (e.type === 'assistant') { const el = md(e.text); const refs = Media.refs(e.text); if (refs.length) el.append(Media.gallery(refs, 'large')); if (e.speed) el.append(h('div.pace', {}, pace(e.speed))); return el; }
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
const toEnd = () => { const l = $('.log'); if (l) l.scrollTop = l.scrollHeight; };
// Entries sit in sections, one per turn of an account, so the page takes the colour of whoever is answering.
function section(e, live) {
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
  nodes.set(e.id, el); if (stick) toEnd(); headSoon();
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
  if (e.key === 'Escape') { if (!p.hidden) { p.hidden = true; p.at?.focus?.(); } else if (S && S.running[cur] && view === 'chat' && $('#modal').hidden) call('stop', cur); }
  if (!p.hidden && ['ArrowDown', 'ArrowUp'].includes(e.key) && p.contains(document.activeElement)) { e.preventDefault(); const l = [...p.querySelectorAll('button:enabled')]; l[(l.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length]?.focus(); }
});
const MODES = { ask: ['Ask first', 'Asks before it changes files'], edits: ['Edit files', 'Edits this project freely, asks for riskier steps'], plan: ['Plan only', 'Looks around and writes a plan'], full: ['Full access', 'Never asks. Can change anything on this Mac'] };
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
// Which plan pays for the chosen model. Only there when it can make a difference: never for a local model, and not with a single plan unless another one has to step in.
function accountChip(t, key, provider) {
  if (provider === 'local') return null; const plans = S.accounts.filter((a) => a.enabled && a.signedIn && keyOf(a) === key); const next = t.next && S.accounts.find((a) => a.id === t.next.id); const other = next && next.provider !== provider;
  if (plans.length < 2 && !other) return null; const start = plans.find((a) => a.id === t.startWith);
  return h('button.cut.planbtn', { title: `Which ${sourceName(key)} account answers`, onclick: (e) => menu(e.currentTarget, [{ name: 'Automatic', note: S.settings.switchMode === 'off' ? `Your first ${sourceName(key)} account` : 'Goes down your account list when one runs out', on: !start, go: () => set({ startWith: 'auto' }) }, { head: `Start with this ${sourceName(key)} account` }, ...plans.map((a) => ({ name: a.name, dot: tint(a), note: a.email, on: a === start, go: () => set({ startWith: a.id }) }))]) },
    'Account ', h('b', {}, start ? start.name : next ? `Auto · ${next.name}` : 'Auto'), start && next && next !== start ? ` is out, next is ${next.name}` : '', other ? ` using ${t.next.model}` : '');
}
const pace = (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)} tokens per second`;

// ---- chat view ----
function chips() {
  const t = thread(); const { key, provider, m } = activeModel(t); const last = S.accounts.find((a) => a.id === t.lastAccountId); const picked = t.helpers && t.helpers.id ? t.helpers : null; const help = findModel(picked); const local = !t.helpers && kindOf(provider) === 'local'; const run = S.running[cur];
  const p = project(); const plain = p.loose; /* just chatting: coding controls only show when they are set to something */ const folder = entries.length || plain ? null : h('button.cut', { title: p.loose ? 'This chat has no project folder' : p.path, onclick: (e) => menu(e.currentTarget, [{ name: 'No folder', note: 'Just a chat', on: !!p.loose, go: () => call('setFolder', cur, null) }, { head: 'Work in a project' }, ...S.projects.filter((x) => !x.loose).map((x) => ({ name: x.name, note: x.path, on: x.id === p.id, go: () => call('setFolder', cur, x.id) })), { name: 'Choose a folder…', go: async () => { const made = await call('addProject'); if (made) call('setFolder', cur, made.id); } }]) }, 'Folder ', h('b', {}, p.loose ? 'none' : p.name));
  return h('div.chips', {}, h('button', { title: 'Attach files', 'aria-label': 'Attach files', onclick: async () => attach(await call('pickFiles') || []) }, '＋'), folder,
    plain && t.mode === 'edits' ? null : h('button', { class: t.mode === 'full' ? 'danger' : '', onclick: (e) => menu(e.currentTarget, Object.entries(MODES).map(([k, [name, note]]) => ({ name, note, on: t.mode === k, go: () => set({ mode: k }) }))) }, h('b', {}, MODES[t.mode][0])),
    h('button.modelbtn.cut', { title: 'Which model answers', onclick: (e) => modelMenu(e.currentTarget) }, h('i.dot', { class: last && last.provider === provider && (!t.model || t.model.provider === keyOf(last)) ? tint(last) : t.model ? tintOf(t.model.provider) : tintOf(provider) }), h('b', {}, m ? m.name : 'Choose model'), provider === 'local' ? ` on ${sourceName(key)}` : ''),
    accountChip(t, key, provider),
    h('button', { onclick: (e) => menu(e.currentTarget, ['default', ...((m && m.efforts) || [])].map((x) => ({ name: x === 'xhigh' ? 'Extra high' : x[0].toUpperCase() + x.slice(1), on: t.effort === x, go: () => set({ effort: x }) }))) }, 'Effort ', h('b', {}, t.effort === 'xhigh' ? 'extra high' : t.effort)),
    plain && !t.helpers ? null : h('button.cut', { onclick: (e) => menu(e.currentTarget, [{ name: 'Automatic', note: local ? 'Off while this chat uses a local model' : 'Name a model in your message to use it', on: !t.helpers, go: () => set({ helpers: null }) }, { name: 'Off', note: 'This chat works alone', on: !!(t.helpers && t.helpers.off), go: () => set({ helpers: { off: true }, fast: false }) }, { head: 'Hand parts of the work to' }, ...modelItems(picked, (helpers) => set({ helpers })).filter((i) => !i.off)]) }, 'Agents ', h('b', {}, help ? help.name : local || t.helpers ? 'off' : 'auto')),
    plain && !t.fast ? null : h('button', { class: t.fast && !(local && !picked) ? 'fast' : '', 'aria-pressed': String(!!t.fast), disabled: local && !picked, title: local && !picked ? 'Choose a model under Agents first, so nothing leaves this Mac by surprise' : 'Splits bigger jobs between several small, quick agents that work at the same time', onclick: () => set({ fast: !t.fast, ...(!t.fast && t.helpers && t.helpers.off ? { helpers: null } : {}) }) }, 'Fast ', h('b', {}, t.fast && !(local && !picked) ? 'on' : 'off')),
    h('span.act', {}, Dictate.button(), Talk.button(), run ? h('button.line', { onclick: () => call('stop', cur) }, 'Stop') : null, h('button.primary', { onclick: send, title: 'Send (Return)' }, run ? 'Queue' : 'Send')));
}
const draft = () => { if (!drafts.has(cur)) drafts.set(cur, { text: '', files: [] }); const d = drafts.get(cur); d.files ||= []; return d; };
function attach(list) { draft().files.push(...list); drawFiles(); }
function drawFiles() { const el = $('.pending'); if (el) el.replaceChildren(draft().files.length ? fileChips(draft().files, (i) => { draft().files.splice(i, 1); drawFiles(); }) : ''); }
async function send() {
  if (Dictate.active()) await Dictate.stop();
  const box = $('textarea.say'); const d = draft(); if (!box.value.trim() && !d.files.length) return;
  if (!S.accounts.some((a) => a.enabled && a.signedIn)) { view = 'accounts'; drafts.set(cur, { ...d, text: box.value }); draw(); toast('Add an account or start a local server first.'); return; }
  const text = box.value; const list = d.files; drafts.set(cur, { text: '', files: [] }); box.value = ''; drawFiles(); toEnd(); await call('send', cur, text, list);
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
function dock() {
  const run = S.running[cur]; const w = $('.working'); if (!w) return; const who = speaker(thread()); $('#main').className = who; const end = $('.items').lastElementChild; if (end && !end.who) end.className = `turn ${who}`; headSoon();
  w.replaceChildren(...(run ? [h('i.dot.busy', { class: who }), S.asks.some((a) => a.threadId === cur) ? 'Waiting for your answer' : run.status || 'Working…', h('span.pace', {}, run.speed ? pace(run.speed) : '')] : []));
  const wait = $('.queue'); const qkey = run ? run.queue.map((q) => q.id).join() : ''; if (wait.dataset.key !== qkey) { const stick = nearEnd(); wait.dataset.key = qkey; wait.replaceChildren(...(qkey ? queued(run.queue) : [])); if (stick) toEnd(); }
  const head = $('#main>header .where'); if (head) head.textContent = project().loose ? '' : project().name;
  $('.chips').replaceWith(chips()); Talk.draw(); Dictate.shown();
  const asks = S.asks.filter((a) => a.threadId === cur); const holder = $('.asks'); const key = asks.map((a) => a.id).join();
  if (holder.dataset.key !== key) { const stick = nearEnd(); holder.dataset.key = key; holder.replaceChildren(...asks.map(askView)); if (stick || asks.length) toEnd(); }
}
async function toClaude() {
  const r = await call('openInClaude', cur); if (!r) return;
  toast(`Opening in the Claude app. ${r.part ? 'Replies from other models are not in it. ' : ''}${r.back ? 'What you do there comes back here.' : 'What you do there stays there, because “Keep up with Claude Code” is off.'}`);
}
// A page the assistant made can be looked at right away.
function showPage(file) { Web.wanted(); if (tab !== 'browser') panel('browser'); call('browser', cur, 'go', file); }
function chat() {
  const t = thread(); const p = project();
  if (!t) return S.accounts.length ? h('div.empty', {}, lineUp(), h('h1', {}, 'What are you working on?'), h('span.dim', {}, 'Just start a chat, or open a project folder to work on its files.'), h('div.row', {}, h('button.primary', { onclick: () => newChat() }, 'New chat'), h('button.line', { onclick: projectMenu }, 'Open project…'))) : h('div.empty', {}, h('h1', {}, 'Add your first plan'), h('span.dim', {}, 'Sign in to any Claude or ChatGPT plans you have, or use models on this Mac. Duo uses them in the order you choose.'), h('div.venn', {}, addMain()), existing());
  const box = h('textarea.say', { placeholder: p.loose ? 'Ask anything' : 'Ask anything. Type @ to mention a file', 'aria-label': 'Message', value: draft().text, oninput: (e) => { draft().text = e.target.value; mentions(e.target); },
    onkeydown: (e) => { if (e.isComposing) return; if (mention && ['Enter', 'Tab'].includes(e.key)) { e.preventDefault(); mention(); } else if (mention && e.key === 'ArrowDown') { e.preventDefault(); $('#pop button')?.focus(); } else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } },
    onpaste: async (e) => { for (const f of e.clipboardData.files) { e.preventDefault(); const path = duo.pathOf(f); if (path) attach([{ path }]); else if (f.type.startsWith('image/')) { const r = new FileReader(); r.onload = async () => { const s = await call('saveImage', r.result); if (s) attach([s]); }; r.readAsDataURL(f); } } } });
  return [h('header', {}, h('input.title', { value: t.title, 'aria-label': 'Chat title', onchange: (e) => set({ title: e.target.value.trim() || 'New chat' }) }), h('span.dim.small.grow.cut.where', { title: p.loose ? '' : p.path }, p.loose ? '' : p.name), h('button', { title: 'How much of the work this chat shows', onclick: (e) => menu(e.currentTarget, [['replies', 'Replies only', 'Hides the steps'], ['folded', 'Folded steps', 'One line for each group of steps'], ['steps', 'Every step', 'A line for each command and file'], ['full', 'Everything', 'Every step with its output']].map(([v, name, note]) => ({ name, note, on: Steps.level() === v, go: async () => { await call('setSettings', { detail: v }); S.settings.detail = v; draw(true); } }))) }, 'Detail'), p.loose ? null : ['changes', 'files', 'notes'].map((x) => h('button.totab', { onclick: () => panel(x) }, x[0].toUpperCase() + x.slice(1))), h('button.totab', { onclick: () => panel('browser') }, 'Browser'), S.tools.simulator && !p.loose ? h('button.totab', { onclick: () => panel('simulator') }, 'Simulator') : null, S.tools.claudeApp && t.claude ? h('button.toclaude', { title: 'Carry on in the Claude app, for example to make artifacts. What you do there comes back here.', onclick: toClaude }, 'Claude app ↗') : null),
    h('div.log', { onscroll: () => { headSoon(); Media.scrolled(); } }, h('div.items'), h('div.asks')), h('div.dock', {}, h('div.col', {}, h('div.working', { role: 'status' }), h('div.queue'), h('div.composer', {}, h('div.pending'), box, Dictate.wave(), h('div.chips'))))];
}

// ---- accounts view ----
const addMain = () => [h('button.primary.claude', { disabled: !S.tools.claude, onclick: () => add('claude') }, h('i.dot.claude'), 'Add Claude account'), h('button.primary.codex', { disabled: !S.tools.codex, onclick: () => add('codex') }, h('i.dot.codex'), 'Add ChatGPT account'),
  h('button.primary.local', { disabled: !S.tools.local, onclick: (e) => menu(e.currentTarget, [{ name: 'LM Studio', note: 'localhost:1234', go: () => addLocal('lmstudio') }, { name: 'Ollama', note: 'localhost:11434', go: () => addLocal('ollama') }, { name: 'Another address…', note: 'A server on this Mac or your network', go: () => { adding = true; loginSheet(); } }]) }, h('i.dot.local'), 'Add local models')];
const existing = () => h('button.line', { onclick: (e) => menu(e.currentTarget, [{ name: 'Codex sign-in on this Mac', note: 'Uses the ChatGPT account your Codex already has', off: !S.tools.codex, go: () => add('codex', true) }, { name: 'Claude Code sign-in on this Mac', note: 'Uses the account the claude command already has', off: !S.tools.claude, go: () => add('claude', true) }]) }, 'Use existing…');
const addButtons = () => h('div.row.adds', {}, addMain(), existing());
async function add(p, system) { view = 'accounts'; await call('addAccount', p, !!system); draw(); }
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
    h('div.row.small.dim', {}, h('span.grow.cut', {}, [a.email, a.url, a.plan && `${a.plan[0].toUpperCase()}${a.plan.slice(1)} plan`, a.system && 'shared with this Mac'].filter(Boolean).join(' · ')), h('label', {}, 'Switch to this one ', h('select', { title: 'What happens when the accounts above it run out', onchange: (e) => call('setAccount', a.id, { askFirst: e.target.value === 'ask' }) }, [['auto', 'By itself'], ['ask', 'Ask me first']].map(([v, n]) => h('option', { value: v, selected: (v === 'ask') === !!a.askFirst }, n)))), a.provider === 'local' ? null : h('label', {}, 'Plan size ', h('select', { title: 'How much this plan counts in the combined meter', onchange: (e) => call('setAccount', a.id, { size: e.target.value }) }, [['', `Auto (${a.weight}×)`], [1, '1× ($20)'], [5, '5× ($100)'], [20, '20× ($200)']].map(([v, n]) => h('option', { value: v, selected: String(a.size || '') === String(v) }, n))))),
    a.twin ? h('div.small', { style: 'color:var(--warn)' }, `This is the same login as ${a.twin}, so it adds no extra usage. Sign out in the browser, or use a private window, then sign in with a different account.`) : null, a.problem && a.signedIn ? h('div.small.dim', {}, `Could not refresh: ${a.problem}`) : null,
    a.provider === 'local' ? localBody(a) : a.signedIn ? h('div.windows', {}, w.length ? w.map((x) => meter(x.label, now(x), x.resetsAt, a.provider, 46)) : h('span.small.dim', {}, 'Usage not available yet')) : null));
  return el;
}
function accountsPage() {
  const s = S.settings; const sel = (k, opts, v = s[k], save = (x) => call('setSettings', { [k]: x })) => h('select', { onchange: (e) => save(e.target.value) }, opts.map(([o, n]) => h('option', { value: o, selected: String(o) === String(v) }, n))); const row = (n, d, c) => h('label.set', {}, h('span', {}, n, h('div.small.dim', {}, d)), c);
  const c = S.combined; const some = (g) => g.five_hour || g.weekly; const both = some(c.claude) && some(c.codex); const models = (p) => sel('', [['', 'Provider default'], ...(S.models[p] || []).map((m) => [m.id, m.name])], s.fallbackModels[p], (x) => call('setSettings', { fallbackModels: { [p]: x } }));
  return [h('header', {}, h('b.grow', {}, 'Accounts'), h('button', { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; await call('refresh'); b.disabled = false; } }, 'Refresh usage'), h('button', { onclick: () => { view = 'chat'; draw(true); } }, 'Back to chat')),
    h('div.page', {}, h('div.col', {}, some(c.all) ? [h('h2', {}, 'All accounts together'), h('div.sum', {}, h('div.plain', {}, h('b', {}, both ? 'Everything' : 'Combined'), group(c.all, null, 40)), both ? h('div.claude', {}, h('b', {}, h('i.dot.claude'), 'Claude'), group(c.claude, 'claude', 40)) : null, both ? h('div.codex', {}, h('b', {}, h('i.dot.codex'), 'ChatGPT'), group(c.codex, 'codex', 40)) : null), h('p.small.dim', {}, 'An estimate, weighted by plan size. Each account’s own numbers are below and come straight from its provider.')] : null,
      h('h2', {}, 'Your accounts, in order'), S.accounts.length ? h('p.small.dim', {}, 'The first one is your main account. When it runs out, the next one down takes over. Local models never run out, so put them last to use them as a backup.') : h('p.dim', {}, 'Sign in to any Claude or ChatGPT plans you have.'), h('div.stack', {}, S.accounts.map(account)), addButtons(),
      h('h2', {}, 'Switching'), row('When an account runs out', 'The next account gets the whole conversation. Each account above says whether to ask you first.', sel('switchMode', [['auto', 'Carry on with the next one'], ['off', 'Stop']])), row('Who goes next', 'Follow your list exactly, or use up accounts that have the same model first.', sel('switchOrder', [['order', 'My order'], ['model', 'Same model first']])), row('Count an account as used up at', 'A lower number moves new messages on before the limit interrupts one.', sel('threshold', [[100, '100%'], [95, '95%'], [90, '90%'], [80, '80%']], s.threshold, (x) => call('setSettings', { threshold: Number(x) }))), row('Claude model when switching to Claude', 'Also the default for new chats.', models('claude')), row('ChatGPT model when switching to ChatGPT', 'Also the default for new chats.', models('codex'))))];
}
function loginSheet() {
  const l = S.login; const m = $('#modal'); if (!l && adding) { addressSheet(m); return; } if (!l) { m.hidden = true; m.dataset.key = ''; return; } const key = JSON.stringify(l); if (m.dataset.key === key) return; m.dataset.key = key; const more = S.accounts.filter((a) => a.provider === l.provider).length > 1; let code;
  m.replaceChildren(h('div.sheet', { class: tintBy(l.accountId, l.provider), role: 'dialog', 'aria-label': 'Sign in' }, h('h2', {}, h('i.dot', { class: tintBy(l.accountId, l.provider) }), `Sign in to ${NAME[l.provider]}`), l.error ? [h('div.error', {}, l.error), h('div.row', {}, h('button.primary', { onclick: () => call('login', l.accountId) }, 'Try again'), h('button.line', { onclick: () => call('cancelLogin') }, 'Cancel'))]
    : !l.ready ? [h('p.dim', {}, 'Preparing the sign-in page…'), h('div', {}, h('button.line', { onclick: () => call('cancelLogin') }, 'Cancel'))]
      : [h('p', {}, `Sign in on ${NAME[l.provider]}’s own page. Duo never sees your password.`), more ? h('p.dim', {}, 'Your browser may still be signed in to your other account. Use a private window to add a different one.') : null, h('div.row', { style: 'flex-wrap:wrap' }, h('button', { class: more && S.privateBrowser ? 'line' : 'primary', onclick: () => call('openLogin', 'browser') }, 'Open in browser'), S.privateBrowser ? h('button', { class: more ? 'primary' : 'line', onclick: () => call('openLogin', 'private') }, 'Open private window') : null, h('button.line', { onclick: async () => { await call('openLogin', 'copy'); toast('Sign-in link copied'); } }, 'Copy link')),
        l.manual ? h('details.small', {}, h('summary', {}, 'Got a code instead?'), h('form.row', { style: 'margin-top:8px', onsubmit: (e) => { e.preventDefault(); call('loginCode', code.value); } }, code = h('input.grow', { placeholder: 'Paste the code', 'aria-label': 'Sign-in code' }), h('button.line', { type: 'submit' }, 'Use code'), h('button.line', { type: 'button', onclick: () => call('openLogin', 'manual') }, 'Get a code'))) : null, h('div.row', {}, h('span.dim.small.grow', {}, 'Waiting for you to finish in the browser…'), h('button.line', { onclick: () => call('cancelLogin') }, 'Cancel'))]));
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
  if (tab === 'notes') { body.replaceChildren(h('p.small.dim', { style: 'margin-top:0' }, 'Every account and agent reads these notes in every chat in this project. Good for goals, decisions and rules.'), h('textarea.field', { value: p.notes, 'aria-label': 'Project notes', placeholder: 'For example: we use Swift 6. Never touch the live server.', onchange: (e) => { p.notes = e.target.value; call('setNotes', p.id, p.notes); } })); return; }
  if (tab === 'files') {
    fileCache[p.id] = await call('files', p.id) || []; if (el.want !== want) return; const list = h('div'); const show = (q) => list.replaceChildren(...fileCache[p.id].filter((f) => f.toLowerCase().includes(q.toLowerCase())).slice(0, 400).map((f) => h('button.file.cut', { title: f, onclick: async () => { const r = await call('readFile', p.id, f); if (r) body.replaceChildren(h('div.row', {}, h('button', { onclick: drawPanel }, '‹ Files'), h('b.grow.cut.small', { title: f }, f), h('button', { onclick: () => call('reveal', p.id, f) }, 'Show in Finder')), h('pre.out', { style: 'user-select:text' }, r.text == null ? r.why : r.text)); } }, f)));
    body.replaceChildren(h('input.field', { style: 'width:100%;margin-bottom:8px', placeholder: 'Find a file', 'aria-label': 'Find a file', oninput: (e) => show(e.target.value) }), list); show(''); return;
  }
  const r = await call('changes', p.id); if (el.want !== want || !r) return; let list = r.files;
  if (!r.git) list = entries.filter((e) => e.type === 'tool' && e.diff).map((e) => ({ path: e.title, kind: 'changed', diff: e.diff }));
  body.replaceChildren(h('p.small.dim', { style: 'margin-top:0' }, r.git ? 'Everything not yet committed in this project.' : 'Edits made in this chat. This folder has no git history.'), ...(list.length ? list.map((f) => h('details.step', { style: 'margin-bottom:6px', 'data-f': f.path, open: open.has(f.path) }, h('summary', {}, h('code.grow.cut', { title: f.path }, f.path), h('span.small.dim', {}, f.kind)), f.diff ? diffView(f.diff) : h('div.body.dim', {}, 'Nothing to show'))) : [h('span.dim', {}, 'No changes')])); el.open = [];
}

// ---- drawing and updates ----
function draw(end) {
  $('#main').className = view === 'chat' && thread() ? speaker(thread()) : 'plain';
  $('#app').classList.toggle('slim', localStorage.side === 'off'); $('#sidebtn').setAttribute('aria-expanded', String(localStorage.side !== 'off'));
  localStorage.view = view; side(); loginSheet(); const main = $('#main'); const top = $('.page') ? $('.page').scrollTop : 0;
  if (PAGES[view]) { const same = draw.page === view; main.replaceChildren(...PAGES[view]()); $('.page').scrollTop = same ? top : 0; } else { const c = chat(); main.replaceChildren(...[c].flat()); if (thread()) { nodes.clear(); const groups = new Set(); entries.forEach((e) => putEntry(e, false, groups)); groups.forEach((g) => Steps.paint(g, Media.gallery)); toEnd(); drawFiles(); dock(); if (end) toEnd(); } }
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
    S = m.state; Look.apply(); side(); loginSheet();
    if (view === 'agents') Agents.draw(); else if (PAGES[view]) { const a = document.activeElement; if (a && a.matches('.page input, .page select')) { typing = true; a.addEventListener('blur', () => { typing = false; if (PAGES[view]) draw(); }, { once: true }); } else draw(); } else if (cur && !thread()) go(null); else if (thread() && $('.chips')) { dock(); const t = $('input.title'); if (t && t !== document.activeElement) t.value = thread().title; } else draw();
  } else if (m.type === 'entry' && m.entry.type === 'helper' && Agents.note(m) && m.threadId !== cur) { /* shown on the agents page */ } else if (m.type === 'entry' && m.threadId === cur) { const i = entries.findIndex((e) => e.id === m.entry.id); if (i < 0) entries.push(m.entry); else entries[i] = m.entry; if (view === 'chat') putEntry(m.entry, true); } else if (m.type === 'delta') { if (view === 'chat') delta(m); } else if (m.type === 'status') { if (S.running[m.threadId]) { S.running[m.threadId].status = m.text; if (m.threadId === cur && view === 'chat') { const w = $('.working'); if (w && w.childNodes[1]) w.childNodes[1].textContent = m.text || 'Working…'; } } } else if (m.type === 'speed') { if (S.running[m.threadId]) { S.running[m.threadId].speed = m.speed; const w = m.threadId === cur && view === 'chat' && $('.working .pace'); if (w) w.textContent = m.speed ? pace(m.speed) : ''; } } else if (m.type === 'finished' && m.threadId === cur) { for (const s of streams.values()) { const g = s.el.closest('.steps'); s.el.remove(); if (g) Steps.paint(g, Media.gallery); } streams.clear(); delete fileCache[project()?.id]; if (tab === 'changes') drawPanel(); } else if (m.type === 'unsent') { const text = m.items.map((x) => x.text).join('\n\n'); const d = drafts.get(m.threadId) || { text: '', files: [] }; d.text = [text, d.text].filter(Boolean).join('\n\n'); d.files = [...(d.files || []), ...m.items.flatMap((x) => x.files)]; drafts.set(m.threadId, d); if (m.threadId === cur && $('textarea.say')) { $('textarea.say').value = d.text; drawFiles(); } } else if (m.type === 'dictation') Dictate.event(m.event); else if (m.type === 'voice') Talk.event(m.event); else if (m.type === 'goto') { if (S) go(m.threadId); else cur = m.threadId; } else if (m.type === 'menu') { if (m.action === 'new') Chats.start(); if (m.action === 'project') openProject(); if (m.action === 'dictate') Dictate.toggle(); if (m.action === 'voice') Talk.toggle(); if (PAGES[m.action]) show(m.action); if (['browser', 'simulator'].includes(m.action) && thread()) { if (m.action === 'simulator' && !S.tools.simulator) toast('iOS simulators need Xcode on this Mac.'); else { if (view !== 'chat') show('chat'); panel(m.action); } } if (m.action === 'sidebar') sidebar(); if (m.action === 'panel') panel($('#panel').hidden && project()?.loose ? 'browser' : tab || 'changes'); if (m.action === 'model' && $('.modelbtn')) modelMenu($('.modelbtn')); }
});
// While files are held over the window, it says what letting go will do. Dragging repeats "dragover", so silence means it is over.
let hold;
function dropping(on) {
  clearTimeout(hold); const el = $('#drop'); if (!on) { el.hidden = true; return; }
  hold = setTimeout(() => dropping(false), 700); const adds = view === 'chat' && thread(); const { left, top, width, height } = $('#main').getBoundingClientRect(); Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  if (el.hidden) { el.className = $('#main').className; el.replaceChildren(h('div.held', {}, h('div.marks', {}, h('i.dot.claude'), h('i.dot.local'), h('i.dot.codex')), h('h1', {}, adds ? 'Drop files and photos here' : 'Drop a folder here'), h('span.dim', {}, adds ? 'They go with your next message' : 'It opens as a project'))); el.hidden = false; }
}
document.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) { e.dataTransfer.dropEffect = 'copy'; dropping(true); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dropping(false); });
document.addEventListener('drop', () => dropping(false), true);
document.addEventListener('drop', async (e) => { if (e.defaultPrevented || !e.dataTransfer.files.length) return; e.preventDefault(); const list = [...e.dataTransfer.files].map((f) => ({ path: duo.pathOf(f) })); if (view === 'chat' && thread()) attach(list); else { const p = await call('dropProject', list[0].path); if (p) { S = await call('state'); newChat(p.id); } } });
setInterval(() => { if (S && !typing) side(); }, 60000);
(async () => { S = await call('state'); Look.apply(); if (cur && !thread()) cur = null; if (!cur && S.threads[0]) cur = S.threads[0].id; if (!S.accounts.length && view !== 'settings') view = 'chat'; if (cur) entries = await call('entries', cur) || []; draw(true); })();
