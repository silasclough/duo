'use strict';
/* global h, call, duo, svg, toast */
// The "Phone remote" part of the settings page. It keeps itself up to date.
const Remote = (() => {
  let R = null; let tick;
  let box; // made on first use: app.js, which has h() and duo, loads after this
  const ask = async (what, x) => { const r = await call('remote', what, x); if (r) { R = r; draw(); } };
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 2 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const left = () => { const s = Math.max(0, Math.round((R.pairing.until - Date.now()) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  function pairing() {
    const { qr, code } = R.pairing; const clock = h('span', {}, left());
    clearInterval(tick); tick = setInterval(() => { if (!R.pairing || R.pairing.until <= Date.now()) { clearInterval(tick); ask('state'); } else clock.textContent = left(); }, 1000);
    return h('div.pairing', {}, svg('svg', { class: 'code', viewBox: `-4 -4 ${qr.size + 8} ${qr.size + 8}`, role: 'img', 'aria-label': 'Pairing code to scan with your iPhone', 'shape-rendering': 'crispEdges' }, svg('path', { d: qr.d })),
      h('div', {}, h('ol', {}, h('li', {}, 'Turn on Tailscale on your iPhone.'), h('li', {}, 'Open Duo on it and scan this code.')),
        h('p.small.dim', {}, 'Works once, for one phone. Anyone who scans it can control Duo, so keep it to yourself. Time left: ', clock),
        h('div.row', {}, h('button.line', { onclick: async () => { await call('copy', code); toast('Code copied. Paste it in Duo on your iPhone.'); } }, 'Copy code'), h('button.line', { onclick: () => ask('cancel') }, 'Cancel'))));
  }
  function draw() {
    if (!R) { box.replaceChildren(); return; }
    if (!R.pairing) clearInterval(tick);
    box.replaceChildren(h('h2', {}, 'Phone remote'),
      h('div.set', {}, h('span', {}, 'Control Duo from your iPhone', h('div.small.dim', {}, 'Read chats, send messages and answer questions while you are away. Only phones you pair can connect, and only through Tailscale, a free app that links your own devices privately. This Mac has to be awake with Duo open.')),
        h('button', { class: R.on ? 'line' : 'primary', onclick: () => ask(R.on ? 'off' : 'on') }, R.on ? 'Turn off' : 'Turn on')),
      ...(!R.on ? [] : [
        R.problem ? h('div.trouble', { role: 'alert' }, R.problem) : null,
        R.pairing ? pairing() : R.ready ? h('div.set', {}, h('span', {}, 'Pair a phone', h('div.small.dim', {}, 'Shows a code to scan. A paired phone can make assistants run commands on this Mac.')), h('button.line', { onclick: () => ask('pair') }, 'Show code')) : null,
        ...R.devices.map((d) => h('div.set', {}, h('span', {}, d.name, h('div.small.dim', {}, d.online ? 'Connected now' : d.seenAt ? `Last connected ${ago(d.seenAt)}` : 'Paired, not connected yet')), h('button.line', { onclick: () => ask('remove', d.id), 'aria-label': `Remove ${d.name}` }, 'Remove'))),
      ].filter(Boolean)));
  }
  return { section() {
    if (!box) { box = h('div.phone'); duo.on((m) => { if (m.type === 'remote' && box.isConnected) ask('state'); }); }
    ask('state'); return box;
  } };
})();
