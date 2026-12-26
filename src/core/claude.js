'use strict';
// Drives the official `claude` tool over its JSON stream.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const readline = require('readline');
const { findTool, accountEnv, userClaudeSettings } = require('./tools');
const { fromClaude, toMs } = require('./usage');
const { imagesOf } = require('./media');
const { DROPPED } = require('./network');
const { BROWSER, SIMULATOR } = require('./names');

const MODES = { ask: 'default', edits: 'acceptEdits', plan: 'plan', full: 'bypassPermissions' };

const SHOWN = { mcp__web__search: 'WebSearch', mcp__web__read: 'WebFetch', ...Object.fromEntries(Object.entries(BROWSER).map(([k, v]) => [`mcp__browser__${k}`, v])), ...Object.fromEntries(Object.entries(SIMULATOR).map(([k, v]) => [`mcp__simulator__${k}`, v])) }; // Duo's stand-ins for local models
const isAgent = (name) => name === 'Agent' || name === 'Task';

function describeTool(tool, input = {}) {
  const name = SHOWN[tool] || tool;
  const i = input;
  const main = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'skill', 'what', 'key', 'direction', 'app', 'device'].find((k) => i[k]);
  const title = i.command || i.file_path || i.notebook_path || i.pattern || i.url || i.query || i.description || i.skill || i.what || i.key || i.direction || '';
  const paths = ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(name) ? [i.file_path || i.notebook_path].filter(Boolean) : [];
  let diff = null;
  if (name === 'Edit' && i.old_string != null) {
    diff = [...String(i.old_string).split('\n').map((l) => `-${l}`), ...String(i.new_string).split('\n').map((l) => `+${l}`)].join('\n');
  } else if (name === 'Write' && i.content != null) diff = String(i.content).split('\n').map((l) => `+${l}`).join('\n');
  // Whatever the title and the diff leave out, so a permission question never hides part of the request.
  const shown = new Set([main, ...(diff == null ? [] : name === 'Edit' ? ['old_string', 'new_string'] : ['content'])]);
  const rest = JSON.stringify(Object.fromEntries(Object.entries(i).filter(([k]) => !shown.has(k))), null, 2);
  const detail = rest.length > 20000 ? `${rest.slice(0, 20000)}\n[… ${rest.length - 20000} more characters not shown …]` : rest;
  return { ...(isAgent(name) ? { task: String(i.prompt || '') } : {}), name, title: String(title), paths, diff: diff && diff.slice(0, 40000), detail: detail === '{}' ? '' : detail };
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : '')).join('\n') : '');

class ClaudeProcess extends EventEmitter {
  constructor(account, args, cwd, env = {}) {
    super();
    const bin = findTool('claude');
    if (!bin) throw new Error('Claude Code is not installed on this Mac.');
    this.waiting = new Map();
    this.n = 0;
    this.err = '';
    this.closed = false;
    this.proc = spawn(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...args], { cwd, env: { ...accountEnv(account), ...env }, stdio: 'pipe' });
    this.proc.stdin.on('error', () => {});
    this.proc.stderr.on('data', (d) => { this.err = (this.err + d).slice(-4000); });
    readline.createInterface({ input: this.proc.stdout }).on('line', (l) => {
      let m;
      try { m = JSON.parse(l); } catch { return; }
      if (m.type === 'control_response') {
        const w = this.waiting.get(m.response.request_id);
        if (w) {
          this.waiting.delete(m.response.request_id);
          if (m.response.subtype === 'success') w.ok(m.response.response || {}); else w.no(new Error(m.response.error));
        }
      } else this.emit('message', m);
    });
    const end = (msg) => {
      if (this.closed) return;
      this.closed = true;
      for (const w of this.waiting.values()) w.no(new Error(msg));
      this.waiting.clear();
      this.emit('exit', msg);
    };
    this.proc.on('error', (e) => end(e.message));
    this.proc.on('close', (code) => end(this.err.trim() || `Claude Code stopped (code ${code}).`));
  }
  write(o) { if (!this.closed) this.proc.stdin.write(`${JSON.stringify(o)}\n`); }
  request(req, timeout = 30000) {
    if (this.closed) return Promise.reject(new Error('Claude Code is not running.'));
    const id = `duo-${(this.n += 1)}`;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.waiting.delete(id); no(new Error('Claude Code did not answer in time.')); }, timeout);
      this.waiting.set(id, { ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
      this.write({ type: 'control_request', request_id: id, request: req });
    });
  }
  kill() {
    if (this.closed) return;
    this.proc.stdin.end();
    this.proc.kill('SIGTERM');
    setTimeout(() => { if (!this.closed) this.proc.kill('SIGKILL'); }, 4000).unref();
  }
}

