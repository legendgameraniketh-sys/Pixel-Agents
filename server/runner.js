// Shared helpers for running other AI coding CLIs (Codex, Antigravity, Copilot) headlessly:
// finding the binary, spawning it without a shell, reading JSON lines, and mapping their
// tool calls onto the same chat entries / screens the Claude agents use.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { describeTool, screenKind, toolEntry, clip } = require('./claude');

// ---------- finding a CLI ----------
function findBin(names, extraPaths = []) {
  // PATH as this process got it, then the current PATH from the registry: a CLI installed while
  // the office (or VS Code, whose terminals inherit its PATH) was already running is only in the latter.
  const paths = [null];
  if (process.platform === 'win32') { const fresh = freshWindowsPath(); if (fresh) paths.push(fresh); }
  for (const PATH of paths) {
    for (const name of names) {
      try {
        const cmd = process.platform === 'win32' ? 'where' : 'which';
        const env = PATH ? { ...process.env, PATH, Path: PATH } : process.env;
        const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, env });
        const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        // prefer a real .exe, then an npm .cmd shim, then anything else (a POSIX script is unusable on Windows)
        const pick = lines.find(l => /\.exe$/i.test(l)) || lines.find(l => /\.cmd$/i.test(l)) ||
          (process.platform === 'win32' ? null : lines[0]);
        if (pick) return pick;
      } catch { /* not on PATH */ }
    }
  }
  for (const p of extraPaths) if (p && fs.existsSync(p)) return p;
  return null;
}

