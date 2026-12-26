'use strict';
/* global S */
// Short, soft sounds: a reply is finished, the microphone is on, the microphone is off. Made here, so there are no files.
const Sounds = (() => {
  // Each note: [when it starts, pitch, how long it rings], in seconds and hertz.
  const TUNES = { done: [[0, 659.3, 0.5], [0.11, 987.8, 0.7]], on: [[0, 523.3, 0.13], [0.07, 784, 0.2]], off: [[0, 784, 0.13], [0.07, 523.3, 0.2]] };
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
    try { const ctx = new AudioContext(); score(ctx, name).onended = () => ctx.close(); } catch { /* no sound output */ }
  }
  return { play, score, played };
})();
