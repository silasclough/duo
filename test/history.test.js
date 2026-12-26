'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('fs'); const os = require('os'); const path = require('path');
const history = require('../src/core/claude-history'); const { make } = require('./setup');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'duo-hist-')));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
function sample(root) {
  const work = path.join(root, 'my.site'); fs.mkdirSync(work, { recursive: true }); process.env.DUO_CLAUDE_PROJECTS = path.join(root, 'projects'); const dir = history.slug(work); const at = path.join(root, 'projects', dir); fs.mkdirSync(at, { recursive: true });
  let n = 0; const line = (type, up, message, more = {}) => { n += 1; return JSON.stringify({ parentUuid: up, isSidechain: false, type, message, uuid: `u${n}`, timestamp: new Date(1e12 + n * 1000).toISOString(), cwd: work, entrypoint: 'cli', ...more }); };
  const user = (up, content, more) => line('user', up, { role: 'user', content }, more); const bot = (up, ...content) => line('assistant', up, { role: 'assistant', id: `m${n}`, model: 'claude-opus-5-6', content });
  const l = [JSON.stringify({ type: 'mode', mode: 'normal' }),
    user(null, '<system-reminder>secret note</system-reminder>\nFix the header', { origin: { kind: 'human' } }), // u1
    user('u1', 'an app’s own note', { isMeta: true }), // u2
    bot('u2', { type: 'text', text: 'Abandoned answer' }), // u3, left behind when the user went back
    bot('u2', { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: `${work}/a.css`, old_string: 'a', new_string: 'b' } }), // u4
    bot('u4', { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'false' } }), // u5
    user('u4', [{ type: 'tool_result', tool_use_id: 't1', content: 'edited' }], { toolUseResult: {} }), // u6, not on the main line
    user('u5', [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: [{ type: 'text', text: 'failed' }] }], { toolUseResult: {} }), // u7
    line('attachment', 'u7', undefined, { attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'also the footer', origin: { kind: 'human' } } }), // u8
    line('attachment', 'u8', undefined, { attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'agent done' } }), // u9
    bot('u9', { type: 'text', text: 'Both done' }), // u10
    line('system', null, undefined, { subtype: 'compact_boundary', logicalParentUuid: 'u10' }), // u11
    user('u11', 'summary of everything', { isCompactSummary: true }), // u12
    user('u12', '<command-name>/review</command-name><command-args>now</command-args>'), // u13
    user('u13', [{ type: 'text', text: 'like this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }], { origin: { kind: 'human' } }), // u14
    bot('u14', { type: 'text', text: 'Looks good' }), // u15
    user('u15', 'side work', { isSidechain: true }), 'not json', JSON.stringify({ type: 'custom-title', customTitle: 'Header work' })];
  fs.writeFileSync(path.join(at, 'chat-1.jsonl'), `${l.join('\n')}\n`); fs.writeFileSync(path.join(at, 'agent.jsonl'), [user(null, 'x', { entrypoint: 'sdk-cli' }), bot(null, { type: 'text', text: 'y' })].join('\n')); fs.writeFileSync(path.join(at, 'empty.jsonl'), user(null, 'never answered'));
  const gone = path.join(root, 'projects', '-gone-place'); fs.mkdirSync(gone); fs.writeFileSync(path.join(gone, 'c2.jsonl'), [user(null, 'hi').replaceAll(work, '/gone/place'), bot(null, { type: 'text', text: 'y' }).replaceAll(work, '/gone/place')].join('\n'));
  return { work, dir, file: path.join(at, 'chat-1.jsonl') };
}
test('Claude Code chats are listed with their names, without unanswered ones or ones a program started', () => {
  const root = tmp(); const s = sample(root); const l = history.list(new Map([['chat-1', 'duo-1']]), [s.work]); assert.equal(l.length, 2);
  const p = l.find((x) => x.dir === s.dir); assert.deepEqual([p.name, p.path, p.missing, p.added], ['my.site', s.work, false, true]); assert.deepEqual(p.chats.map((c) => [c.id, c.title, c.duo]), [['chat-1', 'Header work', 'duo-1']]); assert.equal(l.find((x) => x !== p).missing, true);
  fs.rmSync(root, { recursive: true, force: true });
});
test('an imported chat has what was really said and done, on the branch the user stayed on', async () => {
  const root = tmp(); const s = sample(root); const e = await history.read(s.dir, 'chat-1', s.work, path.join(root, 'media'));
  assert.deepEqual(e.map((x) => [x.type, x.text ?? x.title, x.status, x.output].filter((v) => v !== undefined)), [['user', 'Fix the header'], ['tool', 'a.css', 'ok', 'edited'], ['tool', 'false', 'error', 'failed'], ['user', 'also the footer'], ['assistant', 'Both done'], ['notice', 'Older messages were summarized to make room.'], ['user', '/review now'], ['user', 'like this'], ['assistant', 'Looks good']]);
  assert.equal(e[1].diff, '-a\n+b'); assert.deepEqual(e[1].paths, ['a.css']); assert.ok(fs.existsSync(e[7].files[0].path)); assert.equal(e[0].ts, 1e12 + 1000);
  await assert.rejects(async () => history.read('../x', 'chat-1', s.work, root)); await assert.rejects(async () => history.read(s.dir, 'nope', s.work, root)); fs.rmSync(root, { recursive: true, force: true });
});
test('an imported chat carries on from a copy, once, and never writes to the original', async () => {
  const t = await make([['claude', { email: 'a@x', used: 1 }]]); const [a] = t.list;
  try {
    const orig = path.join(a.dir, 'projects', 'orig.jsonl'); fs.writeFileSync(orig, '"hello"\n'); const resumes = () => a.log().filter((x) => x.start && x.argv.includes('--resume')).map((x) => [x.argv[x.argv.indexOf('--resume') + 1], x.argv.includes('--fork-session')]);
    const th = t.store.importThread(t.project.id, { from: 'orig', title: 'Old chat', at: 5, entries: [{ id: 'e', ts: 1, type: 'user', text: 'hello' }] }); assert.equal(th.updatedAt, 5);
    await t.say('go on', [], th); assert.deepEqual(resumes(), [['orig', true]]); assert.equal(a.prompts()[0].prompt, 'go on'); assert.equal(a.prompts()[0].old, 1);
    const { id, copy } = th.legs.claude; assert.notEqual(id, 'orig'); assert.ok(!copy); assert.equal(fs.readFileSync(orig, 'utf8'), '"hello"\n');
    t.engine.closeSession(th.id); await t.say('more', [], th); assert.deepEqual(resumes()[1], [id, false]);
    // when Claude Code no longer has it, Duo's own record is handed over instead
    const lost = t.store.importThread(t.project.id, { from: 'gone', title: 'Lost', at: 5, entries: [{ id: 'e', ts: 1, type: 'user', text: 'the old request' }] }); await t.say('hi', [], lost); assert.match(a.prompts().pop().prompt, /the old request/);
  } finally { t.close(); }
});
