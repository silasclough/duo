'use strict';
// How much of this Mac's memory a local model could use.
const os = require('os');
const { execFile } = require('child_process');

// What can be handed out at once: unused pages, and pages that only mirror files or may be dropped.
function parse(text) {
  const page = Number((/page size of (\d+)/.exec(text) || [])[1]);
  const n = (name) => Number((new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text) || [])[1] || 0);
  return page ? (n('Pages free') + n('File-backed pages') + n('Pages purgeable')) * page : null;
}
const memory = () => new Promise((ok) => {
  execFile('/usr/bin/vm_stat', { timeout: 3000 }, (e, out) => ok({ total: os.totalmem(), free: e ? null : parse(out) }));
});
// The model itself, plus the room for a long conversation. macOS lets the graphics chip use about three quarters
// of the memory, so everything loaded together has to stay below that. Unknown numbers count as fitting.
const fits = (size, loaded, { total, free }) => {
  if (!size) return true;
  const need = size * 1.15 + 3e9;
  return loaded + need <= total * 0.75 && (free === null || need <= free);
};

module.exports = { memory, parse, fits };
