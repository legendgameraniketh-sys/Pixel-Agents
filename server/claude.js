// Locating and running the Claude Code CLI in headless (-p) mode with streamed JSON output,
// and turning that stream into chat entries (text, tool calls, diffs, command output).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

let cachedBin = null;

function findClaudeBin(explicit) {
  if (explicit) return explicit;
  if (cachedBin) return cachedBin;

  // 1. On PATH (npm global install or native installer)
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const pick = lines.find(l => /\.exe$/i.test(l)) || lines[0]; // prefer a real .exe over a .cmd shim
    if (pick) return (cachedBin = pick);
  } catch { /* not on PATH */ }

  // 2. Native installer default location
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const local = path.join(os.homedir(), '.local', 'bin', exe);
  if (fs.existsSync(local)) return (cachedBin = local);

  // 3. Binary bundled with the VS Code / Cursor extension (newest version wins)
  for (const dir of ['.vscode', '.vscode-insiders', '.cursor', '.windsurf']) {
    const extRoot = path.join(os.homedir(), dir, 'extensions');
    let entries = [];
    try { entries = fs.readdirSync(extRoot); } catch { continue; }
    const candidates = entries
      .filter(e => e.startsWith('anthropic.claude-code-'))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map(e => path.join(extRoot, e, 'resources', 'native-binary', exe))
      .filter(p => fs.existsSync(p));
    if (candidates[0]) return (cachedBin = candidates[0]);
  }
  return null;
}

const base = p => (typeof p === 'string' ? p.split(/[\\/]/).pop() : '');
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// Short, human-readable description of a tool call, e.g. "Edit app.js" or "Bash npm test".
function describeTool(name, input = {}) {
  let detail = '';
  if (input.file_path) detail = base(input.file_path);
  else if (input.notebook_path) detail = base(input.notebook_path);
  else if (input.command) detail = String(input.command);
  else if (input.pattern) detail = String(input.pattern);
  else if (input.url) detail = String(input.url).replace(/^https?:\/\//, '');
  else if (input.query) detail = String(input.query);
  else if (input.description) detail = String(input.description);
  else if (input.prompt) detail = String(input.prompt);
  detail = clip(detail.replace(/\s+/g, ' ').trim(), 48);
  const label = toolLabel(name);
  return detail ? `${label} ${detail}` : label;
}

function toolLabel(name) {
  return name === 'Task' || name === 'Agent' ? 'Subagent' : name.replace(/^mcp__[^_]+__/, '');
}

// What the agent's computer screen should show for a tool.
function screenKind(name) {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return 'code';
  if (/^(Bash|PowerShell|BashOutput)$/.test(name)) return 'term';
  if (/^(Read|Grep|Glob|WebFetch|WebSearch|LS)$/.test(name)) return 'search';
  return 'think';
}

// A chat entry for a tool call, Claude Code style: "Edit(app.js)" plus a small diff.
function toolEntry(name, input = {}) {
  const e = { k: 'tool', name: toolLabel(name), arg: '' };
  if (input.file_path || input.notebook_path) e.arg = base(input.file_path || input.notebook_path);
  else if (input.command) e.arg = clip(input.command, 160);
  else if (input.pattern) e.arg = clip(input.pattern, 100);
  else if (input.url) e.arg = clip(input.url, 100);
  else if (input.query) e.arg = clip(input.query, 100);
  else if (input.description) e.arg = clip(input.description, 100);

  const lines = (s, n) => String(s ?? '').split(/\r?\n/).slice(0, n).map(l => clip(l, 160));
  if (name === 'Edit' && (input.old_string || input.new_string)) {
    e.diff = [...lines(input.old_string, 8).map(s => ['-', s]), ...lines(input.new_string, 8).map(s => ['+', s])];
  } else if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    e.diff = input.edits.slice(0, 3).flatMap(ed => [...lines(ed.old_string, 3).map(s => ['-', s]), ...lines(ed.new_string, 3).map(s => ['+', s])]);
  } else if (name === 'Write' && input.content) {
    const all = String(input.content).split(/\r?\n/);
    e.diff = lines(input.content, 10).map(s => ['+', s]);
    if (all.length > 10) e.more = `… ${all.length - 10} more lines`;
  } else if (name === 'TodoWrite' && Array.isArray(input.todos)) {
    e.todos = input.todos.slice(0, 12).map(t => [t.status, clip(t.content, 120)]);
  }
  return e;
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(c => (c.type === 'text' ? c.text : '')).join('\n');
  return '';
}

