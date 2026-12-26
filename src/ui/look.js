'use strict';
/* global $, h, call, S, show, toast, usualModel, Remote */
// The settings page, and everything about how Duo looks: theme, colours, fonts and text size.
const Look = (() => {
  const THEMES = [['duo', 'Duo', 'The page takes the color of whoever is answering'], ['paper', 'Warm paper', 'Soft, warm and quiet'], ['grey', 'Plain grey', 'Neutral, with little color'], ['terminal', 'Terminal', 'Fixed-width text on a near-black page'], ['night', 'Midnight', 'Deep blue'], ['contrast', 'High contrast', 'Pure black or white'], ['own', 'Your own color', 'Pick any background']];
  const SIZES = { small: 13.5, normal: 15, large: 17, huge: 19.5 };
  const BUILT = { system: '-apple-system, sans-serif', serif: 'ui-serif, "New York", Georgia, serif', round: 'ui-rounded, -apple-system, sans-serif' };
  let fonts = null; let speech = { list: [], now: '' }; let mics = { default: '', list: [] }; let setup = null; let last = '';
  // A font name comes from a list, but it still goes into CSS, so nothing that could end the name gets through.
  const quote = (f) => `"${String(f).replace(/["\\;{}<>\n]/g, '')}"`;
  const light = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  function apply() {
    const l = S.settings.look; const key = JSON.stringify(l); if (key === last) return; last = key;
    const e = document.documentElement; const set = (k, v) => (v ? e.style.setProperty(k, v) : e.style.removeProperty(k)); const own = l.theme === 'own' && /^#[\da-f]{6}$/i.test(l.background);
    e.dataset.theme = l.theme; set('--sans', l.font && (BUILT[l.font] || `${quote(l.font)}, -apple-system, sans-serif`)); set('--mono', l.code && `${quote(l.code)}, ui-monospace, Menlo, monospace`); set('--read', `${SIZES[l.size] || 15}px`);
    set('--page', own && l.background); set('color-scheme', own && (light(l.background) > 0.179 ? 'light' : 'dark')); // whichever text colour reads better on it
  }
  const change = (x) => call('setSettings', { look: x });
  const pick = (opts, v, save, label) => h('select', { 'aria-label': label, onchange: (e) => save(e.target.value) }, opts.map(([o, n]) => (Array.isArray(n) ? h('optgroup', { label: o }, n.map(([a, b]) => h('option', { value: a, selected: a === v }, b))) : h('option', { value: o, selected: o === v }, n))));
  const row = (n, d, c) => h(c && c.tagName !== 'BUTTON' ? 'label.set' : 'div.set', {}, h('span', {}, n, h('div.small.dim', {}, d)), c);
  const onOff = (k, label) => pick([['on', 'On'], ['off', 'Off']], S.settings[k] === false ? 'off' : 'on', (x) => call('setSettings', { [k]: x === 'on' }), label);
  async function load() { const [f, s, m, v] = await Promise.all([fonts || call('fonts'), call('setup'), call('microphones'), call('speechModels')]); speech = v || speech; fonts = f || []; setup = s; mics = m || mics; if ($('.page.settings')) { const a = document.activeElement; if (!a || !a.matches('.page select, .page input')) show('settings'); } }
  function page() {
    const l = S.settings.look; if (!fonts || !page.at || Date.now() - page.at > 5000) { page.at = Date.now(); load(); }
    const all = (fonts || []).map((f) => [f, f]); const has = (v, list) => (v && !BUILT[v] && !list.some(([f]) => f === v) ? [[v, v]] : []); const mono = all.filter(([f]) => /mono|code|courier|console|menlo|monaco|andale/i.test(f));
    return [h('header', {}, h('b.grow', {}, 'Settings'), h('button', { onclick: () => show('chat') }, 'Back to chat')), h('div.page.settings', {}, h('div.col', {},
      h('h2', {}, 'Look'), h('div.themes', { role: 'radiogroup', 'aria-label': 'Theme' }, THEMES.map(([id, name, note]) => h('button.theme', { role: 'radio', 'aria-checked': String(l.theme === id), title: note, onclick: () => change({ theme: id }) }, h('i.swatch', { 'data-swatch': id, style: id === 'own' ? `--page:${/^#[\da-f]{6}$/i.test(l.background) ? l.background : '#20242c'};color:${/^#[\da-f]{6}$/i.test(l.background) && light(l.background) > 0.179 ? '#1d1c1a' : '#f1ede6'}` : '' }, h('i')), h('span', {}, name)))),
      l.theme === 'own' ? row('Background', 'Text turns light or dark to stay readable.', h('input', { type: 'color', value: l.background, 'aria-label': 'Background color', onchange: (e) => change({ background: e.target.value }) })) : null,
      row('Light or dark', l.theme === 'own' ? 'Your own color decides this by itself.' : 'Follow the Mac, or always use one.', pick([['system', 'Same as this Mac'], ['light', 'Light'], ['dark', 'Dark']], l.mode, (mode) => change({ mode }), 'Light or dark')),
      row('Font', 'For everything except code.', pick([['', 'The theme’s own'], ['system', 'System'], ['serif', 'Serif'], ['round', 'Rounded'], ['On this Mac', [...has(l.font, all), ...all]]], l.font, (font) => change({ font }), 'Font')),
      row('Code font', 'For code, commands and file names.', pick([['', 'The theme’s own'], ...has(l.code, mono), ...mono], l.code, (code) => change({ code }), 'Code font')),
      row('Text size', 'For the conversation. ⌘+ and ⌘− make the whole window larger or smaller.', pick([['small', 'Small'], ['normal', 'Normal'], ['large', 'Large'], ['huge', 'Extra large']], l.size, (size) => change({ size }), 'Text size')),
      h('h2', {}, 'Your instructions'), h('p.small.dim', {}, 'Duo reads the same files as your other apps, never a copy, so a change you make in either place counts in both.'),
      setup ? [setup.files.length ? setup.files.map((f) => row(f.path.replace(/^\/Users\/[^/]+/, '~'), `Read by: ${f.who}. Last changed ${new Date(f.changed).toLocaleDateString([], { day: 'numeric', month: 'long' })}.`, h('button.line', { onclick: () => call('openSetup', f.path) }, 'Open'))) : h('p', {}, 'None yet. If you write rules for Claude Code or Codex, in a file called CLAUDE.md or AGENTS.md, Duo follows them too.'),
        setup.memory.length ? row('Project notes Claude Code saved', `ChatGPT and local models get them too. Found for ${setup.memory.slice(0, 4).join(', ')}${setup.memory.length > 4 ? ` and ${setup.memory.length - 4} more` : ''}.`) : null] : h('p.dim', {}, 'Looking…'),
      row('Share them with every account', 'Off also stops new accounts from getting your skills and history.', onOff('shareSetup', 'Share instructions')),
      h('h2', {}, 'Models'), usualModel('claude'), usualModel('codex'),
      h('h2', {}, 'Projects and chats'), row('Order of projects', 'In the Projects tab.', pick([['recent', 'Recently used first'], ['added', 'Recently added first']], S.settings.projectOrder, (projectOrder) => call('setSettings', { projectOrder }), 'Order of projects')),
      row('Keep up with Claude Code', 'Chats you start or continue there appear here by themselves. An imported chat you continue in Duo becomes separate from the original. To go on with a Duo chat in the Claude app, use “Claude app” at the top of the chat.', onOff('follow', 'Keep up with Claude Code')),
      h('h2', {}, 'Browser'), row('Let assistants use Duo’s browser', 'They can open, click and type in web pages without asking you each time. It has its own sign-ins, separate from your usual browser. You type passwords yourself.', onOff('browser', 'Assistants use the browser')), row('Sign-ins and history', 'Closes its pages and signs it out everywhere.', h('button.line', { onclick: async () => { if (await call('clearBrowser')) toast('Browser cleared'); } }, 'Clear…')),
      S.tools.simulator ? [h('h2', {}, 'iOS Simulator'), row('Let assistants use iOS simulators', 'They can start one, open your app and tap and type in it without asking you each time. Duo turns off the ones it started when you quit.', onOff('simulator', 'Assistants use simulators'))] : null,
      h('h2', {}, 'Local models'), row('Search the web', 'Sends the search words to Exa, a free search service. Claude and ChatGPT use their own search.', onOff('webSearch', 'Web search for local models')),
      h('h2', {}, 'Dictation'), row('Microphone', 'You can also right-click the microphone button in a chat.', pick([['', `Same as this Mac${mics.default ? ` (${mics.default})` : ''}`], ...mics.list.map((x) => [x.id, x.name]), ...(S.settings.mic && !mics.list.some((x) => x.id === S.settings.mic.id) ? [[S.settings.mic.id, `${S.settings.mic.name} (not connected)`]] : [])], S.settings.mic ? S.settings.mic.id : '', (id) => call('setSettings', { mic: mics.list.find((x) => x.id === id) || null }), 'Microphone')),
      speech.list.length > 1 ? row('Model', 'Corrects your words when you stop. Whisper knows the names of your projects and models; Parakeet is quicker. Voice mode always uses Parakeet.', pick(speech.list, speech.now, async (id) => { await call('setSettings', { speech: id }); speech.now = id; }, 'Dictation model')) : null,
      h('h2', {}, 'Sounds'), row('Play sounds', 'When Duo opens, when a reply is finished or fails, and when dictation starts and stops.', onOff('sounds', 'Play sounds')), row('Opening animation', 'A short animation while Duo starts. Click it to skip.', onOff('opening', 'Opening animation')), Remote.section()))];
  }
  return { apply, page };
})();
