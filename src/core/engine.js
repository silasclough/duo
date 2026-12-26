'use strict';
// Runs chats: picks the account, sends the message, moves to the next account at a limit, keeps
// the shared record, and runs helpers.
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { newId, used } = require('./store');
const { ClaudeSession, isAgent } = require('./claude');
const { CodexSession } = require('./codex');
const { route, modelFor, describeModel, modelKey, isLocal } = require('./router');
const { explain, isHere } = require('./local');
const { memory, fits } = require('./memory');
const { mergeClaudeLive, blockedBy, usedNow, planSize } = require('./usage');
const { reachable } = require('./network');
const { buildPrompt, CONTINUE_SAME, CONTINUE_DROPPED } = require('./handoff');
const { prepareDir, instructionFiles, memoryIndex } = require('./tools');
const media = require('./media');

const IDLE_MS = 10 * 60 * 1000;
const MAX_DROPS = 5; // failures in a row with the provider in reach before a dropped connection counts as an error
const IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const LOST = /no conversation found|thread not found|no rollout found|signature|conversation .*not found/i;
// Characters of catch-up record that fit beside the tool's own instructions.
const roomFor = (local) => (local ? Math.max(8000, Math.min(70000, (local.context - 18000) * 2)) : undefined);
const SPOKEN = '\n\n(I said this out loud and your reply will be read to me. Answer in a few short, natural sentences without tables or lists. Put code in files or code blocks, which are not read out. A word that looks wrong may be a mishearing.)';
const REAL = new Set(['user', 'assistant', 'tool']);

class Engine extends EventEmitter {
  constructor(store, accounts, { nodeBin = process.execPath } = {}) {
    super();
    Object.assign(this, { store, accounts, nodeBin });
    this.reachable = reachable;
    this.memory = memory;
    this.loading = Promise.resolve(); // local models load one after another, so each can see what the last one took
    this.recheck = 3000; // ms between looks while the connection is down
    this.longest = 5 * 60 * 1000; // then try anyway, in case only a proxy can reach the provider
    this.sessions = new Map(); // chat id -> { session, sig, accountId, timer }
    this.running = new Map(); // chat id -> { stop, sessions:Set, queue:[], status }
    this.asks = new Map(); // ask id -> { threadId, ask, answer }
    this.tokens = new Map(); // token -> chat id
    this.agents = new Map(); // entry id -> { threadId, entry, stop }: every agent since Duo opened
    this.socket = path.join(store.root, 'helpers.sock');
    this.listen();
  }

  // ---- shared record ----
  push(threadId, entry) {
    const e = { id: newId(), ts: Date.now(), ...entry };
    if (!this.store.thread(threadId)) return e; // deleted while it was working: do not write its file again
    this.store.getEntries(threadId).push(e);
    this.touch(threadId, e);
    return e;
  }
  touch(threadId, e) { this.store.saveThread(threadId); this.emit('entry', { threadId, entry: e }); }
  state() { this.store.save(); this.emit('state'); }
  status(threadId, text) { const r = this.running.get(threadId); if (r) { r.status = text; this.emit('status', { threadId, text }); } }
  speed(threadId, speed) { const r = this.running.get(threadId); if (r && (r.speed || null) !== speed) { r.speed = speed; this.emit('speed', { threadId, speed }); } } // tokens per second, local models only

  // keep: asked by an agent that goes on after the reply, so the question outlives the reply too.
  ask(threadId, ask, answer, keep = false) {
    const id = newId();
    this.asks.set(id, { threadId, ask, answer, keep });
    this.emit('ask', { threadId, id, ask });
    return id;
  }
  dropAsk(id) { const a = this.asks.get(id); if (a) { this.asks.delete(id); this.emit('ask-gone', { threadId: a.threadId, id }); } }
  answer(id, a) {
    const x = this.asks.get(id);
    if (!x) return;
    this.dropAsk(id);
    x.answer(a);
  }

  noteUsage(accountId, e) {
    const d = this.store.data;
    if (e.info) {
      const next = mergeClaudeLive(d.usage[accountId], e.info);
      if (next) d.usage[accountId] = next;
      const a = this.store.account(accountId);
      if (a) a.paying = !!e.info.isUsingOverage;
    } else if (e.snapshot && e.snapshot.known) d.usage[accountId] = e.snapshot;
    this.state();
  }