// Signed-in accounts send "Opus 5.6" as the name; signed-out ones send "Opus" and put the version in the description.
function modelName(m) {
  const first = (m.description || '').split(' · ');
  return /\d/.test(m.displayName || '') || first.length < 2 ? m.displayName || m.value : first[0];
}

// Reads plan, usage and models without sending a message, so it costs no usage.
async function inspect(account, cwd) {
  const p = new ClaudeProcess(account, ['--no-session-persistence', '--strict-mcp-config'], cwd);
  p.on('exit', () => {});
  try {
    const init = await p.request({ subtype: 'initialize' });
    const usage = await p.request({ subtype: 'get_usage', skip_behaviors: true });
    const models = (init.models || []).filter((m) => m.value !== 'default').map((m) => ({
      id: m.value, name: modelName(m), older: !!m.overflow, resolved: m.resolvedModel || '',
      efforts: m.supportedEffortLevels || [], isDefault: false,
    }));
    const def = (init.models || []).find((m) => m.value === 'default');
    if (def) { const d = models.find((m) => m.resolved === def.resolvedModel); if (d) d.isDefault = true; }
    const a = init.account || {};
    return { email: a.email || null, org: a.organization || null, plan: usage.subscription_type || a.subscriptionType || null, signedIn: !!a.email || !!usage.subscription_type, usage: fromClaude(usage), models };
  } finally { p.kill(); }
}

const LIMIT_TEXT = /(usage|session|weekly|5-hour|opus|sonnet|fable|extra usage|credit)[^.\n]{0,40}(limit|exhausted|balance)|limit reached|out of (extra )?usage|hit your[^.\n]{0,40}limit/i;

// Why a request is being sent again. No status means no answer came back at all.
const RETRY = { 429: 'Claude is limiting requests', 529: 'Claude is busy' };
const retryReason = (m) => (m.error_status === null ? 'No connection to Claude' : RETRY[m.error_status] || 'Claude had a problem');

class ClaudeSession extends EventEmitter {
  constructor({ account, cwd, model, effort, mode, resume, copy, notes, tool, web, browser, simulator, env }) {
    super();
    const args = ['--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', MODES[mode] || 'default'];
    if (model) args.push('--model', model);
    if (effort && effort !== 'default') args.push('--effort', effort);
    if (resume) args.push('--resume', resume);
    if (resume && copy) args.push('--fork-session'); // an imported chat: leave the original alone
    if (notes) args.push('--append-system-prompt', notes);
    const servers = { ...(tool && { duo: { type: 'stdio', ...tool, timeout: 3600000 } }), ...(web && { web: { type: 'stdio', ...web } }), ...(browser && { browser: { type: 'stdio', ...browser } }), ...(simulator && { simulator: { type: 'stdio', ...simulator } }) };
    const allowed = [...(tool ? ['mcp__duo__delegate_tasks'] : []), ...(web ? ['mcp__web__search', 'mcp__web__read'] : []), ...(browser ? ['mcp__browser'] : []), ...(simulator ? ['mcp__simulator'] : [])];
    if (allowed.length) args.push('--mcp-config', JSON.stringify({ mcpServers: servers }), '--allowedTools', allowed.join(','));
    const settings = !account.system && userClaudeSettings();
    if (settings) args.push('--settings', settings);
    if (account.provider === 'local') args.push('--disallowedTools', 'WebSearch'); // runs on Anthropic's servers only
    this.sessionId = (!copy && resume) || null;
    this.local = account.provider === 'local';
    this.blocks = new Map();
    this.asks = new Map();
    this.agents = new Set(); // Claude's own agents still working, which can outlast a reply
    this.busy = false;
    this.gen = null; this.made = { n: 0, secs: 0 }; // see clock()
    this.fail = null;
    this.rate = null;
    this.p = new ClaudeProcess(account, args, cwd, env);
    this.p.on('message', (m) => this.handle(m));
    this.p.on('exit', (msg) => {
      if (this.busy) this.finish({ status: this.stopping ? 'interrupted' : 'error', message: msg });
      this.emit('event', { kind: 'closed' });
    });
    this.ready = this.p.request({ subtype: 'initialize' });
    this.ready.catch(() => {});
  }
  get closed() { return this.p.closed; }

