'use strict';
// Is a provider's server in reach? Opens a connection and closes it again; nothing is sent.
const net = require('net');
const HOSTS = { claude: 'api.anthropic.com', codex: 'chatgpt.com' };
const DROPPED = /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENETDOWN|ETIMEDOUT|EPIPE)\b|connection (error|dropped|refused)|no internet route/i;

const reachable = (provider, ms = 5000) => new Promise((resolve) => {
  const s = net.connect({ host: HOSTS[provider], port: 443 });
  const end = (ok) => { s.destroy(); resolve(ok); };
  s.setTimeout(ms, () => end(false));
  s.on('connect', () => end(true)).on('error', () => end(false));
});

module.exports = { reachable, DROPPED };
