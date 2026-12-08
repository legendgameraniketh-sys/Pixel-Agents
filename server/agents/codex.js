// ChatGPT agents: OpenAI Codex CLI, run as `codex exec --json` (one JSON event per line).
// Signed in with a ChatGPT plan it uses that plan; runs that would use an API key are stopped.
const path = require('path');
const { execFile } = require('child_process');
const { findBin, home, resolveShim, startProcess, cleanEnv, toolCall, outEntry, tokens, clip } = require('../runner');

const KEY_VARS = ['OPENAI_API_KEY', 'CODEX_API_KEY'];
const list = (v, d) => (v ? v.split(',').map(s => s.trim()).filter(Boolean) : d);

// On Windows, Codex quietly falls back to read-only unless its Windows sandbox is switched on.
// "unelevated" needs no admin rights: commands can write inside the working folder only.
const WIN_SANDBOX = process.platform === 'win32' ? ['-c', `windows.sandbox=${process.env.CODEX_WINDOWS_SANDBOX || 'unelevated'}`] : [];
// Nobody can click "approve" in a background run, and exec rejects every approval request,
// so the sandbox is the only gate: never ask.
const NEVER_ASK = ['-c', 'approval_policy=never',
  // the sandbox blocks internet access (npm install, pip…) unless CODEX_NETWORK=1
  ...(process.env.CODEX_NETWORK === '1' ? ['-c', 'sandbox_workspace_write.network_access=true'] : [])];
const SANDBOX = {
  acceptEdits: ['--sandbox', 'workspace-write', ...WIN_SANDBOX, ...NEVER_ASK],
  auto: ['--sandbox', 'workspace-write', ...WIN_SANDBOX, ...NEVER_ASK],
  plan: ['--sandbox', 'read-only', ...NEVER_ASK],
  bypassPermissions: ['--dangerously-bypass-approvals-and-sandbox'],
};

// Codex reports commands as `"C:\...\powershell.exe" -Command '...'`: show just the inner command.
function prettyCommand(cmd) {
  let c = Array.isArray(cmd) ? cmd.join(' ') : String(cmd || '');
  const m = c.match(/^"?[^"]*?(?:powershell|pwsh|cmd|bash)(?:\.exe)?"?\s+(?:-NoProfile\s+|-NoLogo\s+)*(?:-Command|-c|\/c)\s+([\s\S]*)$/i);
  if (m) c = m[1].trim().replace(/^'([\s\S]*)'$/, '$1').replace(/^"([\s\S]*)"$/, '$1');
  return c;
}

// `codex login status` says whether you are signed in with ChatGPT or an API key. Cached for a while.
const loginCache = new Map();
function loginStatus(bin, env) {
  const hit = loginCache.get(bin);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return Promise.resolve(hit.text);
  const r = resolveShim(bin);
  return new Promise(resolve => {
    const child = execFile(r.cmd, [...r.pre, 'login', 'status'], { env, timeout: 20000, windowsHide: true, shell: !!r.shell }, (err, out, errOut) => {
      const text = `${out || ''}\n${errOut || ''}`.trim();
      if (text) loginCache.set(bin, { text, at: Date.now() });
      resolve(text);
    });
    child.stdin?.end(); // nothing to type: don't leave it waiting for input
    child.on('error', () => resolve(''));
  });
}

