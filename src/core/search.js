'use strict';
// Looks for words in every chat. Chats that are not open are read from disk and not kept in memory.
const fs = require('fs');

const MAX = 40; const AROUND = 44;
const flat = (s) => String(s).replace(/\*\*|`/g, '').replace(/\s+/g, ' '); // without the marks for bold and code

function snippet(text, q) {
  const t = flat(text); const i = t.toLowerCase().indexOf(q); if (i < 0) return null;
  const from = Math.max(0, i - AROUND); const to = Math.min(t.length, i + q.length + AROUND * 2);
  return { before: `${from ? '…' : ''}${t.slice(from, i)}`, hit: t.slice(i, i + q.length), after: `${t.slice(i + q.length, to)}${to < t.length ? '…' : ''}` };
}
// The newest message that says it. Steps and their output are left out: they match far too much.
function inEntries(list, q) {
  for (let i = list.length - 1; i >= 0; i -= 1) { const e = list[i]; if (['user', 'assistant'].includes(e.type) && e.text) { const s = snippet(e.text, q); if (s) return { entryId: e.id, ...s }; } }
  return null;
}
// `late` says whether a newer search has replaced this one.
async function search(store, text, late = () => false) {
  const q = flat(text).trim().toLowerCase(); if (!q) return [];
  const raw = JSON.stringify(q).slice(1, -1).split(' ')[0]; const out = [];
  const chats = store.data.threads.filter((t) => !t.fresh).sort((a, b) => b.updatedAt - a.updatedAt); const named = chats.filter((t) => flat(t.title).toLowerCase().includes(q));
  for (const t of [...named, ...chats.filter((x) => !named.includes(x))]) {
    if (late() || out.length >= MAX) break;
    let list = store.entries.get(t.id);
    if (!list) { try { const s = await fs.promises.readFile(store.threadFile(t.id), 'utf8'); list = s.toLowerCase().includes(raw) ? JSON.parse(s) : []; } catch { list = []; } }
    const hit = inEntries(list, q); if (hit || named.includes(t)) out.push({ id: t.id, ...hit });
  }
  return out;
}
module.exports = { search, snippet };
