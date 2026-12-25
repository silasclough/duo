'use strict';
// A tiny MCP tool server. The lead assistant calls it; it passes the tasks to Duo over a private socket.
const net = require('net');
const readline = require('readline');

const models = JSON.parse(process.env.DUO_MODELS || '[]');
const reply = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
const TOOL = {
  name: 'delegate_tasks',
  description: 'Hand self-contained tasks to other AI models working in this same project folder, and get their written results back. Tasks in one call run at the same time, so never let two of them edit the same files. Helpers cannot see this conversation: put everything they need in the task. Check their work before relying on it.',
  inputSchema: {
    type: 'object',
    required: ['tasks'],
    properties: {
      tasks: {
        type: 'array', minItems: 1, maxItems: 6,
        items: {
          type: 'object', required: ['title', 'task'],
          properties: {
            title: { type: 'string', description: 'A few words naming the task' },
            task: { type: 'string', description: 'Full instructions, including file paths and what to report back' },
            model: { type: 'string', enum: models.map((m) => m.id), description: `Leave out to use the user's chosen helper. Options: ${models.map((m) => `${m.id} (${m.name})`).join(', ')}` },
            can_edit: { type: 'boolean', description: 'True only if this helper should change files. Default false.' },
          },
        },
      },
    },
  },
};

function delegate(tasks) {
  return new Promise((ok, no) => {
    const s = net.connect(process.env.DUO_SOCKET, () => s.write(`${JSON.stringify({ token: process.env.DUO_TOKEN, tasks })}\n`));
    let buf = '';
    s.setEncoding('utf8');
    s.on('data', (d) => { buf += d; });
    s.on('end', () => { try { const r = JSON.parse(buf); if (r.error) no(new Error(r.error)); else ok(r.text); } catch { no(new Error('Duo closed the connection.')); } });
    s.on('error', no);
  });
}

readline.createInterface({ input: process.stdin }).on('line', async (l) => {
  let m;
  try { m = JSON.parse(l); } catch { return; }
  if (m.id == null) return;
  if (m.method === 'initialize') reply({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'duo', version: '0.1.0' } } });
  else if (m.method === 'tools/list') reply({ id: m.id, result: { tools: [TOOL] } });
  else if (m.method === 'ping') reply({ id: m.id, result: {} });
  else if (m.method === 'tools/call') {
    try {
      const text = await delegate((m.params.arguments || {}).tasks);
      reply({ id: m.id, result: { content: [{ type: 'text', text }] } });
    } catch (e) { reply({ id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
  } else reply({ id: m.id, error: { code: -32601, message: 'Not supported' } });
}).on('close', () => process.exit(0));
