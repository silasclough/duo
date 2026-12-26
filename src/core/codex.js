'use strict';
// Drives the official `codex app-server`. One server per ChatGPT account, many chats on it.
const { spawn } = require('child_process');
const { BROWSER, SIMULATOR } = require('./names');
const { EventEmitter } = require('events');
const readline = require('readline');
const { findTool, accountEnv } = require('./tools');
const { fromCodex } = require('./usage');
const { imagesOf } = require('./media');

class CodexServer extends EventEmitter {
  constructor(account, cwd) {
    super();
    this.setMaxListeners(0);
    const bin = findTool('codex');
    if (!bin) throw new Error('Codex was not found. Install the ChatGPT app or the Codex command-line tool.');
    this.waiting = new Map(); this.n = 0; this.err = ''; this.closed = false; this.limits = null;
    this.proc = spawn(bin, ['app-server', '-c', 'project_doc_fallback_filenames=["CLAUDE.md"]'], { cwd, env: accountEnv(account), stdio: 'pipe' });
    this.proc.stdin.on('error', () => {});
    this.proc.stderr.on('data', (d) => { this.err = (this.err + d).slice(-3000); });
    readline.createInterface({ input: this.proc.stdout }).on('line', (l) => {
      let m;
      try { m = JSON.parse(l); } catch { return; }
      if (m.method) { this.emit(m.id != null ? 'request' : 'note', m); return; }
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.error) w.no(new Error(m.error.message)); else w.ok(m.result);
    });
    const end = (msg) => {
      if (this.closed) return;
      this.closed = true;
      for (const w of this.waiting.values()) w.no(new Error(msg));
      this.waiting.clear();
      this.emit('exit', msg);
    };
    this.proc.on('error', (e) => end(e.message));
    this.proc.on('close', (code) => end(`Codex stopped (code ${code}).`));
    this.ready = this.request('initialize', { clientInfo: { name: 'duo', title: 'Duo', version: '0.1.0' }, capabilities: { experimentalApi: false } })
      .then(() => this.write({ method: 'initialized' }));
    this.ready.catch(() => {});
  }
  write(o) { if (!this.closed) this.proc.stdin.write(`${JSON.stringify(o)}\n`); }
  request(method, params = {}, timeout = 60000) {
    if (this.closed) return Promise.reject(new Error('Codex is not running.'));
    const id = (this.n += 1);
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.waiting.delete(id); no(new Error('Codex did not answer in time.')); }, timeout);
      this.waiting.set(id, { ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
      this.write({ id, method, params });
    });
  }
  async inspect() {
    await this.ready;
    const [acc, models] = await Promise.all([this.request('account/read', {}), this.request('model/list', {})]);
    const a = acc.account;
    const signedIn = !!a && a.type === 'chatgpt';
    let usage = null;
    if (signedIn) {
      const r = await this.request('account/rateLimits/read', undefined);
      this.limits = r.rateLimits;
      usage = fromCodex(r.rateLimits, a.planType);
    }
    return {
      email: (a && a.email) || null, org: (a && a.workspaceName) || null, plan: (a && a.planType) || null, signedIn, usage,
      models: models.data.filter((m) => !m.hidden).map((m) => ({
        id: m.model, name: m.displayName, resolved: '', isDefault: m.isDefault, efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
      })),
    };
  }
  kill() { if (!this.closed) this.proc.kill('SIGTERM'); }
}

const MODES = {
  ask: { approvalPolicy: 'on-request', sandbox: 'read-only', policy: { type: 'readOnly', networkAccess: false } },
  edits: { approvalPolicy: 'on-request', sandbox: 'workspace-write', policy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } },
  plan: { approvalPolicy: 'never', sandbox: 'read-only', policy: { type: 'readOnly', networkAccess: false } },
  full: { approvalPolicy: 'never', sandbox: 'danger-full-access', policy: { type: 'dangerFullAccess' } },
};

function describeItem(i) {
  if (i.type === 'commandExecution') return { name: 'Command', title: i.command, paths: [], diff: null, detail: '' };
  if (i.type === 'fileChange') return { name: 'Edit', title: i.changes.map((c) => c.path).join(', '), paths: i.changes.map((c) => c.path), diff: i.changes.map((c) => c.diff).join('\n').slice(0, 40000), detail: '' };
  const own = i.type === 'mcpToolCall' && { browser: BROWSER, simulator: SIMULATOR }[i.server];
  if (own && own[i.tool]) { const a = i.arguments || {}; return { name: own[i.tool], title: String(a.url || a.what || a.key || a.direction || a.app || a.device || ''), paths: [], diff: null, detail: a.text ? String(a.text).slice(0, 4000) : '' }; }
  if (i.type === 'mcpToolCall') return { name: i.tool, title: i.server, paths: [], diff: null, detail: JSON.stringify(i.arguments, null, 2).slice(0, 4000) };
  if (i.type === 'webSearch') return { name: 'Web search', title: i.query || '', paths: [], diff: null, detail: '' };
  if (i.type === 'imageView') return { name: 'View image', title: i.path, paths: [], diff: null, detail: '', media: [i.path] };
  if (i.type === 'imageGeneration') return { name: 'Make image', title: i.revisedPrompt || '', paths: [], diff: null, detail: '', media: i.savedPath ? [i.savedPath] : [] };
  return null;
}
// A tool's written answer; its pictures are shown on their own.
const written = (c) => (Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : JSON.stringify(b))).join('\n') : JSON.stringify(c));

