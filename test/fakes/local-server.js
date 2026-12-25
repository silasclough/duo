'use strict';
// Stand-in for LM Studio or Ollama: lists models, loads and unloads them. The fake claude does the talking.
const http = require('http');
exports.start = ({ kind, loaded = 0 }) => new Promise((ok) => {
  const calls = []; let room = loaded;
  const s = http.createServer((q, r) => {
    let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => {
      const body = b ? JSON.parse(b) : {}; const send = (o) => { r.setHeader('content-type', 'application/json'); r.setHeader('connection', 'close'); r.end(JSON.stringify(o)); };
      if (kind === 'ollama' && q.url === '/api/tags') return send({ models: [{ name: 'small-coder', capabilities: ['completion', 'tools'], details: { context_length: 131072 } }, { name: 'no-tools', capabilities: ['completion'] }] });
      if (kind === 'ollama' && q.url === '/api/ps') return send({ models: room ? [{ name: 'small-coder', context_length: room }] : [] });
      if (kind === 'ollama' && q.url === '/api/generate') { room = 65536; return send({}); }
      if (kind === 'lmstudio' && q.url === '/api/v1/models') return send({ models: [{ type: 'llm', key: 'small-coder', display_name: 'Small Coder', size_bytes: 36e9, max_context_length: 131072, loaded_instances: room ? [{ id: 'i', config: { context_length: room } }] : [], capabilities: { trained_for_tool_use: true } }, { type: 'embedding', key: 'e' }] });
      if (kind === 'lmstudio' && q.url === '/api/v1/models/load') { calls.push(`load ${body.model}`); room = body.context_length; return send({ instance_id: 'inst-1', load_config: { context_length: room } }); }
      if (kind === 'lmstudio' && q.url === '/api/v1/models/unload') { calls.push(`unload ${body.instance_id}`); room = 0; return send({}); }
      r.statusCode = 404; return send({ error: 'no' });
    });
  });
  s.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${s.address().port}`, calls, close: () => { s.close(); s.closeAllConnections(); } }));
});
