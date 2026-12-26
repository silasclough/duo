'use strict';
// Decides which account answers. The account list is the priority order, first = main.
const { blockedBy } = require('./usage');

// Models are listed per company, except that every local server has its own list.
const modelKey = (a) => (a.provider === 'local' ? `local:${a.id}` : a.provider);
const isLocal = (key) => String(key || '').startsWith('local:');

function describeModel(models, provider, id) {
  const list = models[provider] || [];
  const m = list.find((x) => x.id === id) || list.find((x) => x.isDefault) || null;
  return m ? `${m.id} ${m.name} ${m.resolved || ''}` : id || '';
}

function modelFor(account, thread, settings) {
  if (thread.model && thread.model.provider === modelKey(account)) return thread.model.id;
  return settings.fallbackModels[modelKey(account)] || '';
}

function route({ accounts, thread, settings, usage, blocks, models, tried = new Set(), now = Date.now() }) {
  const usable = accounts.filter((a) => a.enabled && a.signedIn);
  const provider = thread.model && thread.model.provider;
  // Someone who chose a local model may not want this chat to leave the Mac, so never swap it for a plan.
  const asked = accounts.find((a) => (provider ? modelKey(a) === provider : a.id === thread.startWith));
  if (isLocal(provider) || (asked && asked.provider === 'local')) {
    if (!asked || !usable.includes(asked)) return { pick: null, waiting: [], reason: 'local', account: asked };
    if (tried.has(asked.id)) return { pick: null, waiting: [], reason: 'limits' };
    return { first: asked, pick: { account: asked, model: modelFor(asked, thread, settings) }, next: null, waiting: [], passed: [], missingProvider: false, reason: null };
  }
  if (!usable.length) return { pick: null, waiting: [], reason: 'none' };
  let start = usable.findIndex((a) => a.id === thread.startWith);
  // The chosen model wins over a leftover "start with" from the other provider.
  if (start >= 0 && provider && usable[start].provider !== provider) start = -1;
  if (start < 0) start = provider ? usable.findIndex((a) => a.provider === provider) : 0;
  const missingProvider = start < 0;
  if (missingProvider) start = 0;
  let order = [...usable.slice(start), ...usable.slice(0, start)];
  // Someone who chose a Claude model gets it from any Claude account with room before another company steps in.
  if (settings.switchOrder !== 'strict' && provider) {
    order = [...order.filter((a) => a.provider === provider), ...order.filter((a) => a.provider !== provider)];
  }
  if (settings.switchMode === 'off') order = order.slice(0, 1);
  const waiting = [];
  let passed = []; // accounts ahead of the pick that are out
  const ready = [];
  for (const a of order) {
    const model = modelFor(a, thread, settings);
    const b = blockedBy(usage[a.id], blocks[a.id], describeModel(models, modelKey(a), model), settings.threshold, now);
    if (b) waiting.push({ account: a, ...b });
    else if (!tried.has(a.id)) { if (!ready.length) passed = [...waiting]; ready.push({ account: a, model }); }
  }
  return { first: order[0], pick: ready[0] || null, next: ready[1] || null, waiting, passed, missingProvider, reason: ready.length ? null : 'limits' };
}

module.exports = { modelKey, isLocal, route, modelFor, describeModel };
