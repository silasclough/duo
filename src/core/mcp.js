'use strict';
// The smallest MCP server that works: lists its tools and runs them, one JSON message per line.
const readline = require('readline');

// tools: [{ name, description, inputSchema, run(args) -> text }]
function serve(name, tools) {
  const reply = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
  // Always loaded: smaller models do not think of looking for a tool they were not shown.
  const list = tools.map(({ run, ...t }) => ({ ...t, _meta: { 'anthropic/alwaysLoad': true } }));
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
        reply({ id: m.id, result: { content: [{ type: 'text', text: await t.run(m.params.arguments || {}) }] } });
      } catch (e) { reply({ id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
    } else reply({ id: m.id, error: { code: -32601, message: 'Not supported' } });
  }).on('close', () => process.exit(0));
}
module.exports = { serve };