// Environment variables that would make Claude Code bill API credits instead of your
// Claude subscription. They are removed from every run unless ALLOW_API_KEY=1.
const API_KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

function sumTokens(u) {
  if (!u) return { input: 0, output: 0, cached: 0, total: 0 };
  const cached = u.cache_read_input_tokens || 0;
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + cached;
  const output = u.output_tokens || 0;
  return { input, output, cached, total: input + output };
}

/**
 * Start a headless Claude Code run.
 * handlers: { onInit(sessionId), onActivity(text, screenKind), onEntry(entry), onPlanUsage(info),
 *             onResult({ok, text, tokens}), onExit(code) }
 */
const DENY_RULES = [
  ...['rm', 'rmdir', 'del', 'erase', 'rd', 'Remove-Item', 'git push', 'git reset', 'git clean', 'format'].flatMap(c => [`Bash(${c})`, `Bash(${c} *)`]),
  ...['Remove-Item', 'rm', 'rmdir', 'del', 'erase', 'rd', 'git push', 'git reset', 'git clean', 'Format-Volume'].flatMap(c => [`PowerShell(${c})`, `PowerShell(${c} *)`]),
];

function runClaude({ bin, prompt, cwd, permissionMode, sessionId, resume, allowApiKey, model, tools, systemPrompt, systemRule, effort }, handlers) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (permissionMode) args.push('--permission-mode', permissionMode);
  // A background run can't ask you, so in "accept edits" commands are allowed up front, except
  // deleting files and destructive git (deny rules win, also inside compound commands).
  if (permissionMode === 'acceptEdits') args.push('--allowedTools', 'Bash', 'PowerShell', '--disallowedTools', ...DENY_RULES);
  if (model) args.push('--model', model);
  // Light mode: no MCP connectors / skills and only the core coding tools. This shrinks the
  // context Claude Code sends with every message from ~36k to ~7k tokens.
  if (tools) args.push('--strict-mcp-config', '--tools', tools);
  // Mini setup: replace Claude Code's ~3k-token system prompt with a short one.
  if (systemPrompt) args.push('--system-prompt', systemPrompt);
  else if (systemRule) args.push('--append-system-prompt', systemRule);
  if (effort) args.push('--effort', effort);
  if (resume) args.push('--resume', sessionId);
  else args.push('--session-id', sessionId);

  const env = { ...process.env, PIXEL_AGENTS: '1' };
  if (!allowApiKey) for (const k of API_KEY_VARS) delete env[k];

  const useShell = /\.(cmd|bat)$/i.test(bin);
  // cmd.exe needs arguments with spaces quoted
  const argv = useShell ? args.map(x => (/[\s"]/.test(x) ? `"${x.replace(/"/g, '\\"')}"` : x)) : args;
  const child = spawn(useShell ? `"${bin}"` : bin, argv, { cwd, shell: useShell, windowsHide: true, env });
  child.stdin.end(prompt); // prompt over stdin: no shell quoting problems

  let buf = '';
  let gotResult = false;
  let refused = null;
  const toolNames = new Map(); // tool_use id -> name

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      handleEvent(ev);
    }
  });

  let errBuf = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { errBuf = (errBuf + chunk).slice(-2000); });

  child.on('error', err => handlers.onEntry({ k: 'err', text: `Failed to start claude: ${err.message}` }));
  child.on('close', code => {
    if (refused) handlers.onResult({ ok: false, text: refused, tokens: sumTokens() });
    else if (!gotResult) handlers.onResult({ ok: false, text: errBuf.trim() || `claude exited with code ${code}`, tokens: sumTokens() });
    handlers.onExit(code);
  });

  function kill() {
    if (child.exitCode !== null) return;
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
    } else {
      child.kill('SIGTERM');
    }
  }

  function handleEvent(ev) {
    if (refused) return;
    switch (ev.type) {
      case 'system':
        if (ev.subtype === 'init') {
          // "none" = signed in with a Claude subscription. Anything else is an API key (paid credits).
          if (!allowApiKey && ev.apiKeySource && ev.apiKeySource !== 'none') {
            refused = `Stopped: Claude Code wanted to use an API key (${ev.apiKeySource}), which costs API credits. ` +
              'Sign in with your Claude subscription (claude /login) or start the server with ALLOW_API_KEY=1.';
            kill();
            return;
          }
          handlers.onInit(ev.session_id);
          handlers.onActivity('Thinking', 'think');
        }
        break;
      case 'rate_limit_event': {
        const info = ev.rate_limit_info || {};
        const w = info.unifiedWindows || {};
        handlers.onPlanUsage({
          fiveHour: w.five_hour ? { used: w.five_hour.utilization, resetsAt: w.five_hour.resetsAt * 1000 } : null,
          weekly: w.seven_day ? { used: w.seven_day.utilization, resetsAt: w.seven_day.resetsAt * 1000 } : null,
          // "rejected": the plan's limit is reached and requests are refused until it resets
          rejected: info.status === 'rejected',
          resetsAt: info.resetsAt ? info.resetsAt * 1000 : null,
        });
        break;
      }
      case 'assistant':
        for (const b of ev.message?.content || []) {
          if (b.type === 'text' && b.text?.trim()) {
            handlers.onEntry({ k: 'text', text: clip(b.text.trim(), 6000) });
            handlers.onActivity('Writing', 'think');
          } else if (b.type === 'thinking') {
            handlers.onActivity('Thinking', 'think');
          } else if (b.type === 'tool_use') {
            toolNames.set(b.id, b.name);
            handlers.onEntry(toolEntry(b.name, b.input));
            handlers.onActivity(describeTool(b.name, b.input), screenKind(b.name));
          }
        }
        break;
      case 'user':
        for (const b of ev.message?.content || []) {
          if (b.type !== 'tool_result') continue;
          const name = toolNames.get(b.tool_use_id) || '';
          const text = resultText(b.content).trim();
          if (b.is_error) handlers.onEntry({ k: 'err', text: clip(text, 600) });
          else if (/^(Bash|PowerShell)$/.test(name) && text) {
            const ls = text.split(/\r?\n/);
            handlers.onEntry({ k: 'out', text: ls.slice(0, 8).map(l => clip(l, 200)).join('\n') + (ls.length > 8 ? `\n… +${ls.length - 8} lines` : '') });
          }
        }
        handlers.onActivity('Thinking', 'think');
        break;
      case 'result':
        gotResult = true;
        // commands/edits the permission mode refused: say so instead of failing silently
        if (ev.permission_denials?.length) {
          const what = [...new Set(ev.permission_denials.map(d => `${d.tool_name}${d.tool_input?.command ? `(${clip(String(d.tool_input.command), 80)})` : d.tool_input?.file_path ? `(${base(d.tool_input.file_path)})` : ''}`))];
          handlers.onEntry({ k: 'info', text: `Not allowed in ${permissionMode || 'this'} mode: ${what.join(', ')}. Deleting files and git push/reset/clean are blocked in accept edits; switch the mode (⏵⏵) to bypass if you want to allow it.` });
        }
        handlers.onResult({
          ok: ev.subtype === 'success' && !ev.is_error,
          text: ev.result || (ev.errors || []).join('\n') || ev.subtype,
          tokens: sumTokens(ev.usage),
        });
        break;
    }
  }

  return { kill };
}

module.exports = { findClaudeBin, runClaude, describeTool, screenKind, toolEntry, toolLabel, clip, base };
