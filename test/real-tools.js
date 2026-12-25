'use strict';
// Optional check against the real tools, signed out, so it uses no plan. Run: node test/real-tools.js
const fs = require('fs'); const os = require('os'); const path = require('path');
const { ClaudeSession, inspect } = require('../src/core/claude'); const { CodexServer, CodexSession } = require('../src/core/codex');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-real-')));
const tool = { command: process.execPath, args: [path.join(__dirname, '../src/core/helper-server.js')], env: { DUO_MODELS: '[{"id":"opus","name":"Opus"}]', DUO_SOCKET: '/x', DUO_TOKEN: 'x' } };
const mk = (n) => { const d = path.join(root, n); fs.mkdirSync(d); return d; };
const wait = (s) => new Promise((ok) => s.on('event', (e) => e.kind === 'done' && ok(e)));
(async () => {
  const cwd = mk('proj'); const c = { provider: 'claude', dir: mk('c') }; const g = { provider: 'codex', dir: mk('g') };
  await Promise.all([
    inspect(c, cwd).then((r) => console.log('claude inspect', r.signedIn, r.models.map((m) => m.name).join(', '))),
    (async () => { const s = new ClaudeSession({ account: c, cwd, model: 'opus', effort: 'low', mode: 'edits', notes: 'n', tool }); await s.ready; await new Promise((ok) => setTimeout(ok, 2500)); console.log('claude helper tool', JSON.stringify((await s.p.request({ subtype: 'mcp_status' })).mcpServers.map((m) => [m.name, m.status, (m.tools || []).map((t) => t.name)]))); const d = wait(s); s.send('hi'); console.log('claude signed out →', (await d).status); s.close(); })(),
    (async () => { const s = new CodexServer(g, cwd); const r = await s.inspect(); console.log('codex inspect', r.signedIn, r.models.map((m) => m.name).join(', ')); const x = new CodexSession({ server: s, cwd, mode: 'edits', notes: 'n', tool }); await x.ready; await new Promise((ok) => setTimeout(ok, 1500)); const st = await s.request('mcpServerStatus/list', { threadId: x.sessionId }); console.log('codex helper tool', JSON.stringify(st.data.filter((m) => m.name === 'duo').map((m) => [m.name, Object.keys(m.tools || {})]))); s.kill(); })(),
  ]);
  fs.rmSync(root, { recursive: true, force: true }); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
