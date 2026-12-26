'use strict';
// Opens a chat's Claude conversation in the Claude app, to carry on there. It stays the same conversation, so
// claude-follow.js can bring back what is said there.
const { spawn } = require('child_process'); const fs = require('fs');
const { findTool, accountEnv } = require('./tools');

const there = () => fs.existsSync('/Applications/Claude.app') && !!findTool('claude');
// Claude Code only does this from a terminal, so it gets one.
const SCRIPT = 'set timeout 25\nspawn -noecho $env(DUO_TOOL) --desktop --resume $env(DUO_CHAT)\nexpect eof\nlassign [wait] a b c d\nexit $d';
function open(id, account, cwd) {
  if (!/^[\w-]+$/.test(id)) throw new Error('This chat cannot be opened there.');
  return new Promise((ok, no) => {
    const p = spawn('/usr/bin/expect', ['-c', SCRIPT], { cwd, env: { ...accountEnv(account), TERM: 'xterm-256color', DUO_TOOL: findTool('claude'), DUO_CHAT: id }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; const add = (d) => { out = (out + d).slice(-4000); }; p.stdout.on('data', add); p.stderr.on('data', add); const late = setTimeout(() => p.kill(), 30000);
    p.on('error', no); p.on('close', (code) => { clearTimeout(late); if (code === 0) { ok(); return; } const why = out.replace(/\x1b\[[\d;?]*[a-zA-Z]/g, '').trim().split(/[\r\n]+/).pop(); no(new Error(`The Claude app could not open this chat${why ? `: ${why.slice(0, 200)}` : '.'}`)); });
  });
}
module.exports = { open, there };
