'use strict';
// Pictures and videos shown inside chats: finds them, keeps copies of ones a tool returned, and
// hands them to the window through private addresses. Only files Duo has looked up can be loaded.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const EXT = Object.keys(TYPES).join('|');
const typeOf = (p) => TYPES[path.extname(p).slice(1).toLowerCase()];

// Pictures inside a tool's answer, in Claude's format or the MCP one.
function imagesOf(content) {
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b && b.type === 'image').map((b) => (b.source ? { mime: b.source.media_type, data: b.source.data } : { mime: b.mimeType, data: b.data })).filter((i) => typeof i.data === 'string' && i.data);
}
const SIGNS = [['png', /^\x89PNG/], ['jpg', /^\xff\xd8\xff/], ['gif', /^GIF8/], ['webp', /^RIFF[\s\S]{4}WEBP/]];
function save(dir, images) {
  const out = [];
  for (const i of images) {
    const buf = Buffer.from(i.data, 'base64');
    // Go by what the file really is, not by its label.
    const kind = SIGNS.find(([, re]) => re.test(buf.subarray(0, 12).toString('latin1')));
    if (!kind) continue;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32)}.${kind[0]}`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, buf, { mode: 0o600 }); // named after what is in it, so reading a chat again adds nothing
    out.push(file);
  }
  return out;
}

function resolve(root, ref) {
  let p = String(ref);
  if (/^file:\/\//i.test(p)) { try { p = decodeURIComponent(new URL(p).pathname); } catch { return null; } } else if (/^[a-z][a-z\d+.-]*:/i.test(p)) return null; // never fetch from the web
  if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
  p = path.resolve(root, p);
  if (!typeOf(p)) return null;
  try { const s = fs.statSync(p); return s.isFile() && s.size ? { path: p, size: s.size, at: s.mtimeMs } : null; } catch { return null; }
}
// Pictures and videos a command has just written, going by the names in the command.
function made(root, command, since) {
  const names = [...String(command).matchAll(new RegExp(`"([^"\\n]+\\.(?:${EXT}))"|'([^'\\n]+\\.(?:${EXT}))'|((?:\\\\ |[^\\s"'\`;|&<>()=])+\\.(?:${EXT}))(?![\\w.])`, 'gi'))].map((m) => m[1] || m[2] || m[3].replace(/\\ /g, ' '));
  const found = [...new Set(names)].map((n) => resolve(root, n)).filter((f) => f && f.at >= since - 1000);
  return [...new Set(found.map((f) => f.path))].slice(0, 12);
}

class Media {
  constructor() { this.byToken = new Map(); this.byPath = new Map(); }
  look(root, refs) {
    return refs.slice(0, 40).map((ref) => {
      const f = resolve(root, ref);
      if (!f) return null;
      if (!this.byPath.has(f.path)) { const t = crypto.randomUUID(); this.byPath.set(f.path, t); this.byToken.set(t, f.path); }
      const id = this.byPath.get(f.path);
      return { id, path: f.path, name: path.basename(f.path), kind: typeOf(f.path).split('/')[0], url: `duo-media://file/${id}?v=${Math.round(f.at)}` };
    });
  }
  path(id) { return this.byToken.get(id) || null; }
  // Answers the window. Videos ask for pieces, so they can start at once and be skipped through.
  serve(request) {
    const file = this.path(new URL(request.url).pathname.slice(1));
    let size;
    try { size = fs.statSync(file).size; } catch { return new Response('', { status: 404 }); }
    const headers = { 'content-type': typeOf(file), 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    let start = 0; let end = size - 1; let status = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else start = Math.max(0, size - Number(m[2]));
      if (start > end) return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } });
      status = 206; headers['content-range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['content-length'] = String(end - start + 1);
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
  }
}

module.exports = { Media, imagesOf, save, made, resolve };
