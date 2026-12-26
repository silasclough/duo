'use strict';
// The opening animation. The icon's two discs fly in, meet on the sound's hit and open the card, swing round each other
// into the logo, and the lens between them opens into the app. Every frame is worked out from the time alone.
// The page has no access to the app: it reports through its title ("open": show the main window, "done": finished).
const Splash = (() => {
  const W = 760; const H = 480; const CARD = [440, 260, 34]; // the card's width, height and corner
  const R = 62; const REST = R * 102 / 190; // the discs, spaced as in the icon
  const LEAD = 0.16; const HIT = LEAD + 0.21; const BELL = LEAD + 0.99; const END = 1.8; // seconds; the sound starts at LEAD, its hit and bell follow
  const GROW = 0.36; const FADE = 0.2;
  const CORAL = '#dd8560'; const TEAL = '#3fb596'; const CREAM = [234, 224, 199]; const DARK = '#23211e';
  const part = (t, from, long) => Math.min(1, Math.max(0, (t - from) / long));
  const out = (p) => 1 - (1 - p) ** 3; const both = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2);
  const back = (p) => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2; // goes a little too far, then returns
  const mix = (a, b, p) => a + (b - a) * p;
  const rgb = (a, b, p, alpha = 1) => `rgba(${a.map((x, i) => Math.round(mix(x, b[i], p))).join()},${alpha})`;

  // Where the discs are: the angle of the pair, half the distance between them, and how stretched they are along it.
  function pose(t) {
    if (t < HIT) { const p = part(t, 0, HIT); return { turn: mix(-0.75, 0, p), gap: 285 * (1 - p ** 2.1), long: (1 + 0.55 * p) * out(part(p, 0, 0.6)), thin: (1 - 0.22 * p) * out(part(p, 0, 0.6)) }; }
    const u = t - HIT; const wait = part(t, END, 0.6) * 0.07 * Math.sin((t - END) * 4); // breathes if the app is still loading
    const squash = Math.exp(-9 * u) * Math.cos(20 * u);
    return { turn: -Math.PI * 1.15 * (1 - out(part(u, 0, 0.78))), gap: REST * (1 - Math.exp(-5.5 * u) * Math.cos(10.5 * u) + wait), long: 1 - 0.3 * squash, thin: 1 + 0.22 * squash };
  }
  function disc(c, at, side, size = 1) {
    const p = new Path2D(); p.ellipse(at.x + Math.cos(at.turn) * at.gap * side, at.y + Math.sin(at.turn) * at.gap * side, R * at.long * size, R * at.thin * size, at.turn, 0, 7); return p;
  }
  // The lens of the finished logo, on its own, at any size.
  function lens(x, y, size) {
    const a = Math.acos(REST / R); const p = new Path2D();
    p.arc(x - REST * size, y, R * size, -a, a); p.arc(x + REST * size, y, R * size, Math.PI - a, Math.PI + a); p.closePath(); return p;
  }
  // `exit` is when the lens starts to open (null: not yet), `ground` the app's background, `calm` for people who asked for less motion.
  function draw(c, t, { exit = null, ground = [25, 24, 23], calm = false } = {}) {
    c.save(); c.clearRect(0, 0, W, H); c.translate(W / 2, H / 2);
    const gone = exit === null ? 0 : t - exit; const fade = part(gone, GROW, FADE);
    if (calm) { c.globalAlpha = out(part(t, 0, 0.25)) * (1 - part(gone, 0, GROW)); t = END; } else c.globalAlpha = 1 - fade;
    const u = t - HIT; const at = pose(t); const aside = both(part(t, BELL - 0.2, 0.36)); at.x = -94 * aside; at.y = 0;

    const card = new Path2D();
    if (u >= 0) { // the card, thrown open by the hit
      const s = back(part(u, 0, 0.42)) * (calm ? 1 : 1 + 0.05 * out(fade)); const w = CARD[0] * s; const h = CARD[1] * Math.min(s, mix(s, 1, 0.3));
      card.roundRect(-w / 2, -h / 2, w, h, mix(h / 2, CARD[2], out(part(u, 0.05, 0.4))));
      c.save(); c.shadowColor = 'rgba(0,0,0,.38)'; c.shadowBlur = 44 * devicePixelRatio; c.shadowOffsetY = 14 * devicePixelRatio; c.fillStyle = gone > GROW && !calm ? rgb(ground, ground, 0) : DARK; c.fill(card); c.restore();
      if (gone > GROW && !calm) { c.restore(); return; }
      c.save(); c.clip(card);
      const heat = 0.16 + 0.84 * Math.exp(-4.5 * u); // light round the discs, as in an eclipse
      for (const [side, colour] of [[-1, '221,133,96'], [1, '63,181,150']]) {
        const x = at.x + Math.cos(at.turn) * side * (at.gap + 30); const y = Math.sin(at.turn) * side * (at.gap + 30); const g = c.createRadialGradient(x, y, R * 0.6, x, y, R * (2.2 + 1.6 * heat));
        g.addColorStop(0, `rgba(${colour},${0.5 * heat})`); g.addColorStop(1, `rgba(${colour},0)`); c.fillStyle = g; c.fillRect(-W / 2, -H / 2, W, H);
        const p = part(u, side > 0 ? 0.05 : 0, 0.6); if (p < 1) { c.beginPath(); c.arc(0, 0, R + 230 * out(p), 0, 7); c.lineWidth = 9 * (1 - p); c.strokeStyle = `rgba(${colour},${0.75 * (1 - p)})`; c.stroke(); }
      }
      c.restore(); if (u > 0.3) c.clip(card); // the discs burst out of the small card at first
    }
    if (aside > 0) { // the name slides out from behind the discs
      c.save(); c.beginPath(); c.rect(at.x + REST, -H / 2, W, H); c.clip(); c.font = '700 88px "Avenir Next", Avenir, sans-serif'; c.textBaseline = 'alphabetic'; let x = 22;
      [...'Duo'].forEach((l, i) => { const p = out(part(t, BELL - 0.12 + i * 0.05, 0.34)); c.fillStyle = `rgba(241,237,230,${p})`; c.fillText(l, x - 90 * (1 - p), 31); x += c.measureText(l).width - 1; }); c.restore();
    }
    if (t < HIT) for (let k = 9; k > 0; k -= 1) { const then = t - k * 0.011; if (then > 0) { const p = { ...pose(then), x: 0, y: 0 }; c.save(); c.globalAlpha *= 0.13 * (1 - k / 10); c.fillStyle = CORAL; c.fill(disc(c, p, -1, 1 - k * 0.05)); c.fillStyle = TEAL; c.fill(disc(c, p, 1, 1 - k * 0.05)); c.restore(); } }
    const left = disc(c, at, -1); const right = disc(c, at, 1); c.fillStyle = CORAL; c.fill(left); c.fillStyle = TEAL; c.fill(right);
    const shine = Math.max(u >= 0 ? Math.exp(-7 * u) : 0, t >= BELL ? Math.exp(-5 * (t - BELL)) : 0); // white-hot on the hit, and again on the bell
    c.save(); c.clip(left); c.fillStyle = rgb(CREAM, [255, 255, 255], calm ? 0 : shine); c.fill(right); c.restore();
    if (t >= BELL && !calm) for (const late of [0, 0.09]) { const p = part(t, BELL + late, 0.55); if (p > 0 && p < 1) { c.lineWidth = 2.5 * (1 - p); c.strokeStyle = rgb(CREAM, CREAM, 0, 0.7 * (1 - p)); c.stroke(lens(at.x, 0, 1 + 1.5 * out(p))); } }
    if (gone > 0 && !calm) { const p = part(gone, 0, GROW); const x = mix(at.x, 0, both(p)); c.fillStyle = rgb(CREAM, CREAM, 0); c.fill(lens(x, 0, 1 + 26 * p ** 2.4)); const q = part(p, 0.22, 0.78); c.fillStyle = rgb(ground, ground, 0); if (q > 0) c.fill(lens(x, 0, 15 * q ** 2)); } // light first, then the app's own ground
    c.restore();
  }
  function run() {
    const el = document.querySelector('canvas'); el.width = W * devicePixelRatio; el.height = H * devicePixelRatio; const c = el.getContext('2d'); c.scale(devicePixelRatio, devicePixelRatio);
    const query = new URLSearchParams(location.search); const calm = matchMedia('(prefers-reduced-motion: reduce)').matches; const ground = matchMedia('(prefers-color-scheme: dark)').matches ? [25, 24, 23] : [233, 236, 233];
    const sound = query.has('quiet') ? null : new Audio('sounds/open.mp3'); let heard = !sound; const over = () => { heard = true; }; if (sound) { sound.preload = 'auto'; sound.onended = over; sound.onerror = over; }
    let ready = false; let skip = false; let start = 0; let exit = null; let played = false;
    window.ready = () => { ready = true; }; addEventListener('click', () => { skip = true; });
    const frame = (now) => {
      start = start || now; const t = (now - start) / 1000;
      if (sound && !played && t >= LEAD) { played = true; sound.play().catch(over); }
      if (exit === null && ready && (t >= (calm ? 1 : END) || (skip && t > HIT + 0.3))) exit = t;
      draw(c, t, { exit, ground, calm });
      if (exit !== null && t > exit + GROW - 0.02 && document.title === 'Duo') document.title = 'open';
      if (exit === null || t < exit + GROW + FADE) requestAnimationFrame(frame); else { const end = () => { if (heard || t > 20) document.title = 'done'; else setTimeout(end, 100); }; end(); } // the sound rings on after the picture
    };
    const go = () => { if (!start) requestAnimationFrame(frame); go.done = true; };
    if (sound && sound.readyState < 4) { sound.oncanplaythrough = () => { if (!go.done) go(); }; setTimeout(() => { if (!go.done) go(); }, 250); } else go();
  }
  return { draw, run, W, H };
})();
if (!new URLSearchParams(location.search).has('still')) Splash.run();
