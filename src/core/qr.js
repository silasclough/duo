'use strict';
// Draws a QR code (byte mode, medium error correction, versions 1 to 15), so pairing needs no package.
// Returns { size, dark(x, y) }.
const EC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24]; // check bytes per block
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];

const mul = (a, b) => { let z = 0; for (let i = 7; i >= 0; i -= 1) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((b >>> i) & 1) * a; } return z; };
function divisor(n) {
  const r = new Array(n).fill(0); r[n - 1] = 1; let root = 1;
  for (let i = 0; i < n; i += 1) { for (let j = 0; j < n; j += 1) { r[j] = mul(r[j], root); if (j + 1 < n) r[j] ^= r[j + 1]; } root = mul(root, 2); }
  return r;
}
function remainder(data, div) {
  const r = div.map(() => 0);
  for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= mul(c, f); }); }
  return r;
}
// How many modules are left for data once the fixed patterns are in.
function room(v) {
  let n = (16 * v + 128) * v + 64;
  if (v >= 2) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v >= 7) n -= 36; }
  return n;
}
const dataBytes = (v) => Math.floor(room(v) / 8) - EC[v - 1] * BLOCKS[v - 1];

function qr(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  let v = 1; while (v <= 15 && 4 + (v < 10 ? 8 : 16) + bytes.length * 8 > dataBytes(v) * 8) v += 1;
  if (v > 15) throw new Error('Too long for a QR code.');
  const bits = []; const put = (x, n) => { for (let i = n - 1; i >= 0; i -= 1) bits.push((x >>> i) & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
  const cap = dataBytes(v) * 8; put(0, Math.min(4, cap - bits.length)); put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // Split into blocks, add check bytes, interleave.
  const count = BLOCKS[v - 1]; const ec = EC[v - 1]; const raw = Math.floor(room(v) / 8); const short = count - (raw % count); const len = Math.floor(raw / count);
  const div = divisor(ec); const blocks = []; let k = 0;
  for (let i = 0; i < count; i += 1) { const d = data.slice(k, k += len - ec + (i < short ? 0 : 1)); const e = remainder(d, div); if (i < short) d.push(null); blocks.push([...d, ...e]); }
  const all = []; for (let i = 0; i < blocks[0].length; i += 1) for (const b of blocks) if (b[i] != null) all.push(b[i]);

  const size = v * 4 + 17; const grid = () => Array.from({ length: size }, () => new Array(size).fill(false));
  const m = grid(); const fixed = grid();
  const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = !!on; fixed[y][x] = true; } };
  for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  if (v > 1) {
    const n = Math.floor(v / 7) + 2; const step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2; const at = [6]; for (let p = size - 7; at.length < n; p -= step) at.splice(1, 0, p);
    at.forEach((x, i) => at.forEach((y, j) => { if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) return; for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  }
  if (v >= 7) { let r = v; for (let i = 0; i < 12; i += 1) r = (r << 1) ^ ((r >>> 11) * 0x1f25); const b = (v << 12) | r; for (let i = 0; i < 18; i += 1) { const a = size - 11 + (i % 3); const c = Math.floor(i / 3); set(a, c, (b >>> i) & 1); set(c, a, (b >>> i) & 1); } }
  const format = (mask) => {
    let r = mask; for (let i = 0; i < 10; i += 1) r = (r << 1) ^ ((r >>> 9) * 0x537); const b = ((mask << 10) | r) ^ 0x5412; const bit = (i) => (b >>> i) & 1; // medium = 00
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i)); set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8)); for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i)); for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i)); set(8, size - 8, true);
  };
  format(0);
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i += 1) for (let j = 0; j < 2; j += 1) { const x = right - j; const y = ((right + 1) & 2) === 0 ? size - 1 - i : i; if (!fixed[y][x] && n < all.length * 8) { m[y][x] = !!((all[n >>> 3] >>> (7 - (n & 7))) & 1); n += 1; } }
  }
  const MASK = [(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3), (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2];
  const flip = (k2) => { for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (!fixed[y][x] && MASK[k2](x, y) === 0) m[y][x] = !m[y][x]; };
  // The mask with the fewest long runs, solid squares and false corner marks reads best.
  const cost = () => {
    let c = 0; let on = 0; const lines = [...m, ...m.map((_, x) => m.map((row) => row[x]))];
    for (const l of lines) { const s = l.map((b) => (b ? '1' : '0')).join(''); for (const r of s.match(/0{5,}|1{5,}/g) || []) c += r.length - 2; for (const p of ['10111010000', '00001011101']) for (let i = s.indexOf(p); i >= 0; i = s.indexOf(p, i + 1)) c += 40; }
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) { if (m[y][x]) on += 1; if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) c += 3; }
    return c + Math.floor(Math.abs((on * 20) / (size * size) - 10)) * 10;
  };
  let best = 0; let low = Infinity;
  for (let i = 0; i < 8; i += 1) { format(i); flip(i); const c = cost(); if (c < low) { low = c; best = i; } flip(i); }
  format(best); flip(best);
  return { size, dark: (x, y) => m[y][x] };
}
// One path that fills every dark square, for an SVG of size x size units.
qr.path = (text) => { const q = qr(text); let d = ''; for (let y = 0; y < q.size; y += 1) for (let x = 0; x < q.size; x += 1) if (q.dark(x, y)) d += `M${x} ${y}h1v1h-1z`; return { size: q.size, d }; };
module.exports = { qr };
