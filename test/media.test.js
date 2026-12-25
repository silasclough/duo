'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { Media, imagesOf, save, made } = require('../src/core/media');
const { make, last } = require('./setup');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const folder = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-media-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('pictures from tools are kept by what they are, in both formats', (t) => {
  const d = folder(t); const data = PNG.toString('base64');
  const files = save(d, imagesOf([{ type: 'text', text: 'x' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }, { type: 'image', mimeType: 'image/png', data }, { type: 'image', mimeType: 'image/png', data: Buffer.from('<script>').toString('base64') }]));
  assert.equal(files.length, 2); assert.ok(files.every((f) => f.endsWith('.png') && fs.readFileSync(f).equals(PNG)));
});
test('only real pictures and videos on this Mac are found', (t) => {
  const d = folder(t); fs.writeFileSync(path.join(d, 'a b.png'), PNG); fs.writeFileSync(path.join(d, 'key.txt'), 'secret'); const m = new Media();
  const r = m.look(d, ['a b.png', 'key.txt', 'https://example.test/a.png', 'gone.png', `file://${d}/a%20b.png`]);
  assert.deepEqual(r.map((x) => x && x.kind), ['image', null, null, null, 'image']); assert.equal(r[0].id, r[4].id);
});
test('a command shows only what it made', (t) => {
  const d = folder(t); for (const n of ['new.png', 'old.png', 'my shot.png']) fs.writeFileSync(path.join(d, n), PNG); fs.utimesSync(path.join(d, 'old.png'), 1, 1);
  assert.deepEqual(made(d, 'convert old.png -o=new.png && open "my shot.png" missing.mp4', Date.now()).map((p) => path.basename(p)), ['new.png', 'my shot.png']);
});
test('files are served whole or in pieces, and nothing else is', async (t) => {
  const d = folder(t); fs.writeFileSync(path.join(d, 'v.mp4'), '0123456789'); const m = new Media(); const [v] = m.look(d, ['v.mp4']);
  const get = async (url, range) => { const r = m.serve(new Request(url, { headers: range ? { range } : {} })); return [r.status, await r.text(), r.headers.get('content-range')]; };
  assert.deepEqual(await get(v.url), [200, '0123456789', null]); assert.deepEqual(await get(v.url, 'bytes=2-4'), [206, '234', 'bytes 2-4/10']); assert.deepEqual(await get(v.url, 'bytes=-3'), [206, '789', 'bytes 7-9/10']);
  assert.equal((await get(v.url, 'bytes=50-'))[0], 416); assert.equal((await get('duo-media://file/etc/passwd'))[0], 404);
});
test('a chat keeps the pictures its steps returned', async () => {
  const x = await make([['claude', { email: 'a@example.test' }]]);
  try {
    for (const n of ['index.html', 'app.js']) fs.writeFileSync(path.join(x.project.path, n), 'x'); fs.writeFileSync(path.join(x.project.path, '.src.png'), PNG);
    const e = await x.say('take pictures'); const steps = e.filter((s) => s.type === 'tool'); assert.equal(steps.length, 4); assert.ok(last(e, 'assistant'));
    assert.deepEqual(steps[2].media, [path.join(x.project.path, 'shot.png')]); assert.ok(steps[3].media[0].startsWith(x.engine.mediaDir(x.thread.id)) && fs.readFileSync(steps[3].media[0]).equals(PNG));
    assert.ok(!JSON.stringify(e).includes(PNG.toString('base64')));
  } finally { x.close(); }
});
