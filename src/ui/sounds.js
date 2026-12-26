'use strict';
/* global S */
// Short sounds. A reply finished and a reply that failed are files in sounds/ (so is Duo opening, see splash.js); the microphone going on and off is made here.
const Sounds = (() => {
  // Each note: [when it starts, pitch, how long it rings], in seconds and hertz.
  const TUNES = { on: [[0, 523.3, 0.13], [0.07, 784, 0.2]], off: [[0, 784, 0.13], [0.07, 523.3, 0.2]] };
  const FILES = ['done', 'error'];
  function score(ctx, name) {
    let last;
    for (const [at, pitch, long] of TUNES[name]) {
      for (const [times, loud] of [[1, 0.11], [2, 0.022]]) { // the second, an octave up, gives it a little shine
        const o = ctx.createOscillator(); const g = ctx.createGain(); const t = ctx.currentTime + 0.02 + at;
        o.frequency.value = pitch * times; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + long);
        o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + long); last = o;
      }
    }
    return last;
  }
  const played = [];
  function play(name) {
    if (!S || S.settings.sounds === false) return;
    played.push(name); if (played.length > 20) played.shift();
    if (FILES.includes(name)) { new Audio(`sounds/${name}.mp3`).play().catch(() => { /* no sound output */ }); return; }
    try { const ctx = new AudioContext(); score(ctx, name).onended = () => ctx.close(); } catch { /* no sound output */ }
  }
  return { play, score, played };
})();