  send(text, images = []) {
    this.busy = true; this.fail = null; this.stopping = false; this.down = false;
    const content = [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } })), { type: 'text', text }];
    this.p.write({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: this.sessionId || '' });
  }
  finish(r) {
    this.busy = false; this.tally();
    const speed = this.local && this.made.n >= 8 && this.made.secs >= 0.2 ? this.made.n / this.made.secs : null; this.made = { n: 0, secs: 0 };
    for (const [id, r] of this.asks) if (!r.agent_id || this.p.closed) { this.asks.delete(id); this.emit('event', { kind: 'ask-gone', reqId: id }); }
    this.emit('event', { kind: 'done', ...r, ...(speed && { speed }) });
  }
  // How fast a local model writes. The clock runs from its first token to its last, so reading the prompt and running tools do not count.
  clock(e) {
    const now = performance.now();
    if (e.type === 'message_start') { this.tally(); this.gen = { n: 0, first: now, last: now, told: now, tools: false }; }
    const g = this.gen; if (!g) return;
    if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use') g.tools = true; // may arrive in one go, so the server's total would not fit the time
    if (e.type === 'message_delta') this.tally(e.usage && e.usage.output_tokens);
    if (e.type !== 'content_block_delta') return;
    if (!g.n) { g.first = now; g.told = now; }
    g.n += 1; g.last = now;
    if (g.n >= 8 && now - g.told >= 500) { g.told = now; this.emit('event', { kind: 'speed', speed: (g.n - 1) / ((now - g.first) / 1000) }); }
  }
  // Servers send about one token at a time; their own count, when there is one, is exact.
  tally(count) {
    const g = this.gen; this.gen = null; if (!g || g.n < 2) return;
    this.made.n += (!g.tools && count > g.n ? count : g.n) - 1; this.made.secs += (g.last - g.first) / 1000;
  }

  handle(m) {
    const ev = (e) => this.emit('event', e);
    if (m.type === 'system' && m.subtype === 'background_tasks_changed') { this.agents = new Set((m.tasks || []).filter((t) => t.task_type === 'local_agent').map((t) => t.task_id)); return; }
    if (m.type === 'system' && m.subtype === 'task_started') { if (m.tool_use_id) ev({ kind: 'agent', id: m.tool_use_id, task: m.task_id }); return; }
    if (m.type === 'system' && m.subtype === 'task_notification') { if (m.tool_use_id) ev({ kind: 'agent', id: m.tool_use_id, done: m.status, text: m.summary }); return; }
    if (m.parent_tool_use_id) { this.agentStep(m); return; }
    // An agent finished after the reply had ended, so Claude carries on by itself.
    if (!this.busy && !this.p.closed && ((m.type === 'system' && m.subtype === 'status' && m.status === 'requesting') || m.type === 'assistant' || (m.type === 'stream_event' && m.event.type === 'message_start'))) {
      this.busy = true; this.fail = null; this.stopping = false; ev({ kind: 'wake' });
    }
    if (m.type === 'system' && m.subtype === 'init') { this.sessionId = m.session_id; ev({ kind: 'session', id: m.session_id }); return; }
    if (m.type === 'system' && m.subtype === 'compact_boundary') { ev({ kind: 'notice', text: 'Older messages were summarized to make room.' }); return; }
    if (m.type === 'system' && m.subtype === 'api_retry') { this.down = m.error_status === null; ev({ kind: 'status', text: `${this.local ? 'The server had a problem' : retryReason(m)}. Trying again (${m.attempt} of ${m.max_retries})…` }); return; }
    if (m.type === 'rate_limit_event') { this.rate = m.rate_limit_info; ev({ kind: 'usage', info: m.rate_limit_info }); return; }
    if (m.type === 'control_cancel_request') { this.asks.delete(m.request_id); ev({ kind: 'ask-gone', reqId: m.request_id }); return; }
    if (m.type === 'control_request') { this.ask(m); return; }
    if (m.type === 'stream_event') {
      const e = m.event; if (this.local) this.clock(e);
      if (e.type === 'message_start') { this.cur = e.message.id; this.down = false; }
      if (e.type === 'content_block_delta') {
        const id = `${this.cur}:${e.index}`;
        if (e.delta.type === 'text_delta') ev({ kind: 'delta', id, text: e.delta.text });
        if (e.delta.type === 'thinking_delta' && e.delta.thinking) ev({ kind: 'thinking-delta', id, text: e.delta.thinking });
      }
      return;
    }
    if (m.type === 'assistant') {
      const msg = m.message;
      if (m.error || m.is_api_error_message) { this.fail = { type: m.error, text: textOf(msg.content) }; return; }
      for (const b of msg.content) {
        const n = this.blocks.get(msg.id) || 0;
        this.blocks.set(msg.id, n + 1);
        const id = `${msg.id}:${n}`;
        if (b.type === 'text' && b.text.trim()) ev({ kind: 'text', id, text: b.text });
        else if (b.type === 'thinking' && b.thinking) ev({ kind: 'thinking', id, text: b.thinking });
        else if (b.type === 'tool_use') ev({ kind: 'tool-start', id: b.id, ...describeTool(b.name, b.input) });
      }
      return;
    }
    if (m.type === 'user' && Array.isArray(m.message.content)) {
      for (const b of m.message.content) if (b.type === 'tool_result') ev({ kind: 'tool-end', id: b.tool_use_id, output: textOf(b.content).slice(0, 20000), images: imagesOf(b.content), error: !!b.is_error });
      return;
    }
    if (m.type === 'result') {
      if (this.stopping) { this.finish({ status: 'interrupted' }); return; }
      if (!m.is_error) { this.finish({ status: 'ok' }); return; }
      const text = (this.fail && this.fail.text) || m.result || (m.errors || []).join('\n') || 'Claude Code could not finish.';
      const type = this.fail && this.fail.type;
      const rejected = this.rate && this.rate.status === 'rejected';
      if (['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold'].includes(type)) this.finish({ status: 'auth', message: text });
      else if (type === 'billing_error' || rejected || (type === 'rate_limit' && LIMIT_TEXT.test(text))) {
        const kind = (this.rate && this.rate.rateLimitType) || '';
        const scope = kind.includes('opus') ? 'opus' : kind.includes('sonnet') ? 'sonnet' : kind === 'seven_day_overage_included' || (this.rate && this.rate.errorCode === 'credits_required') ? 'model' : null;
        this.finish({ status: 'limit', message: text, until: rejected ? toMs(this.rate.resetsAt) : null, scope });
      } else this.finish({ status: 'error', message: text, offline: !this.local && !/^API Error: \d{3}\b/.test(text) && (this.down || (!!this.fail && DROPPED.test(text))) });
    }
  }

  // What one of Claude's own agents is doing.
  agentStep(m) {
    const c = m.message && m.message.content; if (!Array.isArray(c)) return;
    const ev = (e) => this.emit('event', { kind: 'agent', id: m.parent_tool_use_id, ...e });
    for (const b of c) {
      if (m.type === 'assistant' && b.type === 'text' && b.text.trim()) ev({ text: b.text, model: m.message.model });
      else if (m.type === 'assistant' && b.type === 'tool_use') ev({ step: { id: b.id, ...describeTool(b.name, b.input) }, model: m.message.model });
      else if (m.type === 'user' && b.type === 'tool_result') ev({ end: { id: b.tool_use_id, error: !!b.is_error } });
    }
  }
  stopAgent(task) { return this.p.request({ subtype: 'stop_task', task_id: task }, 8000); }

  ask(m) {
    const r = m.request;
    if (r.subtype !== 'can_use_tool') {
      this.p.write({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Not supported by this app' } });
      return;
    }
    this.asks.set(m.request_id, r);
    let ask;
    if (r.tool_name === 'AskUserQuestion') {
      ask = { type: 'question', questions: (r.input.questions || []).map((q) => ({ id: q.question, header: q.header, question: q.question, multi: !!q.multiSelect, options: q.options || [], other: true })) };
    } else if (r.tool_name === 'ExitPlanMode') ask = { type: 'plan', plan: r.input.plan || '' };
    else {
      ask = { type: 'permission', ...describeTool(r.tool_name, r.input), reason: r.decision_reason || '', canAlways: !!(r.permission_suggestions || []).length && !r.suppress_always_allow_rule };
    }
    this.emit('event', { kind: 'ask', reqId: m.request_id, ask, agent: r.agent_id || null });
  }
  respond(reqId, a) {
    const r = this.asks.get(reqId);
    if (!r) return;
    this.asks.delete(reqId);
    let response;
    if (a.decision === 'deny') response = { behavior: 'deny', message: a.message || 'The user said no to this. Ask what they would like instead.' };
    else {
      const input = r.tool_name === 'AskUserQuestion'
        ? { ...r.input, answers: Object.fromEntries(Object.entries(a.answers || {}).map(([k, v]) => [k, v.join(', ')])) } : r.input;
      response = { behavior: 'allow', updatedInput: input };
      // "Always" lasts for this conversation only; it never edits the project's own settings.
      if (a.decision === 'always') response.updatedPermissions = (r.permission_suggestions || []).map((s) => ({ ...s, destination: 'session' }));
      if (r.tool_name === 'ExitPlanMode') response.updatedPermissions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }];
    }
    this.p.write({ type: 'control_response', response: { subtype: 'success', request_id: reqId, response } });
  }
  async interrupt() {
    if (!this.busy) return;
    this.stopping = true;
    try { await this.p.request({ subtype: 'interrupt' }, 5000); } catch { this.p.kill(); }
  }
  close() { this.p.kill(); }
}

module.exports = { ClaudeSession, ClaudeProcess, inspect, describeTool, isAgent, modelName, textOf };
