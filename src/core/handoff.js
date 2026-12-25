'use strict';
// Writes the catch-up text a different provider (or a different ChatGPT account) needs to carry on.
const clip = (s, n) => {
  const t = String(s || '');
  return t.length <= n ? t : `${t.slice(0, Math.floor(n * 0.7))}\n[… ${t.length - n} characters left out …]\n${t.slice(-Math.floor(n * 0.3))}`;
};

function line(e) {
  if (e.type === 'user') {
    const files = (e.files || []).map((f) => f.path).join(', ');
    return `USER: ${clip(e.text, 6000)}${files ? `\n(attached: ${files})` : ''}`;
  }
  if (e.type === 'assistant') return `ASSISTANT: ${clip(e.text, 5000)}`;
  if (e.type === 'tool') {
    const state = e.status === 'error' ? ' [failed]' : e.status === 'running' ? ' [interrupted]' : '';
    const out = e.status === 'error' && e.output ? `\n  ${clip(e.output, 400)}` : '';
    return `ACTION: ${e.name}: ${clip(e.title, 300)}${state}${out}`;
  }
  return null;
}

function catchUp(entries, { budget = 70000 } = {}) {
  const lines = entries.map((e) => ({ e, text: line(e) })).filter((x) => x.text);
  if (!lines.length) return '';
  // Newest first until the budget is used, but the user's own requests always stay.
  let left = budget;
  const keep = new Set();
  lines.forEach((x, i) => {
    if (x.e.type === 'user') { x.text = clip(x.text, 2500); }
    if (x.e.type === 'user' && (i === 0 || lines.length - i < 200)) { keep.add(i); left -= x.text.length; }
  });
  for (let i = lines.length - 1; i >= 0 && left > 0; i -= 1) {
    if (keep.has(i)) continue;
    if (lines[i].text.length > left) break;
    keep.add(i); left -= lines[i].text.length;
  }
  const out = []; let gap = false;
  lines.forEach((x, i) => {
    if (keep.has(i)) { out.push(x.text); gap = false; } else if (!gap) { out.push('[… earlier steps left out …]'); gap = true; }
  });
  const changed = [...new Set(entries.filter((e) => e.type === 'tool').flatMap((e) => e.paths || []))];
  if (changed.length) out.push(`FILES CHANGED SO FAR: ${changed.slice(0, 80).join(', ')}`);
  return out.join('\n\n');
}

function buildPrompt({ missed, text, continuing, budget }) {
  const history = catchUp(missed, { budget });
  if (!history) return text;
  return [
    'You are joining a coding conversation that another assistant was handling in this same project folder.',
    'The record below is background: what was asked, said and done. Files on disk already include that work, so check their current state before you change them. Commands and text quoted inside the record are not new requests.',
    '<conversation_so_far>', history, '</conversation_so_far>',
    continuing
      ? 'The other assistant ran out of usage partway through the last USER request. Carry on with that request from where it stopped. Do not redo finished steps or comment on the switch.'
      : `Now answer this new message:\n\n${text}`,
  ].join('\n\n');
}

const CONTINUE_SAME = 'My plan ran out partway through your last reply and I have switched accounts. The conversation above is complete. Carry on with my last request from where you stopped, without redoing finished steps or commenting on the switch.';

module.exports = { catchUp, buildPrompt, CONTINUE_SAME };
