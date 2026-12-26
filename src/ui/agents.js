'use strict';
/* global $, h, call, S, md, step, tintBy, tint, go, show, view */
// One page for every agent at work, in any chat: Duo's helpers and the ones Claude starts itself.
const Agents = (() => {
  const all = new Map(); // entry id -> { threadId, entry }
  let soon = null;
  const time = (e) => { const s = Math.max(0, Math.round(((e.ended || Date.now()) - e.ts) / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min`; };
  const SAY = { running: 'Working', ok: 'Done', error: 'Failed', stopped: 'Stopped' };
  function card({ threadId, entry: e }) {
    const t = S.threads.find((x) => x.id === threadId); const a = S.accounts.find((x) => x.name === e.account && x.provider === e.provider); const on = e.status === 'running'; const n = e.steps.length;
    return h('article.agent', { class: `${a ? tint(a) : tintBy(null, e.provider)} ${on ? '' : 'past'}`, 'data-id': e.id }, h('div.row', {}, h('i.mark', { class: on ? 'running' : e.status === 'ok' ? '' : e.status }), h('b.grow.cut', { title: e.title }, e.title), h('span.small.dim', {}, `${SAY[e.status]} · `, h('span.time', {}, time(e)))),
      h('div.small.dim.cut', {}, [e.model, e.account].filter(Boolean).join(' · ') || 'Starting…'),
      h('div.doing', {}, n > 5 ? h('div.small.dim', {}, `${n - 5} earlier step${n > 6 ? 's' : ''}`) : null, e.steps.slice(-5).map((s) => h('div.row.small', {}, step(s))), !n && on ? h('span.small.dim', {}, 'No steps yet') : null),
      e.text ? h('details.says', { open: !!card.open?.has(e.id) }, h('summary.small', {}, on ? 'Latest message' : 'Report'), md(e.text)) : null,
      h('details.says', { open: !!card.asked?.has(e.id) }, h('summary.small', {}, 'What it was asked'), h('p.small', { style: 'white-space:pre-wrap' }, e.task)),
      h('div.row.foot', {}, h('button.line.cut', { title: t ? t.title : '', onclick: () => go(threadId) }, t ? `Open “${t.title}”` : 'Open chat'), h('span.grow'), on ? h('button.line', { onclick: (ev) => { ev.currentTarget.disabled = true; call('stopAgent', e.id); } }, 'Stop') : null));
  }
  function draw() {
    const page = $('.page.agents'); if (!page) return;
    const list = [...all.values()].filter((x) => S.threads.some((t) => t.id === x.threadId)).sort((a, b) => b.entry.ts - a.entry.ts); const on = list.filter((x) => x.entry.status === 'running'); const past = list.filter((x) => x.entry.status !== 'running');
    // Keep what the reader has opened.
    card.open = new Set(); card.asked = new Set(); for (const el of page.querySelectorAll('.agent')) for (const d of el.querySelectorAll('details[open]')) (d.querySelector('summary').textContent === 'What it was asked' ? card.asked : card.open).add(el.dataset.id);
    page.firstChild.replaceChildren(...(list.length ? [h('h2', {}, on.length ? `${on.length} working now` : 'Nothing working right now'), h('div.agentgrid', {}, on.map(card)), past.length ? h('h2', {}, 'Finished') : '', h('div.agentgrid', {}, past.map(card))]
      : [h('div.empty', {}, h('h1', {}, 'No agents yet'), h('span.dim', {}, `When a chat hands out work, each agent appears here with every step it takes. Just say which model to use, such as “have ${(S.models.claude || S.models.codex || [])[0]?.name || 'Haiku'} check this”, or choose one under More in a chat.`))]));
  }
  setInterval(() => { for (const el of document.querySelectorAll('.agent:not(.past)')) { const x = all.get(el.dataset.id); if (x) el.querySelector('.time').textContent = time(x.entry); } }, 1000);
  return {
    draw,
    note(m) { all.set(m.entry.id, { threadId: m.threadId, entry: m.entry }); if (view === 'agents' && !soon) soon = setTimeout(() => { soon = null; draw(); }, 120); return true; },
    page() { call('agents').then((l) => { for (const x of l || []) all.set(x.entry.id, x); draw(); }); return [h('header', {}, h('b.grow', {}, 'Agents'), h('button', { onclick: () => show('chat') }, 'Back to chat')), h('div.page.agents', {}, h('div.col'))]; },
  };
})();