  // ---- one conversation with one account ----
  notesFor(project, helpers, account) {
    const out = [];
    const { shareSetup } = this.store.data.settings;
    // The account Codex itself uses only knows its own file. Everyone else is linked to the right one.
    if (shareSetup && account.system && account.provider === 'codex') {
      const f = instructionFiles().codex;
      if (f && path.basename(f) === 'CLAUDE.md') out.push(`The user's own instructions, from ${f}:\n${fs.readFileSync(f, 'utf8').slice(0, 30000)}`);
    }
    const memory = shareSetup && account.provider !== 'claude' && memoryIndex(project.path);
    if (memory) out.push(`Notes Claude Code has saved about this project, in ${path.dirname(memory)} (open a file there when its line looks relevant; the notes may be out of date):\n${fs.readFileSync(memory, 'utf8').slice(0, account.provider === 'local' ? 2500 : 8000)}`);
    if (project.notes && project.notes.trim()) out.push(`Project notes from the user, shared with every assistant on this project:\n${project.notes.trim()}`);
    if (account.provider === 'local' && this.store.data.settings.webSearch) out.push('You can search the web with mcp__web__search and open a result with mcp__web__read. Do that instead of guessing about recent or uncertain things, and name the pages you used.');
    if (helpers && helpers.id) out.push(`You lead a small team. Use the delegate_tasks tool to hand independent, well-defined parts of bigger jobs to agents (default model: ${helpers.id}). Do small things yourself. Review what agents return before you build on it.`);
    if (helpers) out.push('The delegate_tasks tool runs agents on other models, including other companies\' models. When the user asks for an agent on a model by name, such as Opus, Luna or Astra, use delegate_tasks with that model, not an agent tool of your own. If several versions fit the name, take the first one listed. If none does, say so instead of picking another.');
    if (helpers && helpers.fast) out.push(`Fast mode is on: the user wants jobs finished sooner by running parts at the same time.
- When a job splits into parts that do not need each other's results, hand them all out in ONE delegate_tasks call, up to 12 tasks, so they run together. Use delegate_tasks for this, not an agent tool of your own.
- Get them started quickly: look only as much as you need to split well, and do not work out the solutions yourself. Put what the parts have in common, such as names, formats, interfaces and the user's requirements, in shared, once. Agents cannot see each other or this chat.
- Leave the model out for ordinary parts: a small, quick model does them.${helpers.strong ? ` It gets stuck on hard ones, such as parsers, tricky algorithms or subtle bugs, so set model to ${helpers.strong} for those.` : ''} If the user named a model, use that one.
- Put the parts that will take longest first in the list, because they start first.
- Give every task its own files, never the same file twice, and set can_edit when it should change them. Keep each task narrow and exact, usually one to four sentences. Group very small parts, so that each agent has a worthwhile piece.
- Do not redo what you handed out. When the reports are back, look over the changes, fix what does not fit together, and run the project's checks once.
- When a job is small, or each step needs the one before it, do it yourself without agents. Splitting would only slow it down.`);
    return out.join('\n\n');
  }
  // Tool servers prove which chat they belong to with this.
  token(threadId) {
    let token = [...this.tokens].find(([, t]) => t === threadId)?.[0];
    if (!token) { token = crypto.randomBytes(24).toString('hex'); this.tokens.set(token, threadId); }
    return token;
  }
  // The chat's own page in Duo's browser. `this.browser` is set by the app; there is none in tests without a window.
  browserTool(threadId, account) {
    if (!this.browser || !this.store.data.settings.browser) return null;
    return { command: this.nodeBin, args: [path.join(__dirname, 'browser-server.js').replace('app.asar', 'app.asar.unpacked')], env: { ELECTRON_RUN_AS_NODE: '1', DUO_SOCKET: this.socket, DUO_TOKEN: this.token(threadId), DUO_PICTURES: account.provider === 'local' ? '0' : '1' } };
  }
  // An iOS simulator, when this Mac has Xcode. It is used by looking at pictures, so not by local models.
  simulatorTool(threadId, account) {
    if (!this.simulator || !this.simulator.available || !this.store.data.settings.simulator || account.provider === 'local') return null;
    return { command: this.nodeBin, args: [path.join(__dirname, 'simulator-server.js').replace('app.asar', 'app.asar.unpacked')], env: { ELECTRON_RUN_AS_NODE: '1', DUO_SOCKET: this.socket, DUO_TOKEN: this.token(threadId) } };
  }
  async simulate(threadId, action, args) {
    const thread = this.store.thread(threadId);
    if (!this.simulator || !thread || !this.store.data.settings.simulator) throw new Error('The simulator is turned off in Duo’s settings.');
    if (thread.mode === 'plan' && !['devices', 'open', 'look'].includes(action)) throw new Error('This chat only plans for now, so the simulator can be opened and looked at but not used.');
    return this.simulator.act(threadId, action, args || {}, this.store.project(thread.projectId).path);
  }
  async browse(threadId, action, args) {
    const thread = this.store.thread(threadId);
    if (!this.browser || !thread || !this.store.data.settings.browser) throw new Error('The browser is turned off in Duo’s settings.');
    if (thread.mode === 'plan' && ['click', 'type', 'press'].includes(action)) throw new Error('This chat only plans for now, so pages can be opened and read but not used.');
    return this.browser.act(threadId, action, args || {});
  }
  // What a chat may hand work to: null when off. Unless the user chose otherwise it is on, so any chat can be
  // told to use a model by name. A chat on a local model may be meant to stay on this Mac, so there it is not.
  team(thread, account) {
    const h = thread.helpers;
    if (h && h.off) return null;
    if (!h && account.provider === 'local') return null;
    if (!thread.fast) return h || {};
    // The hard parts go to the model the chat itself uses.
    const id = modelFor(account, thread, this.store.data.settings); const list = this.store.data.models[modelKey(account)] || [];
    const own = list.find((m) => m.id === id) || list.find((m) => m.isDefault) || list[0];
    return { ...h, fast: true, strong: account.provider !== 'local' && own ? own.id : null };
  }
  // Fast mode: small models do the pieces, on the account with the most usage left. Null when there is none.
  quick(thread, tried = new Set()) {
    const d = this.store.data; const found = [];
    for (const account of d.accounts) {
      if (!account.enabled || !account.signedIn || account.provider === 'local' || tried.has(account.id) || (account.askFirst && account.id !== thread.lastAccountId)) continue;
      const key = modelKey(account); const m = (d.models[key] || []).find((x) => !x.older && /haiku|luna/i.test(`${x.id} ${x.name}`));
      if (!m || blockedBy(d.usage[account.id], d.blocks[account.id], describeModel(d.models, key, m.id), d.settings.threshold)) continue;
      found.push({ account, model: m.id, left: planSize(account, d.usage[account.id]) * (100 - this.used(account)) });
    }
    return found.sort((a, b) => b.left - a.left)[0] || null;
  }
  used(account) { const u = this.store.data.usage[account.id]; return Math.max(0, ...((u && u.windows) || []).filter((w) => !w.scope).map((w) => usedNow(w))); }
  // How many agents run at once: more in Fast mode, unless that would run an account dry.
  atOnce(thread) {
    if (!thread.fast) return 3;
    const h = thread.helpers; if (h && isLocal(h.provider)) return 3;
    const pick = h && h.id ? this.route({ model: h, startWith: 'auto' }, new Set()).pick : this.quick(thread);
    return pick && this.used(pick.account) >= 80 ? 2 : 6;
  }
  agentModels(thread) {
    const chosen = (thread.helpers || {}).provider;
    // A local account set to "ask first" is only offered when the user picked it for agents.
    const offered = ([key]) => this.store.data.accounts.some((a) => modelKey(a) === key && a.enabled && a.signedIn && (!isLocal(key) || key === chosen || !a.askFirst));
    return Object.entries(this.store.data.models).filter(offered).flatMap(([, l]) => l).map((m) => ({ id: m.id, name: m.name }));
  }
  maxTasks(thread) { return thread.fast ? 12 : 6; }
  helperTool(threadId) {
    const token = this.token(threadId);
    const models = this.agentModels(this.store.thread(threadId));
    return {
      command: this.nodeBin, args: [path.join(__dirname, 'helper-server.js').replace('app.asar', 'app.asar.unpacked')],
      env: { ELECTRON_RUN_AS_NODE: '1', DUO_SOCKET: this.socket, DUO_TOKEN: token, DUO_MODELS: JSON.stringify(models), DUO_MAX_TASKS: String(this.maxTasks(this.store.thread(threadId))) },
    };
  }
  // Gives local models a web search of their own. Returns null when it is off or not needed.
  webTool(account, env) {
    if (account.provider !== 'local' || !this.store.data.settings.webSearch) return null;
    const room = Math.round(Math.max(5000, Math.min(16000, (Number((env || {}).CLAUDE_CODE_MAX_CONTEXT_TOKENS) || 32000) / 5)));
    return { command: this.nodeBin, args: [path.join(__dirname, 'web-server.js').replace('app.asar', 'app.asar.unpacked')], env: { ELECTRON_RUN_AS_NODE: '1', DUO_ROOM: String(room), ...(process.env.DUO_SEARCH_URL ? { DUO_SEARCH_URL: process.env.DUO_SEARCH_URL } : {}) } };
  }
  open({ account, project, model, effort, mode, resume, copy, helpers, threadId, env, lead }) {
    const list = this.store.data.models[modelKey(account)] || [];
    const m = list.find((x) => x.id === model) || list.find((x) => x.isDefault);
    // Effort names differ a little between models: step down to the nearest one this model has.
    let level = account.provider === 'local' ? 'default' : effort;
    if (level && level !== 'default' && m && m.efforts.length && !m.efforts.includes(level)) level = m.efforts[m.efforts.length - 1];
    prepareDir(account, { share: !!this.store.data.settings.shareSetup });
    const notes = this.notesFor(project, helpers, account);
    const tool = helpers ? this.helperTool(threadId) : null;
    const base = { account, cwd: project.path, model, effort: level, mode, resume, copy, notes, tool, web: this.webTool(account, env), browser: lead ? this.browserTool(threadId, account) : null, simulator: lead ? this.simulatorTool(threadId, account) : null, env };
    return account.provider !== 'codex' ? new ClaudeSession(base) : new CodexSession({ ...base, server: this.accounts.server(account) });
  }

