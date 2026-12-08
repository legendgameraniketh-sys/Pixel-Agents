// The AI coding agents the office can hire. Each one is a CLI on this computer, signed in with
// your own account / plan. Claude Code is the main one; the others use the same office, chat
// and screens through small adapters in ./agents.
const { findClaudeBin, runClaude } = require('./claude');

function createProviders(config) {
  const claude = {
    id: 'claude',
    label: 'Claude',
    cli: 'Claude Code',
    color: '#d97757',
    install: 'Install the Claude Code extension in VS Code (or the claude CLI) and sign in once.',
    models: config.models,
    efforts: config.efforts,
    setups: config.setups,
    find: () => findClaudeBin(config.claudeBin),
    run: runClaude,
  };
  const list = [claude, require('./agents/codex'), require('./agents/agy'), require('./agents/copilot')];
  const byId = Object.fromEntries(list.map(p => [p.id, p]));

  // Where each CLI is installed. Looked up again on demand, so installing one while the
  // office is running works without a restart.
  const bins = {};
  const lastLook = {};
  function bin(id, refresh) {
    const p = byId[id];
    if (!p) return null;
    if (!bins[id] && (refresh || !(id in lastLook) || Date.now() - lastLook[id] > 15000)) {
      lastLook[id] = Date.now();
      try { bins[id] = p.find(config) || null; } catch { bins[id] = null; }
    }
    return bins[id];
  }
  for (const p of list) bin(p.id, true);

  return {
    list, byId, bin,
    describe: () => list.map(p => ({
      id: p.id, label: p.label, cli: p.cli, color: p.color, install: p.install,
      models: p.models, efforts: p.efforts || null, setups: p.setups || null, found: !!bin(p.id),
    })),
  };
}

module.exports = { createProviders };