// The user + system PATH as saved in Windows right now (expanding %VARS%).
function freshWindowsPath() {
  const read = key => {
    try {
      const out = execFileSync('reg', ['query', key, '/v', 'Path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
      const m = out.match(/Path\s+REG(?:_EXPAND)?_SZ\s+(.*)/i);
      return m ? m[1].trim().replace(/%([^%]+)%/g, (all, v) => process.env[v] ?? all) : '';
    } catch { return ''; }
  };
  return [read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'), read('HKCU\\Environment')].filter(Boolean).join(';');
}

const home = (...p) => path.join(os.homedir(), ...p);

// npm installs CLIs on Windows as .cmd shims that call `node <script>`. Running the script with
// node directly avoids cmd.exe, so prompts with quotes, & or % are passed through untouched.
function resolveShim(bin) {
  if (!/\.(cmd|bat)$/i.test(bin)) return { cmd: bin, pre: [] };
  try {
    const text = fs.readFileSync(bin, 'utf8');
    const m = text.match(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:c|m)?js)"/i);
    if (m) {
      const script = path.join(path.dirname(bin), m[1]);
      if (fs.existsSync(script)) return { cmd: process.execPath, pre: [script] };
    }
  } catch { /* fall through */ }
  return { cmd: bin, pre: [], shell: true };
}

// ---------- running ----------
// Starts the CLI and calls onLine(json) for every JSON line on stdout, onText(line) for other lines.
function startProcess({ bin, args, cwd, env, stdin, onLine, onText, onClose }) {
  const r = resolveShim(bin);
  let argv = [...r.pre, ...args];
  if (r.shell) argv = argv.map(x => (/[\s"&|<>^%]/.test(x) ? `"${x.replace(/"/g, '\\"')}"` : x));
  const child = spawn(r.shell ? `"${r.cmd}"` : r.cmd, argv, { cwd, env, shell: !!r.shell, windowsHide: true });
  child.stdin.on('error', () => {});
  child.stdin.end(stdin || '');

  let buf = '';
  let errBuf = '';
  const flush = line => {
    line = line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trimEnd(); // strip terminal colours
    if (!line.trim()) return;
    let j = null;
    if (line.trimStart().startsWith('{')) { try { j = JSON.parse(line); } catch { /* not json */ } }
    if (j) onLine?.(j); else onText?.(line);
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { flush(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { errBuf = (errBuf + chunk).slice(-3000); });
  child.on('error', err => { errBuf += `\nFailed to start ${path.basename(bin)}: ${err.message}`; });
  child.on('close', code => { if (buf) flush(buf); onClose?.(code, errBuf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim()); });

  return {
    child,
    kill() {
      if (child.exitCode !== null) return;
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill(); }
      } else child.kill('SIGTERM');
    },
  };
}

// API keys of every AI the office knows. None of them is passed to any agent (each CLI should
// use its own sign-in), unless ALLOW_API_KEY=1.
const ALL_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GEMINI_BASE_URL', 'COPILOT_PROVIDER_API_KEY', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_TYPE'];

// Copy of the environment without API keys (which would bill money).
function cleanEnv(remove, allowApiKey) {
  const env = { ...process.env, PIXEL_AGENTS: '1', NO_COLOR: '1' };
  if (!allowApiKey) for (const k of new Set([...ALL_KEYS, ...remove])) delete env[k];
  return env;
}

// ---------- mapping tool calls ----------
// Other CLIs name their tools differently (run_shell_command, read_file, ...). Map them onto the
// Claude names so the chat and the computer screens look the same for every agent.
function normalizeTool(name = '', p = {}) {
  const n = String(name).toLowerCase();
  const input = {
    file_path: p.file_path || p.filePath || p.path || p.absolute_path || p.target_file || p.TargetFile || p.file,
    command: p.command || p.cmd || p.CommandLine || p.commandLine,
    pattern: p.pattern || p.query || p.regex || p.glob,
    url: p.url,
    old_string: p.old_string ?? p.oldString ?? p.old_str,
    new_string: p.new_string ?? p.newString ?? p.new_str,
    content: p.content ?? p.file_text ?? p.CodeContent,
    description: p.description,
  };
  if (Array.isArray(input.command)) input.command = input.command.join(' ');
  let tool = name;
  if (/shell|command|terminal|bash|exec|powershell/.test(n)) tool = 'Bash';
  else if (/^(edit|replace|str_replace|apply_patch|patch|multi_?edit)|edit_file|replace/.test(n)) tool = 'Edit';
  else if (/write|create_file|new_file/.test(n)) tool = 'Write';
  else if (/read|view|cat|open_file/.test(n)) tool = 'Read';
  else if (/grep|^rg$|ripgrep|search_file|search_content|find_in/.test(n)) tool = 'Grep';
  else if (/glob|list|ls|find|dir/.test(n)) tool = 'Glob';
  else if (/web_?search|google/.test(n)) tool = 'WebSearch';
  else if (/fetch|url|web|browse/.test(n)) tool = 'WebFetch';
  else if (/todo|plan/.test(n)) tool = 'TodoWrite';
  for (const k of Object.keys(input)) if (input[k] === undefined) delete input[k];
  return { tool, input };
}

// Entry + activity for a tool call from another CLI.
function toolCall(name, params) {
  const { tool, input } = normalizeTool(name, params);
  const entry = toolEntry(tool, input);
  if (tool !== name && !/^(Bash|Edit|Write|Read|Grep|Glob|WebSearch|WebFetch|TodoWrite)$/.test(entry.name)) entry.name = name;
  return { entry, activity: describeTool(tool, input), screen: screenKind(tool), tool };
}

// Command output: first 8 lines, like Claude Code shows it.
function outEntry(text) {
  const ls = String(text || '').trim().split(/\r?\n/);
  if (!ls[0]) return null;
  return { k: 'out', text: ls.slice(0, 8).map(l => clip(l, 200)).join('\n') + (ls.length > 8 ? `\n… +${ls.length - 8} lines` : '') };
}

const tokens = (input = 0, output = 0, cached = 0) => ({ input, output, cached, total: input + output });

module.exports = { findBin, home, resolveShim, startProcess, cleanEnv, normalizeTool, toolCall, outEntry, tokens, clip };