  async mayUse(threadId, run, r, what) {
    const { account, model } = r.pick;
    const names = r.passed.map((w) => w.account.name);
    const list = this.store.data.models[modelKey(account)] || [];
    const m = list.find((x) => x.id === model) || list.find((x) => x.isDefault);
    const here = account.provider === 'local' && isHere(account);
    const note = here && m && !m.loaded && m.size ? `It loads about ${Math.round(m.size / 1e9)} GB into this Mac’s memory.` : '';
    this.status(threadId, 'Waiting for you');
    return new Promise((ok) => {
      run.cancelAsk = () => ok(false);
      this.ask(threadId, { type: 'switch', text: what || `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} out of usage.`, to: account.name, model: this.modelName(account, model), note, other: r.next ? r.next.account.name : null }, (a) => ok(a.decision !== 'deny'));
    });
  }

  // The connection dropped: wait until the provider can be reached. Says whether it was, or null when stopped.
  async reconnect(threadId, run, account, ended = () => false) {
    const began = Date.now(); const halt = () => run.stopped || ended();
    this.status(threadId, `No connection to ${account.provider === 'codex' ? 'ChatGPT' : 'Claude'}. This chat carries on when it’s back.`);
    let back = false;
    while (!halt() && !back && Date.now() - began < this.longest) {
      await new Promise((ok) => {
        const end = () => { clearTimeout(t); run.wake.delete(end); ok(); };
        const t = setTimeout(end, this.recheck);
        run.wake.add(end);
      });
      if (!halt()) back = await this.reachable(account.provider);
    }
    if (halt()) return null;
    this.status(threadId, 'Reconnecting…');
    return back;
  }

  // A local model has to be loaded first. Which model "the default" means is settled here too.
  // `halt` says whether the chat was stopped meanwhile. An agent has nobody to ask, so it does not wait (`waits`).
  async loadLocal(threadId, account, model, halt = () => false, waits = true) {
    if (account.provider !== 'local') return null;
    const l = this.store.data.models[modelKey(account)] || [];
    const m = l.find((x) => x.id === model) || l.find((x) => x.isDefault);
    if (!m) throw new Error(`${account.name} has no models that can use tools.`);
    let force = !waits;
    for (;;) {
      if (halt()) return null;
      let free; const before = this.loading; this.loading = new Promise((ok) => { free = ok; }); // one at a time
      let busy;
      try {
        await before;
        if (halt()) return null;
        busy = this.accounts.loaded.has(`${account.id} ${m.id}`) ? null : await this.makeRoom(account, m, threadId);
        if (halt()) return null;
        if (!busy || force) {
          if (!this.isLoaded(account, m.id)) this.status(threadId, `${account.name} is loading ${m.name}. This can take a minute or two.`);
          const l = await this.accounts.useLocal(account, m.id);
          this.accounts.check(account.id).catch(() => {}); // the menu says which model is loaded
          return { id: m.id, ...l };
        }
      } finally { free(); }
      if (!await this.waitForRoom(threadId, account, m, busy, halt)) return null;
      force = busy.anyway;
    }
  }
  isLoaded(account, id) { const m = (this.store.data.models[modelKey(account)] || []).find((x) => x.id === id); return !!(m && m.loaded); }
  // Which chats have this local model open. Null while an agent uses it, or a chat is working.
  idleUsers(key, uses) {
    const l = [...this.sessions].filter(([, s]) => s.local && s.local.key === key);
    return l.length === uses && l.every(([id, s]) => !this.running.has(id) && !(s.session.agents && s.session.agents.size)) ? l.map(([id]) => id) : null;
  }
  // Sees to it that a model fits in this Mac's memory. First what is already leaving has to be gone, then quiet chats
  // give up theirs. Models that Duo did not load are never touched. Returns what is in the way when that is not enough.
  async makeRoom(account, m, threadId) {
    for (;;) {
      if (this.accounts.leaving.size) { this.status(threadId, 'Freeing memory…'); await Promise.all(this.accounts.leaving); }
      if (!isHere(account)) return null;
      const servers = this.store.data.accounts.filter((a) => a.provider === 'local' && a.signedIn && isHere(a));
      await Promise.all(servers.map((a) => this.accounts.check(a.id)));
      if (this.isLoaded(account, m.id)) return null;
      const taken = servers.flatMap((a) => this.store.data.models[modelKey(a)] || []).reduce((n, x) => n + (x.loaded && x.size ? x.size : 0), 0);
      if (fits(m.size, taken, await this.memory())) return null;
      const ours = [...this.accounts.loaded].filter(([, l]) => l.instance && isHere(l.account)); // oldest first
      const quiet = ours.map(([key, l]) => this.idleUsers(key, l.uses)).find(Boolean);
      if (!quiet) return ours.length ? { key: ours[0][0], ...ours[0][1] } : null; // nothing of ours to clear: the server decides
      for (const id of quiet) this.closeSession(id);
    }
  }
  // Another chat is using the memory. It is never cut off: this one goes on when that is done, or when the user says so.
  waitForRoom(threadId, account, m, busy, halt) {
    const [id] = [...this.sessions].find(([, s]) => s.local && s.local.key === busy.key) || [];
    const other = id && this.store.thread(id); const model = this.modelName(busy.account, busy.model);
    this.status(threadId, 'Waiting for memory');
    return new Promise((ok) => {
      let ask; let timer;
      const end = (go) => { clearInterval(timer); this.dropAsk(ask); ok(go); };
      timer = setInterval(() => {
        const l = this.accounts.loaded.get(busy.key);
        if (halt()) end(false); else if (!l || this.idleUsers(busy.key, l.uses)) end(true);
      }, 300);
      ask = this.ask(threadId, { type: 'switch', wait: true, text: `${other ? `“${other.title}”` : 'Another chat'} is still working with ${model}. Both models may not fit in memory.`, to: account.name, model: m.name, note: 'This chat goes on by itself when that one is done.', other: null }, (a) => {
        if (a.decision === 'deny') { end(false); this.stop(threadId); } else { busy.anyway = true; end(true); }
      });
    });
  }

