'use strict';
// Finds the official command-line tools and builds a clean environment for each account.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HOME = os.homedir();
let cachedPath;
function shellPath() {
  if (cachedPath) return cachedPath;
  let p = '';
  try {
    // Apps opened from Finder get a bare PATH, so ask the user's shell for the real one.
    const out = execFileSync(process.env.SHELL || '/bin/zsh', ['-lic', 'printf "__DUO__%s__DUO__" "$PATH"'], { timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    p = (out.match(/__DUO__(.*?)__DUO__/s) || [])[1] || '';
  } catch { /* use the defaults below */ }
  const extra = [`${HOME}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  cachedPath = [...new Set([...p.split(':'), ...(process.env.PATH || '').split(':'), ...extra].filter(Boolean))].join(':');
  return cachedPath;
}

const runnable = (f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } };
const onPath = (name) => shellPath().split(':').map((d) => path.join(d, name)).find(runnable);

function findTool(provider) {
  if (provider === 'claude') return process.env.DUO_CLAUDE_BIN || onPath('claude') || null;
  return process.env.DUO_CODEX_BIN || onPath('codex') || [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ].find(runnable) || null;
}

// Drops API keys and other tools' settings so a plan is always used, never a pay-as-you-go key.
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|ELECTRON|AWS_BEARER_TOKEN_BEDROCK)/.test(k)) env[k] = v;
  }
  return { ...env, PATH: shellPath(), ...extra };
}

function accountEnv(account) {
  if (account.system) return cleanEnv();
  return cleanEnv(account.provider !== 'codex' ? { CLAUDE_CONFIG_DIR: account.dir } : { CODEX_HOME: account.dir });
}

const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const link = (from, to) => { if (fs.existsSync(from) && !exists(to)) fs.symlinkSync(from, to); };

// Gives an account its own sign-in folder that shares the user's instructions, skills and history.
function prepareDir(account, { share = true, home = HOME } = {}) {
  if (account.system) return;
  fs.mkdirSync(account.dir, { recursive: true, mode: 0o700 });
  if (!share) return;
  const c = path.join(home, '.claude');
  // Local models have little room, so they get the user's instructions without the skills list.
  if (account.provider === 'local') link(path.join(c, 'CLAUDE.md'), path.join(account.dir, 'CLAUDE.md'));
  else if (account.provider === 'claude') {
    // Shared history is what lets one Claude account resume another's conversation in full.
    fs.mkdirSync(path.join(c, 'projects'), { recursive: true });
    for (const n of ['projects', 'CLAUDE.md', 'skills', 'agents', 'commands']) link(path.join(c, n), path.join(account.dir, n));
  } else {
    const own = path.join(home, '.codex', 'AGENTS.md');
    link(fs.existsSync(own) ? own : path.join(c, 'CLAUDE.md'), path.join(account.dir, 'AGENTS.md'));
    link(path.join(home, '.codex', 'skills'), path.join(account.dir, 'skills'));
  }
}

function userClaudeSettings(home = HOME) {
  const f = path.join(home, '.claude', 'settings.json');
  return fs.existsSync(f) ? f : null;
}

module.exports = { findTool, cleanEnv, accountEnv, prepareDir, userClaudeSettings, shellPath };
