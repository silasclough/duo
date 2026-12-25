'use strict';
// One shape for both providers: { plan, fetchedAt, windows: [{key,label,used,resetsAt,scope}] }
// used is 0-100, resetsAt is ms, scope is a model family when the limit covers only that family.

const toMs = (v) => {
  if (v == null) return null;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

function fromClaude(r) {
  const out = { plan: r.subscription_type || null, fetchedAt: Date.now(), windows: [], known: false };
  const l = r.rate_limits;
  if (!r.rate_limits_available || !l) return out;
  const add = (key, label, w, scope) => {
    if (w && w.utilization != null) {
      out.windows.push({ key, label, used: w.utilization, resetsAt: toMs(w.resets_at), scope: scope || null });
    }
  };
  add('five_hour', '5-hour', l.five_hour);
  add('weekly', 'Weekly', l.seven_day);
  add('weekly_opus', 'Weekly · Opus', l.seven_day_opus, 'opus');
  add('weekly_sonnet', 'Weekly · Sonnet', l.seven_day_sonnet, 'sonnet');
  for (const m of l.model_scoped || []) {
    const s = String(m.display_name).toLowerCase();
    add(`weekly_${s}`, `Weekly · ${m.display_name}`, m, s);
  }
  out.known = out.windows.length > 0;
  return out;
}

// Live numbers that arrive with each Claude reply (fractions, not percentages).
function mergeClaudeLive(snap, info) {
  const u = info.unifiedWindows;
  if (!u) return snap;
  const next = { plan: null, ...snap, windows: [...((snap && snap.windows) || [])], fetchedAt: Date.now(), known: true };
  for (const [src, key, label] of [['five_hour', 'five_hour', '5-hour'], ['seven_day', 'weekly', 'Weekly']]) {
    if (!u[src]) continue;
    const w = { key, label, used: u[src].utilization * 100, resetsAt: toMs(u[src].resetsAt), scope: null };
    const i = next.windows.findIndex((x) => x.key === key);
    if (i >= 0) next.windows[i] = w; else next.windows.push(w);
  }
  return next;
}

function fromCodex(limits, plan) {
  const out = { plan: limits.planType || plan || null, fetchedAt: Date.now(), windows: [], known: false };
  for (const w of [limits.primary, limits.secondary]) {
    if (!w) continue;
    const mins = w.windowDurationMins;
    const weekly = mins != null && mins >= 6 * 24 * 60;
    const label = weekly ? 'Weekly' : mins === 300 ? '5-hour' : mins ? `${Math.round(mins / 60)}-hour` : 'Limit';
    out.windows.push({ key: weekly ? 'weekly' : mins ? 'five_hour' : 'other', label, used: w.usedPercent, resetsAt: toMs(w.resetsAt), scope: null });
  }
  out.known = out.windows.length > 0;
  return out;
}

const usedNow = (w, now = Date.now()) => (w.resetsAt && w.resetsAt <= now ? 0 : Math.max(0, Math.min(100, w.used)));

// modelName: any text naming the model, e.g. "opus Opus claude-opus-5-5"
function blockedBy(snap, block, modelName, threshold, now = Date.now()) {
  const name = String(modelName || '').toLowerCase();
  const applies = (scope) => !scope || name.includes(scope);
  if (block && block.until > now && applies(block.scope)) return { until: block.until, label: block.label || 'Limit reached' };
  const hits = ((snap && snap.windows) || []).filter((w) => applies(w.scope) && usedNow(w, now) >= threshold);
  if (!hits.length) return null;
  const last = hits.reduce((a, b) => ((b.resetsAt || 0) > (a.resetsAt || 0) ? b : a));
  return { until: last.resetsAt, label: last.label };
}

const PLAN_SIZE = { pro: 1, max: 5, plus: 1, go: 0.4, free: 0.1, team: 1.25, business: 1, prolite: 5 };
function planSize(account, snap) {
  if (account.size) return account.size;
  const p = String((snap && snap.plan) || account.plan || '').toLowerCase();
  if (account.provider === 'codex' && p === 'pro') return 20;
  return PLAN_SIZE[p] || 1;
}

// Share of all plans used, weighted by plan size. An account whose weekly limit is gone has no
// usable 5-hour allowance either, so it counts as fully used there.
function combine(accounts, usage, now = Date.now()) {
  const make = (list, key) => {
    let size = 0; let used = 0; let next = null; let n = 0;
    for (const a of list) {
      const snap = usage[a.id];
      if (!snap) continue;
      const w = snap.windows.find((x) => x.key === key && !x.scope);
      if (!w) continue;
      const week = snap.windows.find((x) => x.key === 'weekly' && !x.scope);
      let u = usedNow(w, now);
      if (key === 'five_hour' && week && usedNow(week, now) >= 100) u = 100;
      const s = planSize(a, snap);
      size += s; used += s * u; n += 1;
      if (u > 0 && w.resetsAt > now && (!next || w.resetsAt < next)) next = w.resetsAt;
    }
    return size ? { used: used / size, nextReset: next, accounts: n } : null;
  };
  const on = accounts.filter((a) => a.enabled && a.signedIn);
  const group = (list) => ({ five_hour: make(list, 'five_hour'), weekly: make(list, 'weekly') });
  return { all: group(on), claude: group(on.filter((a) => a.provider === 'claude')), codex: group(on.filter((a) => a.provider === 'codex')) };
}

module.exports = { fromClaude, mergeClaudeLive, fromCodex, blockedBy, usedNow, combine, planSize, toMs };
