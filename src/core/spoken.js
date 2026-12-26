'use strict';
// Turns written replies into something worth hearing, and spoken answers into decisions.

function clean(t) {
  return t
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|\*|~~)(?=\S)/g, '')
    .replace(/(^|[\s(])(?:~|\.{0,2})?(?:\/?[\w@.-]+\/)+([\w@.-]+\.\w+)/g, '$1$2') // a long path is read as its file name
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
    .replace(/(\S)(\*\*|__|\*|~~)/g, '$1')
    .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu, '')
    .replace(/\s*[→⇒]\s*/g, ' to ').replace(/\s*—\s*/g, ', ')
    .replace(/\s+/g, ' ').trim();
}

// Takes a reply as it streams in and gives back whole sentences. Code blocks and tables are skipped.
class Reader {
  constructor(out) { this.out = out; this.raw = ''; this.at = 0; this.code = false; this.skipped = false; }
  push(t) { this.raw += t; this.read(false); }
  end(full) { if (full != null && full.startsWith(this.raw)) this.raw = full; this.read(true); }
  read(all) {
    for (;;) {
      const rest = this.raw.slice(this.at);
      if (!rest) return;
      const nl = rest.indexOf('\n');
      const line = nl < 0 ? rest : rest.slice(0, nl);
      const start = this.at === 0 || this.raw[this.at - 1] === '\n';
      if (this.code || (start && /^\s*(`|\||$)/.test(line))) {
        if (nl < 0 && !all) return; // wait for the whole line before deciding
        if (/^\s*(```|~~~)/.test(line)) { this.code = !this.code; if (this.code && !this.skipped) { this.skipped = true; this.out('The code is on the screen.'); } } else if (!this.code && line.trim() && !/^\s*\|/.test(line)) this.say(line);
        this.at += nl < 0 ? rest.length : nl + 1;
        continue;
      }
      const stop = line.search(/[.!?…]["')\]*_]*\s/);
      if (stop >= 0) { const n = stop + line.slice(stop).search(/\s/) + 1; if (!/\b(e\.g|i\.e|etc|vs|Mr|Mrs|Dr)\.\s$|^\s*\d+\.\s$/.test(line.slice(0, n))) { this.say(line.slice(0, n)); this.at += n; continue; } }
      if (nl >= 0) { this.say(line); this.at += nl + 1; continue; }
      if (all) { this.say(line); this.at = this.raw.length; }
      return;
    }
  }
  say(t) { const c = clean(t); if (/[\p{L}\p{N}]/u.test(c)) this.out(/[.!?…:,]$/.test(c) ? c : `${c}.`); }
}

const plain = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();
// Only a clear yes counts, because it can let a command run.
const YES = /^(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|allow|allow it|approve|approved|switch|start|please do)( (yes|please|sure|go ahead|do it|that's fine|allow it|thanks|thank you|start))*$/;
const NO = /^(no|nope|nah|don't|do not|deny|stop|cancel|never ?mind|not now|skip it)\b/;
const yesNo = (t) => { const p = plain(t); return YES.test(p) ? 'yes' : NO.test(p) ? 'no' : null; };

const RISKY = /\b(rm|sudo|rmdir|dd|mkfs|shutdown|reboot|kill|killall|pkill|chmod|chown|truncate|drop|delete|reset|clean|force|publish|deploy)\b|--?f(orce)?\b|push|[|;&]|>|\$\(|`/i;
const ORDER = [['first', 'second', 'third', 'fourth'], ['1', '2', '3', '4'], ['one', 'two', 'three', 'four']]; // "the second one" means 2

// What to say for a question, and whether a spoken answer is allowed at all.
function askLine(ask) {
  if (ask.type === 'switch') return { text: `${ask.text} Carry on with ${ask.to}? ${ask.note || ''}`, voice: true };
  if (ask.type === 'plan') return { text: 'The plan is ready on the screen. Shall I start?', voice: true };
  if (ask.type === 'question') {
    const q = ask.questions[0];
    if (ask.questions.length !== 1 || q.secret) return { text: 'I have a few questions for you on the screen.', voice: false };
    const l = q.options.map((o) => clean(o.label));
    return { text: `${clean(q.question)} ${l.length ? `You can say ${l.length > 1 ? `${l.slice(0, -1).join(', ')}, or ${l[l.length - 1]}` : l[0]}.` : ''}`, voice: true };
  }
  const what = String(ask.title || '');
  const command = ['Bash', 'Command'].includes(ask.name);
  if (command && (what.length > 90 || what.includes('\n') || RISKY.test(what))) return { text: 'I need your OK for a command. Please check it on the screen and click to allow it.', voice: false };
  if (command) return { text: `Can I run this command? ${what}`, voice: true };
  if (ask.detail && /^mcp__/.test(ask.name)) return { text: 'I need your OK to use a tool. Please check it on the screen and click to allow it.', voice: false };
  return { text: `Can I use ${ask.name}${what ? ` on ${clean(what).slice(0, 80)}` : ''}?`, voice: true };
}
// Returns the answer to send, or null when it was not clear enough.
function askAnswer(ask, said) {
  if (ask.type === 'question') {
    const q = ask.questions[0]; const p = plain(said);
    if (!p) return null;
    const words = new Set(p.split(' '));
    let hit = q.options.filter((o) => p === plain(o.label) || ` ${p} `.includes(` ${plain(o.label)} `));
    if (hit.length !== 1 && words.size <= 5) { const n = ORDER.map((o) => o.findIndex((w) => words.has(w))).find((i) => i >= 0); if (n >= 0 && q.options[n]) hit = [q.options[n]]; }
    return { decision: 'allow', answers: { [q.id]: [hit.length === 1 ? hit[0].label : said] } };
  }
  const v = yesNo(said);
  if (v === 'yes') return { decision: 'allow' };
  if (v === 'no') return { decision: 'deny', ...(plain(said).split(' ').length > 2 ? { message: said } : {}) };
  return null;
}

module.exports = { Reader, clean, plain, yesNo, askLine, askAnswer };