  // Sends one prompt and records what comes back through `sink`. Resolves when the reply ends.
  // With no text it follows a reply that the assistant started by itself.
  drive({ session, accountId, threadId, sink, text, images, label, watched }) {
    return new Promise((resolve) => {
      const mine = new Map(); // provider ask id -> Duo ask id
      const partial = new Map();
      const on = (e) => {
        if (['text', 'thinking', 'tool-start'].includes(e.kind)) this.status(threadId, '');
        if (e.kind === 'usage') this.noteUsage(accountId, e);
        else if (e.kind === 'speed') { if (watched) this.speed(threadId, e.speed); } // an agent's speed is not the chat's
        else if (e.kind === 'status') this.status(threadId, e.text);
        else if ((e.kind === 'ask' && e.agent && watched) || e.kind === 'agent' || e.kind === 'wake') return; // see watch()
        else if (e.kind === 'ask') {
          mine.set(e.reqId, this.ask(threadId, { ...e.ask, from: label, accountId }, (a) => session.respond(e.reqId, a)));
        } else if (e.kind === 'ask-gone') { if (mine.has(e.reqId)) this.dropAsk(mine.get(e.reqId)); } else if (e.kind === 'done') {
          session.off('event', on);
          for (const id of mine.values()) this.dropAsk(id);
          // Keep the unfinished sentence when a reply is cut off.
          if (e.status !== 'ok') for (const [id, t] of partial) if (t.trim()) sink({ kind: 'text', id, text: t, cut: true });
          if (watched) { this.speed(threadId, null); if (e.speed) sink({ kind: 'speed', speed: e.speed }); }
          resolve(e);
        } else {
          if (e.kind === 'delta') { partial.set(e.id, (partial.get(e.id) || '') + e.text); this.status(threadId, ''); }
          if (e.kind === 'text') partial.delete(e.id);
          sink(e);
        }
      };
      session.on('event', on);
      if (text != null) session.send(text, images);
    });
  }

  // ---- agents: Duo's helpers and Claude's own ----
  track(threadId, entry, stop) {
    this.agents.set(entry.id, { threadId, entry, stop });
    const done = [...this.agents].filter(([, a]) => a.entry.status !== 'running');
    for (const [id] of done.slice(0, Math.max(0, done.length - 60))) this.agents.delete(id);
    this.emit('state');
  }
  settle(a, status, text) {
    const e = a.entry; if (e.status !== 'running') return;
    e.status = status; e.ended = Date.now(); if (text) e.text = text;
    for (const s of e.steps) if (s.status === 'running') s.status = status === 'ok' ? 'ok' : 'stopped';
    this.touch(a.threadId, e); this.emit('state');
  }
  stopAgent(id) { const a = this.agents.get(id); if (a && a.entry.status === 'running' && a.stop) return a.stop(); return null; }
  // Is anything still going, even if no reply is being written?
  busy() { return this.running.size > 0 || [...this.sessions.values()].some((s) => s.session.agents && s.session.agents.size); }

  // Follows a session for as long as it is open: its agents work on between replies.
  watch(threadId, live) {
    const { session } = live; const asks = new Map(); live.agents = new Map(); // tool call -> agent
    session.on('event', (e) => {
      if (e.kind === 'wake') { this.wake(threadId, live); return; }
      if (e.kind === 'ask' && e.agent) {
        const a = [...live.agents.values()].find((x) => x.task === e.agent);
        asks.set(e.reqId, this.ask(threadId, { ...e.ask, from: `Agent: ${a ? a.entry.title : 'working in the background'}`, accountId: live.accountId }, (x) => session.respond(e.reqId, x), true));
      } else if (e.kind === 'ask-gone') { if (asks.has(e.reqId)) this.dropAsk(asks.get(e.reqId)); } else if (e.kind === 'agent') {
        const a = live.agents.get(e.id); if (!a) return;
        if (e.task) a.task = e.task;
        if (e.model) { const m = (this.store.data.models.claude || []).find((x) => x.resolved === e.model || x.id === e.model); a.entry.model = m ? m.name : e.model; }
        if (e.done) { this.settle(a, e.done === 'completed' ? 'ok' : e.done === 'failed' ? 'error' : 'stopped', e.text); return; }
        if (e.text) a.entry.text = e.text;
        if (e.step) a.entry.steps.push({ type: 'tool', id: e.step.id, name: e.step.name, title: e.step.title, status: 'running' });
        if (e.end) { const s = a.entry.steps.find((x) => x.id === e.end.id); if (s) s.status = e.end.error ? 'error' : 'ok'; }
        this.touch(threadId, a.entry);
      } else if (e.kind === 'closed') for (const a of live.agents.values()) this.settle(a, 'stopped');
    });
  }
  // An agent reported back after the reply had ended, and the assistant is answering that.
  wake(threadId, live) {
    const thread = this.store.thread(threadId); const account = this.store.account(live.accountId);
    if (!thread || !account || this.running.has(threadId)) return;
    clearTimeout(live.timer);
    const run = this.begin(threadId, 'An agent reported back…');
    this.follow(thread, (async () => {
      const entries = this.store.getEntries(threadId); const sink = this.sinkFor(threadId, account, live.model, live);
      run.sessions.add(live.session);
      const res = await this.drive({ session: live.session, accountId: account.id, threadId, sink, text: null, label: account.name, watched: true });
      sink.end();
      const leg = thread.legs[this.legKey(account)]; if (leg) leg.synced = entries.length;
      this.rest(threadId, live);
      if (run.stopped || res.status === 'interrupted') this.push(threadId, { type: 'notice', text: 'Stopped.' });
      else if (res.status !== 'ok') { if (res.status === 'limit') this.markLimit(account, live.model, res); this.push(threadId, { type: 'error', text: `${res.message || 'The follow-up stopped.'} Send a message to carry on.` }); }
      else if (account.provider !== 'local') this.accounts.check(account.id);
    })());
  }
  // Closes a quiet session after a while, but never one whose agents are still at work.
  rest(threadId, live) {
    clearTimeout(live.timer);
    live.timer = setTimeout(() => { if (this.sessions.get(threadId) !== live) return; if (live.session.agents && live.session.agents.size) this.rest(threadId, live); else this.closeSession(threadId); }, IDLE_MS);
    live.timer.unref();
  }

