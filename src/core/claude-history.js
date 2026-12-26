'use strict';
// Finds the projects and chats Claude Code (in the terminal, the Claude app or an editor) has saved on this Mac,
// and turns a saved chat into Duo's own record. Only ever reads those files. Some are over a gigabyte, so the list
// looks at the start and end of each file, and importing reads line by line on a thread of its own.
const fs = require('fs'); const os = require('os'); const path = require('path'); const readline = require('readline');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const home = () => process.env.DUO_CLAUDE_PROJECTS || path.join(os.homedir(), '.claude/projects');
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-'); // how Claude Code names a project's folder
const EDGE = 256 * 1024;
const clip = (t, n) => (t.length > n ? `${t.slice(0, n)}\n[… ${t.length - n} more characters]` : t);

const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
function edges(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const read = (from, n) => { const b = Buffer.alloc(n); return b.toString('utf8', 0, fs.readSync(fd, b, 0, n, from)); };
    const head = read(0, Math.min(size, EDGE)).split('\n'); if (size > EDGE) head.pop();
    const tail = size > EDGE ? read(Math.max(EDGE, size - EDGE), Math.min(EDGE, size - EDGE)).split('\n').slice(1) : [];
    return [head.map(parse).filter(Boolean), tail.map(parse).filter(Boolean)];
  } finally { fs.closeSync(fd); }
}

