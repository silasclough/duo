'use strict';
// Read-only views of a project folder for the Files and Changes panels.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { cleanEnv } = require('./tools');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__', '.next', 'DerivedData', '.DS_Store', 'Pods', 'target']);
// Settings that keep a project's own git config from running programs.
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false'];
const git = (cwd, args) => new Promise((ok) => {
  execFile('git', [...SAFE, ...args], { cwd, env: { ...cleanEnv(), GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 2e7, timeout: 15000 }, (e, out) => ok(e ? null : out));
});

// Never step outside the project, even through a link.
function inside(root, rel) {
  const real = fs.realpathSync(path.resolve(root, rel));
  if (real !== root && !real.startsWith(`${root}/`)) throw new Error('That file is outside the project.');
  return real;
}
function walk(root, max = 4000) {
  const out = []; const queue = [''];
  while (queue.length && out.length < max) {
    const d = queue.shift();
    let list = [];
    try { list = fs.readdirSync(path.join(root, d), { withFileTypes: true }); } catch { /* unreadable folder */ }
    for (const e of list) {
      if (SKIP.has(e.name) || e.name.startsWith('._')) continue;
      const rel = d ? `${d}/${e.name}` : e.name;
      if (e.isDirectory()) queue.push(rel); else if (e.isFile()) out.push(rel);
    }
  }
  return out.slice(0, max).sort();
}
async function list(root) {
  const out = await git(root, ['ls-files', '-co', '--exclude-standard', '-z']);
  if (out == null) return walk(root);
  return [...new Set(out.split('\0').filter((f) => f && !path.basename(f).startsWith('._')))].slice(0, 8000).sort();
}
function read(root, rel) {
  const f = inside(root, rel);
  const size = fs.statSync(f).size;
  if (size > 600000) return { text: null, why: 'This file is too large to show here.' };
  const buf = fs.readFileSync(f);
  if (buf.subarray(0, 8000).includes(0)) return { text: null, why: 'This file is not text.' };
  return { text: buf.toString('utf8') };
}
// Drops git's header. Only lines above the first change count: a removed "-- note" looks like one too.
function body(diff) {
  const l = diff.split('\n'); const at = l.findIndex((x) => x.startsWith('@@'));
  return (at >= 0 ? l.slice(at) : l.filter((x) => !/^(diff --git|index |--- |\+\+\+ |new file|deleted file)/.test(x))).join('\n').slice(0, 60000);
}
async function changes(root) {
  const status = await git(root, ['status', '--porcelain=v1', '-z', '-uall']);
  if (status == null) return { git: false, files: [] };
  const top = (await git(root, ['rev-parse', '--show-toplevel']) || root).trim();
  const parts = status.split('\0'); const files = [];
  for (let i = 0; i < parts.length && files.length < 200; i += 1) {
    if (!parts[i]) continue;
    const code = parts[i].slice(0, 2); const name = parts[i].slice(3);
    if (/[RC]/.test(code)) i += 1; // the next part is the old name
    if (path.basename(name).startsWith('._')) continue;
    files.push({ path: name, kind: code === '??' || code.includes('A') ? 'new' : code.includes('D') ? 'deleted' : 'changed' });
  }
  const base = await git(root, ['rev-parse', '--verify', '-q', 'HEAD']) ? ['HEAD'] : ['--cached'];
  for (const f of files) {
    const diff = await git(top, ['diff', '--no-ext-diff', '--no-textconv', ...base, '--', f.path]);
    if (diff) f.diff = body(diff);
    else if (f.kind === 'new') { try { const r = read(fs.realpathSync(top), f.path); f.diff = r.text == null ? r.why : r.text.slice(0, 60000).split('\n').map((l) => `+${l}`).join('\n'); } catch { f.diff = ''; } }
  }
  return { git: true, files };
}
module.exports = { list, read, changes, inside };