  sinkFor(threadId, account, model, live) {
    const project = this.store.project(this.store.thread(threadId).projectId);
    const who = { accountId: account.id, provider: account.provider, model, by: this.modelName(account, model) };
    const tools = new Map(); let said = null;
    const rel = (p) => (p.startsWith(`${project.path}/`) ? p.slice(project.path.length + 1) : p);
    const sink = (e) => {
      if (e.kind === 'delta' || e.kind === 'thinking-delta') this.emit('delta', { threadId, id: e.id, kind: e.kind === 'delta' ? 'assistant' : 'thinking', text: e.text, ...who });
      else if (e.kind === 'text') said = this.push(threadId, { type: 'assistant', streamId: e.id, text: e.text, cut: e.cut, ...who });
      else if (e.kind === 'speed') { if (said) { said.speed = e.speed; this.touch(threadId, said); } }
      else if (e.kind === 'thinking') this.push(threadId, { type: 'thinking', streamId: e.id, text: e.text, ...who });
      else if (e.kind === 'notice') this.push(threadId, { type: 'notice', text: e.text });
      else if (e.kind === 'tool-start') {
        if (/delegate_tasks/.test(e.name)) return; // helpers get their own cards
        if (isAgent(e.name) && live && live.agents) {
          const a = { threadId, task: null, entry: this.push(threadId, { type: 'helper', own: true, title: e.title || 'Agent', task: e.task || '', model: '', account: account.name, provider: account.provider, status: 'running', steps: [], text: '' }) };
          live.agents.set(e.id, a); this.track(threadId, a.entry, () => (a.task ? live.session.stopAgent(a.task) : null));
          return;
        }
        tools.set(e.id, this.push(threadId, { type: 'tool', name: e.name, title: e.title.replace(`${project.path}/`, ''), detail: e.detail, diff: e.diff, paths: (e.paths || []).map(rel), status: 'running', output: '' }));
      } else if (e.kind === 'tool-end' && live && live.agents && live.agents.has(e.id)) {
        // Sent off to work in the background: its card stays open until it reports back.
        if (!/^Async agent launched/.test(e.output)) { const a = live.agents.get(e.id); this.settle(a, e.error ? 'error' : 'ok', a.entry.text || e.output); }
      } else if (e.kind === 'tool-end' && tools.has(e.id)) {
        const t = tools.get(e.id);
        Object.assign(t, { status: e.error ? 'error' : 'ok', output: e.output });
        if (e.diff) t.diff = e.diff;
        if (e.paths && e.paths.length) t.paths = e.paths.map(rel);
        const seen = this.pictures(threadId, e, ['Bash', 'Command'].includes(t.name) ? media.made(project.path, t.title, t.ts) : []);
        if (seen.length) t.media = seen;
        tools.delete(e.id);
        this.touch(threadId, t);
      }
    };
    sink.end = () => { for (const t of tools.values()) { t.status = 'stopped'; this.touch(threadId, t); } tools.clear(); };
    return sink;
  }

  // Pictures a step returned (copied, because the original may be temporary) or made. Never worth failing a chat over.
  mediaDir(threadId) { return path.join(this.store.root, 'media', threadId); }
  pictures(threadId, e, made = []) {
    if (!this.store.thread(threadId)) return [];
    let copies = [];
    try { copies = media.save(this.mediaDir(threadId), e.images || []); } catch (x) { this.emit('problem', x.message); }
    return [...(e.media || []), ...copies, ...made];
  }
  images(files) {
    return (files || []).filter((f) => IMAGE[path.extname(f.path).toLowerCase()] && fs.existsSync(f.path)).map((f) => ({
      path: f.path, mime: IMAGE[path.extname(f.path).toLowerCase()], data: fs.readFileSync(f.path).toString('base64'),
    }));
  }
  withFiles(text, files) {
    const list = (files || []).map((f) => f.path);
    return list.length ? `${text}\n\nAttached files:\n${list.map((p) => `- ${p}`).join('\n')}` : text;
  }

  // Shared by chats and helpers: remember that an account is out, and for how long.
  markLimit(account, model, r) {
    const text = describeModel(this.store.data.models, modelKey(account), model);
    const scope = r.scope === 'model' ? (text.toLowerCase().match(/opus|fable|sonnet|haiku/) || [text.split(' ')[0]])[0] : r.scope;
    this.store.data.blocks[account.id] = { until: r.until || Date.now() + 30 * 60 * 1000, scope: scope || null, label: 'Limit reached' };
    this.accounts.check(account.id);
    this.state();
  }
  route(thread, tried) {
    const d = this.store.data;
    return route({ accounts: d.accounts, thread, settings: d.settings, usage: d.usage, blocks: d.blocks, models: d.models, tried });
  }
  // Who would answer the next message as things stand, and which accounts ahead of that one are used up.
  next(thread) {
    const r = this.route(thread, new Set()); const { pick } = r; const out = (pick ? r.passed : r.waiting).map((w) => ({ id: w.account.id, name: w.account.name, until: w.until || null }));
    return { id: pick ? pick.account.id : null, model: pick ? this.modelName(pick.account, pick.model) : '', modelId: pick ? pick.model : '', out, reason: r.reason, missing: !!r.missingProvider };
  }
  modelName(account, model) {
    const l = this.store.data.models[modelKey(account)] || [];
    const m = l.find((x) => x.id === model) || l.find((x) => x.isDefault);
    return m ? m.name : model || 'default model';
  }
  whyNone(r) {
    if (r.reason === 'none') return 'No signed-in account is ready. Add one, or turn one on, under Accounts.';
    if (r.reason === 'local') return r.account ? `${r.account.name} is ${r.account.enabled ? 'not running. Open it' : 'turned off in Duo. Turn it on under Accounts'} and send this again, or choose another model.` : 'That local server is no longer in Duo. Choose another model.';
    const soonest = r.waiting.filter((w) => w.until).sort((a, b) => a.until - b.until)[0];
    return soonest
      ? `Every account available for this chat is out of usage. ${soonest.account.name} comes back first, ${new Date(soonest.until).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`
      : 'No other account could take over.';
  }

  // ---- chats ----
  legKey(a) { return a.provider === 'claude' && a.shared ? 'claude' : `${a.provider}:${a.id}`; }

