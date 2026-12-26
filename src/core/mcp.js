'use strict';
// The smallest MCP server that works: lists its tools and runs them, one JSON message per line.
const net = require('net');
const readline = require('readline');

// tools: [{ name, description, inputSchema, run(args) -> text, or a list of MCP content }]
function serve(name, tools, { always = true } = {}) {
  const reply = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
  // Always loaded: smaller models do not think of looking for a tool they were not shown.
  const list = tools.map(({ run, ...t }) => (always ? { ...t, _meta: { 'anthropic/alwaysLoad': true } } : t));
  readline.createInterface({ input: process.stdin }).on('line', async (l) => {
    let m;
    try { m = JSON.parse(l); } catch { return; }
    if (m.id == null) return;
    if (m.method === 'initialize') reply({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: '0.1.0' } } });
    else if (m.method === 'tools/list') reply({ id: m.id, result: { tools: list } });
    else if (m.method === 'ping') reply({ id: m.id, result: {} });
    else if (m.method === 'tools/call') {
      const t = tools.find((x) => x.name === m.params.name);
      try {
        if (!t) throw new Error('There is no such tool.');
        const r = await t.run(m.params.arguments || {});
        reply({ id: m.id, result: { content: Array.isArray(r) ? r : [{ type: 'text', text: r }] } });
      } catch (e) { reply({ id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
    } else reply({ id: m.id, error: { code: -32601, message: 'Not supported' } });
  }).on('close', () => process.exit(0));
}
// Asks the running app to do something for the chat this server belongs to.
function duo(message) {
  return new Promise((ok, no) => {
    const s = net.connect(process.env.DUO_SOCKET, () => s.write(`${JSON.stringify({ token: process.env.DUO_TOKEN, ...message })}\n`));
    let buf = '';
    s.setEncoding('utf8');
    s.on('data', (d) => { buf += d; });
    s.on('end', () => { try { const r = JSON.parse(buf); if (r.error) no(new Error(r.error)); else ok(r.content || r.text); } catch { no(new Error('Duo closed the connection.')); } });
    s.on('error', no);
  });
}
module.exports = { serve, duo };