class CodexSession extends EventEmitter {
  constructor({ server, cwd, model, effort, mode, resume, notes, tool, browser, simulator }) {
    super();
    Object.assign(this, { server, cwd, model, effort, mode, notes, resume, tool, browser, simulator });
    this.sessionId = null; this.asks = new Map(); this.items = new Map(); this.busy = false; this.turnId = null;
    this.onNote = (m) => this.note(m);
    this.onReq = (m) => this.ask(m);
    this.onExit = (msg) => { if (this.busy) this.finish({ status: 'error', message: msg }); this.emit('event', { kind: 'closed' }); };
    server.on('note', this.onNote); server.on('request', this.onReq); server.on('exit', this.onExit);
    this.ready = this.open();
    this.ready.catch(() => {});
  }
  get closed() { return this.server.closed || this.gone; }
  async open() {
    await this.server.ready;
    const m = MODES[this.mode] || MODES.ask;
    const base = { cwd: this.cwd, approvalPolicy: m.approvalPolicy, sandbox: m.sandbox };
    if (this.model) base.model = this.model;
    const plan = this.mode === 'plan' ? 'Only investigate and propose a plan. Do not change anything.' : '';
    const extra = [this.notes, plan].filter(Boolean).join('\n\n');
    if (extra) base.developerInstructions = extra;
    const servers = { ...(this.tool && { duo: { ...this.tool, tool_timeout_sec: 3600, default_tools_approval_mode: 'approve' } }), ...(this.browser && { browser: { ...this.browser, tool_timeout_sec: 120, default_tools_approval_mode: 'approve' } }), ...(this.simulator && { simulator: { ...this.simulator, tool_timeout_sec: 300, default_tools_approval_mode: 'approve' } }) };
    if (Object.keys(servers).length) base.config = { mcp_servers: servers };
    const r = this.resume
      ? await this.server.request('thread/resume', { threadId: this.resume, excludeTurns: true, ...base })
      : await this.server.request('thread/start', base);
    this.sessionId = r.thread.id;
    this.emit('event', { kind: 'session', id: this.sessionId });
  }
  async send(text, images = []) {
    this.busy = true; this.stopping = false; this.fail = null;
    try {
      await this.ready;
      const p = { threadId: this.sessionId, input: [{ type: 'text', text, text_elements: [] }, ...images.map((i) => ({ type: 'localImage', path: i.path }))], sandboxPolicy: (MODES[this.mode] || MODES.ask).policy };
      if (this.effort && this.effort !== 'default') p.effort = this.effort;
      const r = await this.server.request('turn/start', p);
      this.turnId = this.turnId || (r.turn && r.turn.id);
      if (this.stopping) this.interrupt();
    } catch (e) { if (this.busy) this.finish(this.classify({ message: e.message })); }
  }
  classify(err) {
    const info = err.codexErrorInfo;
    if (info === 'usageLimitExceeded' || /usage limit/i.test(err.message)) {
      const l = this.server.limits;
      const full = l ? [l.primary, l.secondary].filter((w) => w && w.usedPercent >= 100 && w.resetsAt) : [];
      return { status: 'limit', message: err.message, until: full.length ? Math.max(...full.map((w) => w.resetsAt)) * 1000 : null, scope: null };
    }
    if (info === 'unauthorized' || /not logged in|authentication required|401 unauthorized/i.test(err.message)) return { status: 'auth', message: err.message };
    // These name a failed connection; with a status, the server did answer.
    const lost = info && typeof info === 'object' && ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts'].find((k) => info[k]);
    return { status: 'error', message: err.message, offline: !!lost && info[lost].httpStatusCode == null };
  }
  finish(r) {
    this.busy = false; this.turnId = null;
    for (const id of this.asks.keys()) this.emit('event', { kind: 'ask-gone', reqId: id });
    this.asks.clear();
    this.emit('event', { kind: 'done', ...r });
  }
  note({ method, params: p }) {
    const ev = (e) => this.emit('event', e);
    if (method === 'account/rateLimits/updated') {
      const old = this.server.limits || {};
      const now = Object.fromEntries(Object.entries(p.rateLimits).filter(([, v]) => v != null));
      if (!old.limitId || !now.limitId || old.limitId === now.limitId) { this.server.limits = { ...old, ...now }; ev({ kind: 'usage', snapshot: fromCodex(this.server.limits) }); }
      return;
    }
    if (!p || p.threadId !== this.sessionId || !this.sessionId) return;
    if (method === 'turn/started') this.turnId = p.turn.id;
    else if (method === 'item/agentMessage/delta') ev({ kind: 'delta', id: p.itemId, text: p.delta });
    else if (method === 'item/reasoning/summaryTextDelta') ev({ kind: 'thinking-delta', id: p.itemId, text: p.delta });
    else if (method === 'item/started') {
      this.items.set(p.item.id, p.item);
      const d = describeItem(p.item);
      if (d) ev({ kind: 'tool-start', id: p.item.id, ...d });
    } else if (method === 'item/completed') {
      const i = p.item;
      this.items.delete(i.id);
      if (i.type === 'agentMessage' && i.text.trim()) ev({ kind: 'text', id: i.id, text: i.text });
      else if (i.type === 'plan') ev({ kind: 'text', id: i.id, text: i.text });
      else if (i.type === 'reasoning' && i.summary.length) ev({ kind: 'thinking', id: i.id, text: i.summary.join('\n\n') });
      else if (describeItem(i)) {
        const out = i.aggregatedOutput || (i.error && i.error.message) || (i.result && i.result.content ? written(i.result.content) : '');
        ev({ kind: 'tool-end', id: i.id, output: String(out || '').slice(0, 20000), images: i.type === 'imageGeneration' ? (i.savedPath || !i.result ? [] : [{ data: i.result }]) : imagesOf(i.result && i.result.content), error: ['failed', 'declined'].includes(i.status) || (i.exitCode != null && i.exitCode !== 0), ...describeItem(i) });
      }
    } else if (method === 'thread/compacted') ev({ kind: 'notice', text: 'Older messages were summarized to make room.' });
    else if (method === 'error') { if (p.willRetry) ev({ kind: 'status', text: 'Connection trouble. Trying again…' }); else this.fail = p.error; }
    else if (method === 'serverRequest/resolved' && this.asks.has(String(p.requestId))) { this.asks.delete(String(p.requestId)); ev({ kind: 'ask-gone', reqId: String(p.requestId) }); }
    else if (method === 'turn/completed' && this.busy) {
      const { status, error } = p.turn;
      if (status === 'interrupted' || this.stopping) this.finish({ status: 'interrupted' });
      else if (status === 'failed') this.finish(this.classify(error || this.fail || { message: 'Codex could not finish.' }));
      else this.finish({ status: 'ok' });
    }
  }
  ask(m) {
    const p = m.params || {};
    if (p.threadId !== this.sessionId) return;
    const id = String(m.id);
    let ask;
    if (m.method === 'item/commandExecution/requestApproval') ask = { type: 'permission', name: 'Command', title: p.command || (p.networkApprovalContext ? `Network access: ${p.networkApprovalContext.host || ''}` : ''), reason: p.reason || '', canAlways: true, diff: null, detail: '' };
    else if (m.method === 'item/fileChange/requestApproval') ask = { type: 'permission', name: 'Edit', title: p.grantRoot || 'Change files', ...(describeItem(this.items.get(p.itemId) || {}) || {}), reason: p.reason || '', canAlways: true };
    else if (m.method === 'item/tool/requestUserInput') ask = { type: 'question', questions: p.questions.map((q) => ({ id: q.id, header: q.header, question: q.question, multi: false, options: q.options || [], other: q.isOther || !q.options, secret: q.isSecret })) };
    else if (m.method === 'mcpServer/elicitation/request') {
      // Plain yes/no requests are shown; forms and links this app cannot draw are declined.
      const fields = p.requestedSchema && Object.keys(p.requestedSchema.properties || {}).length;
      if (p.mode === 'url' || fields) { this.server.write({ id: m.id, result: { action: 'decline', content: null, _meta: null } }); return; }
      ask = { type: 'permission', name: p.serverName, title: p.message, reason: '', canAlways: false, diff: null, detail: '' };
    }
    else { this.server.write({ id: m.id, error: { code: -32601, message: 'Not supported by this app' } }); return; }
    this.asks.set(id, m);
    this.emit('event', { kind: 'ask', reqId: id, ask });
  }
  respond(reqId, a) {
    const m = this.asks.get(reqId);
    if (!m) return;
    this.asks.delete(reqId);
    const result = m.method === 'item/tool/requestUserInput'
      ? { answers: Object.fromEntries(Object.entries(a.answers || {}).map(([k, v]) => [k, { answers: v }])) }
      : m.method === 'mcpServer/elicitation/request' ? { action: a.decision === 'deny' ? 'decline' : 'accept', content: a.decision === 'deny' ? null : {}, _meta: null }
        : { decision: a.decision === 'deny' ? 'decline' : a.decision === 'always' ? 'acceptForSession' : 'accept' };
    this.server.write({ id: m.id, result });
  }
  async interrupt() {
    if (!this.busy) return;
    this.stopping = true;
    if (!this.turnId) return; // send() stops it as soon as the turn has an id
    try { await this.server.request('turn/interrupt', { threadId: this.sessionId, turnId: this.turnId }, 8000); } catch (e) { if (this.busy) this.finish({ status: 'interrupted', message: e.message }); }
  }
  close() {
    if (this.gone) return;
    this.gone = true;
    this.server.off('note', this.onNote); this.server.off('request', this.onReq); this.server.off('exit', this.onExit);
    if (this.sessionId && !this.server.closed) this.server.request('thread/unsubscribe', { threadId: this.sessionId }).catch(() => {});
  }
}

module.exports = { CodexServer, CodexSession };