  send(threadId, text, files = [], { voice = false } = {}) {
    const thread = this.store.thread(threadId);
    if (!thread || (!text.trim() && !files.length)) return;
    const run = this.running.get(threadId);
    if (run) { run.queue.push({ id: newId(), text, files, voice }); this.emit('queue', { threadId, queue: run.queue }); return; }
    this.begin(threadId, 'Starting…');
    this.follow(thread, this.turn(thread, text, files, voice));
  }
  // Goes back to just before one of the user's messages. The next one starts from Duo's own record up to there,
  // because the tools' own conversations still hold what came after it.
  rewind(threadId, entryId) {
    const thread = this.store.thread(threadId); if (!thread) throw new Error('That chat is no longer in Duo.');
    if (this.running.has(threadId)) throw new Error('Wait until this reply is finished, or stop it first.');
    const list = this.store.getEntries(threadId); const i = list.findIndex((e) => e.id === entryId && e.type === 'user'); if (i < 0) throw new Error('That message is no longer in this chat.');
    this.closeSession(threadId);
    this.store.data.skip.chats.push(...Object.values(thread.legs || {}).map((l) => l.id).filter(Boolean)); // or they could come back as chats of their own
    list.splice(i); thread.legs = {}; const by = list.filter((e) => e.accountId || e.toId).pop(); thread.lastAccountId = by ? by.accountId || by.toId : null;
    this.store.count(thread, list); this.store.saveThread(threadId); this.store.save(); this.state();
  }
  // Takes a waiting message back, to edit or drop it. Null if it has just been sent.
  unqueue(threadId, id) {
    const run = this.running.get(threadId); const i = run ? run.queue.findIndex((q) => q.id === id) : -1;
    if (i < 0) return null;
    const [q] = run.queue.splice(i, 1); this.emit('queue', { threadId, queue: run.queue });
    return { text: q.text, files: q.files };
  }
  // Ends the current reply and sends what is waiting straight away.
  sendNow(threadId) { const run = this.running.get(threadId); if (run && run.queue.length) { run.now = true; this.stop(threadId); } }

  begin(threadId, status) {
    const run = { queue: [], sessions: new Set(), wake: new Set(), stopped: false, status, began: Date.now() };
    this.running.set(threadId, run); this.emit('state');
    return run;
  }
  // Tidies up when a reply ends, then sends what was waiting.
  follow(thread, work) {
    const threadId = thread.id;
    work.catch((e) => this.push(threadId, { type: 'error', text: e.message }))
      .finally(() => {
        const r = this.running.get(threadId);
        this.running.delete(threadId);
        thread.updatedAt = Date.now();
        for (const [id, a] of this.asks) if (a.threadId === threadId && !a.keep) this.dropAsk(id);
        const go = r.queue.length > 0 && (!r.stopped || !!r.now);
        this.state();
        this.emit('queue', { threadId, queue: [] });
        this.emit('finished', { threadId, stopped: r.stopped, more: go, failed: (this.store.getEntries(threadId).at(-1) || {}).type === 'error' });
        if (r.queue.length && !this.closing && this.store.thread(threadId)) {
          if (!go) this.emit('unsent', { threadId, items: r.queue });
          else this.send(threadId, r.queue.map((q) => q.text).join('\n\n'), r.queue.flatMap((q) => q.files), { voice: r.queue.some((q) => q.voice) });
        }
      });
  }

  async turn(thread, text, files, voice) {
    const id = thread.id;
    const run = this.running.get(id);
    const project = this.store.project(thread.projectId);
    if (project && project.loose) this.store.loose(); // makes its folder again if it is gone
    if (!project || !fs.existsSync(project.path)) throw new Error('This project folder is missing. If it is on an external drive, reconnect it and try again.');
    const entries = this.store.getEntries(id);
    if (thread.title === 'New chat') thread.title = (text.trim().split('\n')[0] || 'Attached files').slice(0, 70);
    const userEntry = this.push(id, { type: 'user', text, files, ...(voice ? { voice } : {}) });
    if (thread.fresh) { delete thread.fresh; thread.createdAt = Date.now(); thread.updatedAt = Date.now(); } // now it belongs in the list
    thread.sentAt = userEntry.ts || Date.now(); used(thread, thread.sentAt); this.store.save();
    const { settings } = this.store.data;
    const tried = new Set();
    const reset = new Set();
    let continuing = false; let dropped = false; let drops = 0; let declined = null; let what = '';
    await this.accounts.checkLocal();

    while (!run.stopped) {
      const r = this.route(thread, tried);
      if (!r.pick) { this.push(id, declined ? { type: 'notice', text: `You chose not to switch to ${declined}, so this chat stopped here.` } : { type: 'error', text: this.whyNone(r) }); return; }
      const { account, model } = r.pick;
      const last = thread.lastAccountId && this.store.account(thread.lastAccountId);
      // Only moves caused by a limit are questioned, not an account the user picked or is already on.
      if (account.askFirst && !(last && last.id === account.id) && (continuing || r.passed.length)) {
        if (!await this.mayUse(id, run, r, what)) { if (run.stopped) break; declined = account.name; tried.add(account.id); continue; }
      }
      if (last && last.id !== account.id) {
        const out = continuing || r.waiting.some((w) => w.account.id === last.id);
        const lastSwitch = entries.filter((e) => e.type === 'switch').pop();
        const why = out ? 'limit' : lastSwitch && lastSwitch.why === 'limit' && lastSwitch.from === account.name ? 'back' : 'model';
        this.push(id, { type: 'switch', from: last.name, to: account.name, fromId: last.id, toId: account.id, fromProvider: last.provider, provider: account.provider, model: this.modelName(account, model), why });
      }
      // A new chat whose first choice is used up says so too.
      if (!last && !continuing && r.passed.length && r.first && r.first.id !== account.id) this.push(id, { type: 'switch', from: r.first.name, to: account.name, fromId: r.first.id, toId: account.id, fromProvider: r.first.provider, provider: account.provider, model: this.modelName(account, model), why: 'limit' });
      thread.lastAccountId = account.id;
      thread.lastModel = this.modelName(account, model);
      this.status(id, `${account.name} is starting…`);
      this.state();

      const key = this.legKey(account);
      const leg = thread.legs[key];
      const helpers = this.team(thread, account); const offer = helpers ? this.agentModels(thread).map((m) => m.id) : null;
      const sig = JSON.stringify([account.id, project.path, model, thread.effort, thread.mode, helpers, offer, project.notes, account.provider === 'local' && settings.webSearch, settings.browser, settings.simulator, this.stamp(account)]);
      let live = this.sessions.get(id);
      if (live && (live.sig !== sig || live.session.closed)) { this.closeSession(id); live = null; }
      if (!live) {
        const loading = this.loadLocal(id, account, model, () => run.stopped);
        const local = await Promise.race([loading, new Promise((ok) => { run.cancelAsk = () => ok(null); })]);
        if (run.stopped) { loading.then((l) => l && l.done(), () => {}); this.push(id, { type: 'notice', text: 'Stopped.' }); return; }
        live = { sig, local, model, accountId: account.id, session: this.open({ account, project, env: local && local.env, model: local ? local.id : model, effort: thread.effort, mode: thread.mode, resume: leg && leg.id, copy: !!(leg && leg.copy), helpers, threadId: id, lead: true }) };
        live.session.on('error', () => {});
        this.watch(id, live);
        this.sessions.set(id, live);
      }
      clearTimeout(live.timer);
      const { session } = live;
      const upTo = continuing ? entries.length : entries.indexOf(userEntry);
      const missed = entries.slice(leg ? leg.synced : 0, upTo).filter((e) => REAL.has(e.type));
      let prompt = this.withFiles(text, files);
      if (voice) prompt += SPOKEN;
      if (missed.length) prompt = buildPrompt({ missed, text: prompt, continuing, dropped, budget: roomFor(live.local) });
      else if (continuing) prompt = dropped ? CONTINUE_DROPPED : CONTINUE_SAME;
      const needsImages = !continuing || missed.includes(userEntry);

      const before = entries.length;
      const sink = this.sinkFor(id, account, model, live);
      run.sessions.add(session);
      const res = await this.drive({ session, accountId: account.id, threadId: id, sink, text: prompt, images: needsImages ? this.images(files) : [], label: account.name, watched: true });
      run.sessions.delete(session);
      sink.end();
      const worked = entries.length > before;
      // Claude Code saves the request before sending it, so a dropped one is already in its conversation.
      const kept = res.offline && account.provider === 'claude';
      if (session.sessionId && (res.status !== 'error' || worked || kept)) thread.legs[key] = { id: session.sessionId, synced: entries.length };
      this.rest(id, live);
      if (run.stopped || res.status === 'interrupted') { this.push(id, { type: 'notice', text: 'Stopped.' }); return; }
      if (res.status === 'ok') { this.accounts.check(account.id); return; }

      if (res.status === 'error') {
        this.closeSession(id);
        // The saved conversation could not be reopened: rebuild it from Duo's own record, once.
        if (leg && !worked && LOST.test(res.message) && !reset.has(key)) { reset.add(key); delete thread.legs[key]; continue; }
        if (worked) drops = 0;
        if (res.offline && drops < MAX_DROPS) {
          const back = await this.reconnect(id, run, account);
          if (back === null) break;
          if (back) drops += 1;
          continuing = true; dropped = true;
          continue;
        }
        this.push(id, { type: 'error', text: account.provider === 'local' ? explain(account, res.message) : res.message });
        return;
      }
      this.closeSession(id);
      if (account.provider === 'local') { this.push(id, { type: 'error', text: explain(account, res.message) }); return; } // no plan, so nothing to run out
      tried.add(account.id);
      if (res.status === 'auth') { account.signedIn = false; account.problem = 'Signed out'; } else this.markLimit(account, model, res);
      what = res.status === 'auth' ? `${account.name} needs you to sign in again.` : `${account.name} ran out of usage.`;
      if (settings.switchMode === 'off') { this.push(id, { type: 'error', text: `${what} Switching is off, so this chat stopped here.` }); return; }
      if (res.status === 'auth') this.push(id, { type: 'notice', text: what });
      continuing = true; dropped = false;
    }
    this.push(id, { type: 'notice', text: 'Stopped.' });
  }