// What the user typed, without the notes the apps add around it. Empty when the user did not write it.
function typed(o) {
  if (o.isMeta || o.isCompactSummary || o.isSidechain || (o.origin && o.origin.kind !== 'human')) return '';
  const c = o.message && o.message.content; let t = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
  const cmd = t.match(/<command-name>([^<]*)<\/command-name>/); if (cmd) return `${cmd[1].trim()} ${(t.match(/<command-args>([\s\S]*?)<\/command-args>/) || ['', ''])[1]}`.trim();
  const sh = t.match(/^\s*<bash-input>([\s\S]*?)<\/bash-input>/); if (sh) return `! ${sh[1]}`;
  t = t.replace(/<(system-reminder|artifact-view-context)\b[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<\/?pasted_content\b[^>]*>/g, '').trim();
  return /^<(local-command|bash-std|task-notification|scheduled-task|artifact-content)/.test(t) || /^\[Request interrupted/.test(t) ? '' : t;
}

function chat(dir, f) {
  const file = path.join(home(), dir, f); const s = fs.statSync(file); if (!s.size) return null;
  const [head, tail] = edges(file, s.size); const all = [...head, ...tail]; let title = ''; let named = ''; let first = ''; let last = ''; const folders = new Set(); let talk = false;
  for (const o of all) {
    if (o.cwd) folders.add(o.cwd); if (o.type === 'custom-title') named = o.customTitle || named; if (o.type === 'ai-title') title = o.aiTitle || title; if (o.type === 'last-prompt') last = o.lastPrompt || last;
    if (o.type === 'assistant') talk = true; if (!first && o.type === 'user') first = typed(o);
  }
  if (!talk && s.size <= 2 * EDGE) return null; // opened, never answered
  return { id: f.slice(0, -6), title: (named || title || first || last || 'Chat').trim().split('\n')[0].slice(0, 90), at: s.mtimeMs, folders: [...folders], tool: all.some((o) => /^sdk/.test(o.entrypoint || '')), outside: all.some((o) => o.entrypoint && !/^sdk/.test(o.entrypoint)) };
}

// Projects with their chats, newest first. `known` maps a saved chat to the Duo chat that has it.
// `only` limits it to some files, named folder/file.
function list(known = new Map(), projects = [], only = null) {
  let dirs; try { dirs = fs.readdirSync(home(), { withFileTypes: true }).filter((d) => d.isDirectory() && (!only || [...only].some((x) => x.startsWith(`${d.name}/`)))); } catch { return []; }
  const out = [];
  for (const d of dirs) {
    if (!process.env.DUO_CLAUDE_PROJECTS && /^-(private-)?(tmp|var-folders)-/.test(d.name)) continue; // temporary folders
    const chats = []; let folder = null; const seen = new Set();
    for (const f of fs.readdirSync(path.join(home(), d.name))) {
      if (!/^[\w-]+\.jsonl$/.test(f) || (only && !only.has(`${d.name}/${f}`))) continue;
      let c; try { c = chat(d.name, f); } catch { continue; }
      if (!c) continue; for (const x of c.folders) seen.add(x); folder ||= c.folders.find((x) => slug(x) === d.name) || null;
      const duo = known.get(c.id) || null; if (c.tool && !duo) continue; // started by a program, such as Duo's own agents
      chats.push({ id: c.id, title: c.title, at: c.at, duo, outside: c.outside });
    }
    if (!chats.length) continue;
    folder ||= [...seen].pop() || null; if (!folder) continue;
    const there = fs.existsSync(folder); const tree = folder.match(/^(.*)\/\.claude\/worktrees\/([^/]+)$/); chats.sort((a, b) => b.at - a.at);
    out.push({ dir: d.name, path: folder, name: tree ? `${path.basename(tree[1])} (${tree[2]})` : path.basename(folder) || folder, missing: !there, added: there && projects.includes(fs.realpathSync(folder)), scratch: /\/scratch-workspaces\//.test(folder), at: chats[0].at, chats });
  }
  return out.sort((a, b) => b.at - a.at);
}

// ---- one chat, on its own thread ----
// `live`: Claude Code may still be working, so a last step without a result is left out instead of shown as stopped.
// `outside`: only what was said in other apps, not through a program such as Duo.
async function convert({ file, folder, media: keep, live, outside }) {
  const { describeTool, textOf } = require('./claude'); const media = require('./media');
  const nodes = new Map(); const results = new Map(); let before = null; let leaf = null;
  const files = (blocks) => { try { return media.save(keep, media.imagesOf(blocks)).map((p) => ({ path: p, name: path.basename(p) })); } catch { return []; } };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  for await (const l of rl) {
    if (l.startsWith('{"type":"') && !/^\{"type":"(user|assistant|system|attachment)"/.test(l)) continue; // bookkeeping, often most of the file
    const o = parse(l); if (!o || !o.uuid || o.isSidechain) continue;
    const ts = Date.parse(o.timestamp) || Date.now(); const made = []; const add = (e) => made.push({ id: `${o.uuid}-${made.length}`, ts, ...e });
    const c = o.message && o.message.content;
    if (o.type === 'user') {
      if (Array.isArray(c)) for (const b of c) if (b.type === 'tool_result') results.set(b.tool_use_id, { output: clip(textOf(b.content), 4000), error: !!b.is_error });
      const t = typed(o); const pics = Array.isArray(c) && !o.isMeta && !o.toolUseResult ? files(c) : []; if (t || pics.length) add({ type: 'user', text: t, files: pics });
    } else if (o.type === 'attachment' && o.attachment && o.attachment.type === 'queued_command' && o.attachment.commandMode === 'prompt') {
      const a = o.attachment; const t = typed({ origin: a.origin, isMeta: a.isMeta, message: { content: a.prompt } }); if (t) add({ type: 'user', text: t, files: Array.isArray(a.prompt) ? files(a.prompt) : [] });
    } else if (o.type === 'assistant' && Array.isArray(c) && !o.isApiErrorMessage) {
      for (const b of c) {
        if (b.type === 'text' && b.text.trim()) add({ type: 'assistant', text: b.text, provider: 'claude', accountId: null, model: o.message.model });
        else if (b.type === 'tool_use') { const t = describeTool(b.name, b.input); const rel = (p) => (p.startsWith(`${folder}/`) ? p.slice(folder.length + 1) : p); add({ type: 'tool', tool: b.id, name: t.name, title: clip(t.title.replace(`${folder}/`, ''), 2000), detail: clip(t.detail, 4000), diff: t.diff && clip(t.diff, 8000), paths: t.paths.map(rel), status: 'ok', output: '' }); }
      }
    } else if (o.type === 'system' && o.subtype === 'compact_boundary') add({ type: 'notice', text: 'Older messages were summarized to make room.' });
    nodes.set(o.uuid, { up: o.parentUuid || o.logicalParentUuid || null, before, made: outside && /^sdk/.test(o.entrypoint || '') ? [] : made }); before = o.uuid;
    if (o.type === 'user' || o.type === 'assistant') leaf = o.uuid;
  }
  // The file is a tree: going back to an earlier message starts a new branch. Follow the newest one up to the start.
  const order = []; const been = new Set();
  for (let id = leaf; id && !been.has(id);) { been.add(id); const n = nodes.get(id); order.push(n.made); id = !n.up ? null : nodes.has(n.up) ? n.up : n.before; }
  const entries = order.reverse().flat();
  while (live && entries.length && entries.at(-1).type === 'tool' && !results.has(entries.at(-1).tool)) entries.pop();
  for (const e of entries) if (e.type === 'tool') { const r = results.get(e.tool); delete e.tool; if (r) { e.output = r.output; if (r.error) e.status = 'error'; } else e.status = 'stopped'; }
  return entries;
}
function away(data, key) {
  return new Promise((ok, no) => {
    const w = new Worker(__filename, { workerData: data });
    w.once('message', (m) => (m.error ? no(new Error(m.error)) : ok(m[key]))); w.once('error', no); w.once('exit', () => no(new Error('That chat could not be read.')));
  });
}
const listAway = (known, projects) => away({ chats: { known, projects } }, 'list');
function read(dir, id, folder, keep, live = false, outside = false) {
  if (!/^[\w-]+$/.test(id) || path.basename(dir) !== dir || dir.startsWith('.')) throw new Error('That chat could not be found.');
  const file = path.join(home(), dir, `${id}.jsonl`); if (!fs.existsSync(file)) throw new Error('That chat could not be found.');
  return away({ history: { file, folder, media: keep, live, outside } }, 'entries');
}
if (!isMainThread && workerData && workerData.history) convert(workerData.history).then((entries) => parentPort.postMessage({ entries }), (e) => parentPort.postMessage({ error: e.message }));

if (!isMainThread && workerData && workerData.chats) parentPort.postMessage({ list: list(workerData.chats.known, workerData.chats.projects) });

module.exports = { list, listAway, read, slug, home };
