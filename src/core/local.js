'use strict';
// LM Studio, Ollama and similar servers on this Mac or the local network. They answer in the same
// message format as Claude, so the claude tool drives them with no sign-in and no plan.
const { spawn } = require('child_process');

const PRESETS = { ollama: ['Ollama', 'http://localhost:11434'], lmstudio: ['LM Studio', 'http://localhost:1234'] };
const WANT = 65536; // room asked for when Duo loads a model
const LEAST = 24000; // the tool's own instructions need about half of this

function cleanUrl(text) {
  let t = String(text || '').trim();
  if (!t) throw new Error('Enter the server’s address.');
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(t)) t = `http://${t}`;
  let u;
  try { u = new URL(t); } catch { throw new Error('That address is not valid. It should look like http://localhost:1234'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('The address must start with http:// or https://');
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address.');
  return `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
}

async function call(url, body, ms = 2500) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { const e = j && j.error; throw new Error((e && (e.message || (typeof e === 'string' && e))) || `The server answered with error ${r.status}.`); }
  return j;
}
const quiet = (p) => p.catch(() => null);

const model = (id, name, extra) => ({ id, name, older: false, resolved: '', efforts: [], isDefault: false, ...extra });
const readers = {
  async ollama(url) {
    const [tags, ps] = await Promise.all([quiet(call(`${url}/api/tags`)), quiet(call(`${url}/api/ps`))]);
    if (!tags || !Array.isArray(tags.models)) return null;
    const on = new Map(((ps && ps.models) || []).map((m) => [m.name, m.context_length]));
    return tags.models.map((m) => ({ tools: !m.capabilities || m.capabilities.includes('tools'), ...model(m.name, m.name, { size: m.size || null, loaded: on.has(m.name), context: on.get(m.name) || null, max: (m.details && m.details.context_length) || null }) }));
  },
  async lmstudio(url) {
    const r = await quiet(call(`${url}/api/v1/models`));
    if (!r || !Array.isArray(r.models)) return null;
    const list = r.models.filter((m) => m.type === 'llm');
    const same = (m) => list.filter((x) => x.display_name === m.display_name).length > 1;
    return list.map((m) => {
      const on = (m.loaded_instances || [])[0];
      const kind = [m.quantization && m.quantization.name, m.format && m.format.toUpperCase()].filter(Boolean).join(', ');
      return { tools: !!(m.capabilities && m.capabilities.trained_for_tool_use), ...model(m.key, same(m) && kind ? `${m.display_name} (${kind})` : m.display_name || m.key, { size: m.size_bytes || null, loaded: !!on, context: on ? on.config.context_length : null, max: m.max_context_length || null }) };
    });
  },
  async other(url) {
    const r = await quiet(call(`${url}/v1/models`));
    if (!r || !Array.isArray(r.data)) return null;
    return r.data.map((m) => ({ tools: true, ...model(m.id, m.id, { loaded: false, context: null, max: null }) }));
  },
};

// Lists what the server has. Loads nothing.
async function inspect({ url, kind }) {
  for (const k of kind ? [kind] : ['ollama', 'lmstudio', 'other']) {
    const found = await readers[k](url);
    if (!found) continue;
    const models = found.filter((m) => m.tools).map(({ tools, ...m }) => m);
    const first = models.find((m) => m.loaded) || models[0];
    if (first) first.isDefault = true;
    return { kind: k, models, skipped: found.length - models.length };
  }
  return null;
}

const tooSmall = (name, n, where) => new Error(`${name} is loaded with room for only ${n.toLocaleString('en-US')} tokens, and coding chats need at least ${LEAST.toLocaleString('en-US')}. ${where}`);

// Makes sure a model is loaded with enough room. Returns its room and, if Duo loaded it, how to unload it.
async function prepare(account, id) {
  const { url, kind } = account;
  const find = async () => { const r = await inspect(account); return r && r.models.find((m) => m.id === id); };
  const m = await find();
  if (!m) throw new Error(`${account.name} no longer has ${id}. Choose another model.`);
  if (kind === 'lmstudio') {
    const where = 'Eject it in LM Studio and Duo will load it with more.';
    if (m.max && m.max < LEAST) throw tooSmall(m.name, m.max, 'Choose another model.');
    if (m.loaded) { if (m.context < LEAST) throw tooSmall(m.name, m.context, where); return { context: m.context }; }
    const want = Math.min(WANT, m.max || WANT);
    const r = await call(`${url}/api/v1/models/load`, { model: id, context_length: want, echo_load_config: true }, 5 * 60 * 1000);
    return { context: (r.load_config && r.load_config.context_length) || want, instance: r.instance_id };
  }
  if (kind === 'ollama') {
    if (!m.loaded) await call(`${url}/api/generate`, { model: id }, 5 * 60 * 1000); // an empty prompt only loads it
    const n = (await find() || {}).context || m.max;
    if (n && n < LEAST) throw tooSmall(m.name, n, 'Raise the context length in Ollama’s settings, or choose another model.');
    return { context: n || LEAST };
  }
  return { context: 32768 };
}

// Whether this Mac runs the server, so its models use this Mac's memory.
const isHere = (account) => /^https?:\/\/(localhost|127\.|\[::1\])/.test(account.url || '');

// Gives the memory back. Runs on its own so it still happens while Duo is quitting. Resolves when the server is done.
function unload(account, instance) {
  const c = spawn('/usr/bin/curl', ['-sm', '20', '-H', 'content-type: application/json', '-d', JSON.stringify({ instance_id: instance }), `${account.url}/api/v1/models/unload`], { detached: true, stdio: 'ignore' });
  c.unref();
  return new Promise((ok) => { c.on('error', ok); c.on('close', ok); });
}

function env(account, id, context) {
  const out = { ANTHROPIC_BASE_URL: account.url, ANTHROPIC_AUTH_TOKEN: 'local', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0', CLAUDE_CODE_MAX_RETRIES: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(context), CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(Math.min(16000, Math.floor(context / 4))) };
  for (const k of ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) out[k] = id;
  return out;
}

// Server errors can carry a whole crash report. Keep the first line, and name the known fix.
function explain(account, message) {
  const t = String(message || '');
  if (/MTLCompilerService|Unable to build metal library/.test(t)) return `${account.name} lost its connection to this Mac’s graphics chip. Quit and reopen ${account.name}, then send this again.`;
  return `${account.name}: ${t.split(/\n|Traceback/)[0].trim().slice(0, 400) || 'The server could not finish this reply.'}`;
}

module.exports = { explain, PRESETS, cleanUrl, inspect, prepare, unload, isHere, env };