  // Changes when the user edits their instructions, so an open chat reads them again.
  stamp(account) {
    if (!this.store.data.settings.shareSetup) return '';
    const f = instructionFiles()[account.provider === 'codex' ? 'codex' : 'claude'];
    try { return f ? `${f} ${fs.statSync(f).mtimeMs}` : ''; } catch { return ''; }
  }

  stop(threadId) {
    const run = this.running.get(threadId);
    if (!run) return;
    run.stopped = true;
    if (run.cancelAsk) run.cancelAsk();
    for (const f of run.wake || []) f();
    for (const s of run.sessions) s.interrupt();
  }
  closeSession(threadId) {
    const s = this.sessions.get(threadId);
    if (!s) return;
    clearTimeout(s.timer);
    this.sessions.delete(threadId);
    s.session.close();
    for (const a of (s.agents || new Map()).values()) this.settle(a, 'stopped');
    for (const [id, a] of this.asks) if (a.threadId === threadId && a.keep) this.dropAsk(id);
    if (s.local) s.local.done();
  }
  dropAccount(accountId) {
    for (const [id, s] of this.sessions) if (s.accountId === accountId) { this.stop(id); this.closeSession(id); }
  }

  // ---- helpers ----
  listen() {
    fs.rmSync(this.socket, { force: true });
    this.net = net.createServer((c) => {
      let buf = '';
      c.setEncoding('utf8');
      c.on('error', () => {});
      c.on('data', async (d) => {
        buf += d;
        if (buf.length > 2e6) { c.destroy(); return; }
        if (!buf.includes('\n')) return;
        const raw = buf; buf = '';
        let out;
        try {
          const m = JSON.parse(raw);
          const threadId = this.tokens.get(m.token);
          if (!threadId) throw new Error('Not allowed.');
          out = m.simulator ? { content: await this.simulate(threadId, String(m.simulator), m.args) } : m.browser ? { content: await this.browse(threadId, String(m.browser), m.args) } : { text: await this.delegate(threadId, m.tasks, m.shared) };
        } catch (e) { out = { error: e.message }; }
        c.end(JSON.stringify(out));
      });
    });
    this.net.on('error', (e) => this.emit('problem', e.message));
    this.net.listen(this.socket, () => fs.chmodSync(this.socket, 0o600));
  }
  async delegate(threadId, tasks, shared) {
    const run = this.running.get(threadId);
    const thread = this.store.thread(threadId);
    if (!run || run.stopped || !thread || (thread.helpers && thread.helpers.off)) throw new Error('Agents are not available right now.');
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > this.maxTasks(thread)) throw new Error(`Give between 1 and ${this.maxTasks(thread)} tasks.`);
    for (const t of tasks) if (!t || typeof t.task !== 'string' || !t.task.trim()) throw new Error('Every task needs instructions.');
    const results = new Array(tasks.length);
    let n = 0;
    const worker = async () => {
      while (n < tasks.length) {
        const i = n; n += 1;
        try { results[i] = await this.helper(thread, run, typeof shared === 'string' && shared.trim() ? { ...tasks[i], task: `${shared.trim()}\n\nYour task: ${tasks[i].task}` } : tasks[i]); } catch (e) { results[i] = `This agent failed: ${e.message}`; }
      }
    };
    await Promise.all(Array.from({ length: this.atOnce(thread) }, worker));
    return tasks.map((t, i) => `## ${t.title || `Task ${i + 1}`}\n${results[i]}`).join('\n\n');
  }
  async helper(thread, run, t) {
    const d = this.store.data;
    const project = this.store.project(thread.projectId);
    // The model asked for, else the user's choice for agents, else the same one the chat is using.
    const lead = this.store.account(thread.lastAccountId); const quick = !!thread.fast && !t.model && !(thread.helpers && thread.helpers.id); const small = quick && this.quick(thread);
    let model = small ? { provider: modelKey(small.account), id: small.model } : thread.helpers || (lead && { provider: modelKey(lead), id: modelFor(lead, thread, d.settings) });
    if (t.model) {
      const known = d.accounts.some((a) => a.enabled && a.signedIn && (d.models[modelKey(a)] || []).some((m) => m.id === t.model));
      if (!known) throw new Error(`${t.model} is not available. Choose one of: ${this.agentModels(thread).map((m) => m.id).join(', ')}.`);
      for (const [provider, list] of Object.entries(d.models)) if (list.some((m) => m.id === t.model)) model = { provider, id: t.model };
    }
    const canEdit = !!t.can_edit && thread.mode !== 'plan';
    // A helper never gets more freedom than the chat it belongs to.
    const mode = canEdit ? thread.mode : 'ask';
    const task = `${t.task}\n\n${canEdit ? 'Other agents may be working in this folder: change only the files this task is about.' : 'Do not change any files. Report your findings in writing.'} Finish with a short written report.`;
    const card = this.push(thread.id, { type: 'helper', title: t.title || 'Task', task: t.task, model: '', account: '', provider: model.provider, status: 'running', steps: [], text: '' });
    let current = null; let ended = false;
    this.track(thread.id, card, () => { ended = true; for (const f of run.wake || []) f(); if (current) current.interrupt(); });
    try { return await this.work(thread, run, t, { quick, model, canEdit, mode, task, card, open: (s) => { current = s; }, ended: () => ended }); } finally { card.ended = Date.now(); this.touch(thread.id, card); this.emit('state'); }
  }
  async work(thread, run, t, { quick, model, canEdit, mode, task, card, open, ended }) {
    const d = this.store.data; const project = this.store.project(thread.projectId); const pseudo = { model, startWith: 'auto' };
    const record = [{ type: 'user', text: task }];
    // Helpers cannot stop to ask, so they leave "ask first" accounts alone unless already agreed to.
    const agreed = (a) => !a.askFirst || a.id === thread.lastAccountId || (a.provider === 'local' && modelKey(a) === (thread.helpers || {}).provider); // picked by the user, not by the lead assistant
    const tried = new Set(d.accounts.filter((a) => !agreed(a)).map((a) => a.id));
    let again = false; let dropped = false; let drops = 0;
    for (;;) {
      const small = quick && this.quick(thread, tried); const r = small ? { pick: small } : this.route(pseudo, tried);
      const halt = run.stopped || ended();
      if (halt || !r.pick) {
        card.status = halt ? 'stopped' : 'error'; const held = !halt && isLocal(model.provider) && d.accounts.find((a) => modelKey(a) === model.provider && a.signedIn && !agreed(a));
        card.text = halt ? 'Stopped by the user.' : held ? `${held.name} is set to ask you first, so an agent cannot use it by itself. Choose it for agents under More to allow it.` : this.whyNone(r);
        this.touch(thread.id, card);
        return card.text;
      }
      const { account, model: m } = r.pick;
      Object.assign(card, { model: this.modelName(account, m), account: account.name, provider: account.provider });
      this.touch(thread.id, card);
      const local = await this.loadLocal(thread.id, account, m, () => run.stopped || ended(), false).catch((e) => { card.status = 'error'; card.text = e.message; this.touch(thread.id, card); throw e; });
      if (run.stopped || ended()) { if (local) local.done(); continue; } // stopped while the model was loading
      const session = this.open({ account, project, env: local && local.env, model: local ? local.id : m, effort: 'default', mode, threadId: thread.id });
      session.on('error', () => {});
      const steps = new Map(); const had = record.length;
      const sink = (e) => {
        if (e.kind === 'text') { card.text = e.text; record.push({ type: 'assistant', text: e.text }); } else if (e.kind === 'tool-start') {
          const s = { type: 'tool', name: e.name, title: e.title.replace(`${project.path}/`, ''), status: 'running', paths: e.paths || [] };
          steps.set(e.id, s); record.push(s); card.steps.push(s);
        } else if (e.kind === 'tool-end' && steps.has(e.id)) {
          steps.get(e.id).status = e.error ? 'error' : 'ok';
          const seen = this.pictures(thread.id, e); if (seen.length) card.media = [...(card.media || []), ...seen];
        } else return;
        this.touch(thread.id, card);
      };
      run.sessions.add(session); open(session);
      const res = await this.drive({ session, accountId: account.id, threadId: thread.id, sink, text: again ? buildPrompt({ missed: record, continuing: true, dropped, budget: roomFor(local) }) : task, images: [], label: `Agent: ${card.title}` });
      run.sessions.delete(session);
      session.close();
      if (local) local.done();
      for (const s of steps.values()) if (s.status === 'running') s.status = 'stopped';
      if (account.provider !== 'local' && (res.status === 'limit' || res.status === 'auth')) {
        tried.add(account.id);
        if (res.status === 'auth') { account.signedIn = false; account.problem = 'Signed out'; this.state(); } else this.markLimit(account, m, res);
        if (d.settings.switchMode !== 'off') { again = true; dropped = false; continue; }
      } else if (res.offline && (drops = record.length > had ? 0 : drops) < MAX_DROPS) {
        if (await this.reconnect(thread.id, run, account, ended)) drops += 1;
        again = true; dropped = true; continue;
      } else if (res.status === 'ok') this.accounts.check(account.id);
      card.status = res.status === 'ok' ? 'ok' : res.status === 'interrupted' ? 'stopped' : 'error';
      if (res.status !== 'ok') card.text = [card.text, (account.provider === 'local' && res.message ? explain(account, res.message) : res.message) || 'Stopped.'].filter(Boolean).join('\n\n');
      this.touch(thread.id, card);
      const said = card.text || 'Finished without a written report.';
      const asked = t.model && !(modelKey(account) === model.provider && m === model.id);
      return asked ? `(${t.model} was not available, so ${card.model} did this instead. Tell the user.)\n\n${said}` : said;
    }
  }

  close() {
    this.closing = true;
    for (const id of [...this.running.keys()]) this.stop(id);
    for (const id of [...this.sessions.keys()]) this.closeSession(id);
    this.net.close();
    fs.rmSync(this.socket, { force: true });
  }
}

module.exports = { Engine };