module.exports = {
  id: 'chatgpt',
  label: 'ChatGPT',
  cli: 'Codex CLI',
  color: '#10a37f',
  install: 'Install the Codex CLI (npm install -g @openai/codex), run `codex` once and choose "Sign in with ChatGPT".',
  models: list(process.env.CODEX_MODELS, ['default', 'gpt-5.3-codex']),
  efforts: ['low', 'medium', 'high'],

  find(config) {
    return process.env.CODEX_BIN || findBin(['codex'], [home('.codex', 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex')]);
  },

  run({ bin, prompt, cwd, permissionMode, sessionId, resume, allowApiKey, model, effort }, h) {
    const env = cleanEnv(KEY_VARS, allowApiKey);
    let proc = null, cancelled = false;

    const args = ['exec', '--json', '--skip-git-repo-check', ...(SANDBOX[permissionMode] || SANDBOX.acceptEdits)];
    if (model && model !== 'default') args.push('--model', model);
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    if (resume && sessionId) args.push('resume', sessionId);
    args.push('-'); // the prompt comes from stdin

    const usage = { input: 0, output: 0, cached: 0 };
    let lastText = '', failure = '', lastError = '', completed = false;
    const seen = new Set();

    const onLine = ev => {
      const item = ev.item || {};
      switch (ev.type) {
        case 'thread.started':
          if (ev.thread_id) h.onInit(ev.thread_id);
          h.onActivity('Thinking', 'think');
          break;
        case 'item.started':
        case 'item.updated':
        case 'item.completed': {
          const done = ev.type === 'item.completed';
          const first = !seen.has(item.id);
          seen.add(item.id);
          if (item.type === 'agent_message') {
            if (done && item.text?.trim()) { lastText = item.text.trim(); h.onEntry({ k: 'text', text: clip(lastText, 6000) }); }
            h.onActivity('Writing', 'think');
          } else if (item.type === 'reasoning') {
            h.onActivity('Thinking', 'think');
          } else if (item.type === 'command_execution') {
            const c = toolCall('shell', { command: prettyCommand(item.command) });
            if (first) h.onEntry(c.entry);
            h.onActivity(c.activity, 'term');
            if (done) {
              const out = outEntry(item.aggregated_output);
              const output = String(item.aggregated_output || '').trim();
              if (item.exit_code == null && item.status !== 'completed') {
                // never started: refused by the sandbox / approval policy
                h.onEntry({ k: 'err', text: clip(output || 'Blocked: Codex was not allowed to run this command (sandbox or permission mode).', 600) });
              } else if (item.status === 'failed' || (item.exit_code && item.exit_code !== 0)) {
                h.onEntry({ k: 'err', text: clip(output || `Exit code ${item.exit_code}`, 600) });
              } else if (out) h.onEntry(out);
            }
          } else if (item.type === 'file_change') {
            h.onActivity('Editing files', 'code');
            if (done) for (const ch of item.changes || []) {
              const name = ch.kind === 'add' ? 'Write' : ch.kind === 'delete' ? 'Delete' : 'Edit';
              h.onEntry({ k: 'tool', name, arg: path.basename(String(ch.path || '')) });
            }
          } else if (item.type === 'web_search') {
            h.onActivity(`Search ${clip(item.query || '', 40)}`, 'search');
            if (first) h.onEntry({ k: 'tool', name: 'WebSearch', arg: clip(item.query || '', 100) });
          } else if (item.type === 'mcp_tool_call') {
            if (first) h.onEntry({ k: 'tool', name: `${item.server || 'mcp'}.${item.tool || 'tool'}`, arg: '' });
            h.onActivity(`Using ${item.tool || 'a tool'}`, 'think');
          } else if (item.type === 'todo_list' && Array.isArray(item.items)) {
            if (done || first) h.onEntry({ k: 'tool', name: 'Plan', arg: '', todos: item.items.slice(0, 12).map(t => [t.completed ? 'completed' : 'pending', clip(t.text, 120)]) });
          } else if (item.type === 'error' && done) {
            h.onEntry({ k: 'err', text: clip(item.message || 'Error', 600) });
          }
          break;
        }
        case 'turn.completed': {
          const u = ev.usage || {};
          usage.input += u.input_tokens || 0;
          usage.cached += u.cached_input_tokens || 0;
          usage.output += u.output_tokens || 0;
          completed = true;
          break;
        }
        case 'turn.failed':
          failure = ev.error?.message || 'Turn failed';
          break;
        case 'error':
          lastError = ev.message || lastError;
          break;
      }
    };

    const start = async () => {
      // Make sure this is a ChatGPT sign-in, not an API key (which bills API credits).
      const status = await loginStatus(bin, env);
      if (cancelled) return finish(null, '');
      if (!allowApiKey && /api key/i.test(status) && !/chatgpt/i.test(status)) {
        return finish(null, '', 'Stopped: Codex is signed in with an API key, which costs API credits. Run `codex logout`, then `codex` and choose "Sign in with ChatGPT". Or start the server with ALLOW_API_KEY=1.');
      }
      if (/not logged in|not signed in/i.test(status)) {
        return finish(null, '', 'Codex is not signed in. Open a terminal, run `codex` once and choose "Sign in with ChatGPT".');
      }
      h.onActivity('Thinking', 'think');
      proc = startProcess({ bin, args, cwd, env, stdin: prompt, onLine, onText: () => {}, onClose: finish });
    };

    function finish(code, errText, refused) {
      if (refused) h.onResult({ ok: false, text: refused, tokens: tokens() });
      else {
        const ok = completed && !failure && code === 0;
        const t = tokens(usage.input, usage.output, usage.cached);
        h.onResult({ ok, text: ok ? lastText : failure || lastError || errText || `codex exited with code ${code}`, tokens: t });
      }
      h.onExit(code ?? 1);
    }

    start();
    return { kill() { cancelled = true; proc?.kill(); } };
  },
};
