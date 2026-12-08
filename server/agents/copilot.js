// Copilot agents: GitHub Copilot CLI, run as `copilot -p ... --output-format json`. This is the
// same Copilot (same GitHub account and plan) as in VS Code: VS Code ships the `copilot` command.
// The JSON events are not documented; the known ones are handled explicitly (see onLine), and the
// rest of the reader stays forgiving and falls back to plain output if it recognises nothing.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { findBin, resolveShim, startProcess, cleanEnv, toolCall, outEntry, clip } = require('../runner');

// Bring-your-own-key settings would send requests to another (paid) provider.
const KEY_VARS = ['COPILOT_PROVIDER_API_KEY', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDER_TYPE'];
const list = (v, d) => (v ? v.split(',').map(s => s.trim()).filter(Boolean) : d);

// A background run can't ask you, so Copilot denies anything no rule allows. Copilot still checks
// paths itself: files and commands touching paths outside the working folder are refused.
// Deleting and pushing/resetting git stay blocked in the normal modes (deny rules always win).
const DENY = '--deny-tool=shell(rm), shell(rmdir), shell(del), shell(erase), shell(Remove-Item), shell(git push), shell(git reset), shell(git clean), shell(format)';
const PERMS = {
  acceptEdits: ['--allow-tool=write, shell', DENY],
  auto: ['--allow-tool=write', '--assisted-approval', DENY], // Copilot's safety judge decides on commands
  plan: [], // read-only: Copilot runs commands it recognises as read-only without asking
  bypassPermissions: ['--allow-all'],
};

const str = v => (typeof v === 'string' ? v : '');
const parse = v => { if (typeof v !== 'string') return v || {}; try { return JSON.parse(v); } catch { return { command: v }; } };
const pickStr = (o, keys) => { for (const k of keys) { const v = k.split('.').reduce((x, p) => x?.[p], o); if (typeof v === 'string' && v) return v; } return ''; };

function findUsage(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return null;
  const inp = o.input_tokens ?? o.inputTokens ?? o.prompt_tokens ?? o.promptTokens;
  const out = o.output_tokens ?? o.outputTokens ?? o.completion_tokens ?? o.completionTokens;
  if (typeof inp === 'number' || typeof out === 'number') {
    return { input: inp || 0, output: out || 0, cached: o.cached_input_tokens ?? o.cachedInputTokens ?? o.cache_read_tokens ?? o.cacheReadTokens ?? 0 };
  }
  for (const v of Object.values(o)) { const u = findUsage(v, depth + 1); if (u) return u; }
  return null;
}

function findSession(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 3) return '';
  for (const [k, v] of Object.entries(o)) {
    if (/^session[_-]?id$/i.test(k) && typeof v === 'string') return v;
    const s = findSession(v, depth + 1); if (s) return s;
  }
  return '';
}

module.exports = {
  id: 'copilot',
  label: 'Copilot',
  cli: 'GitHub Copilot CLI',
  color: '#a371f7',
  install: 'VS Code already includes the `copilot` command (same account as Copilot in VS Code). Open a terminal, run `copilot` once and sign in with /login. Without VS Code: winget install GitHub.Copilot.',
  models: list(process.env.COPILOT_MODELS, ['default', 'claude-haiku-5.5', 'gpt-5.3-codex']),
  efforts: null,

  find() {
    if (process.env.COPILOT_BIN) return process.env.COPILOT_BIN;
    // An npm install (@github/copilot) is run with node directly. VS Code's copilot launcher hands
    // every run to that same install through copilot.cmd, and a .cmd file can't receive a prompt
    // with line breaks (Copilot then fails with "UnsupportedWindowsCommandValue").
    if (process.platform === 'win32') {
      const cmds = [process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'copilot.cmd')];
      try {
        const found = execFileSync('where', ['copilot'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
        cmds.push(...found.split(/\r?\n/).map(s => s.trim()).filter(s => /\.cmd$/i.test(s)));
      } catch { /* none on PATH */ }
      for (const cmd of cmds) if (cmd && fs.existsSync(cmd) && resolveShim(cmd).pre.length) return cmd;
    }
    return findBin(['copilot']);
  },

  run({ bin, prompt, cwd, permissionMode, sessionId, resume, allowApiKey, model }, h) {
    let proc = null, killed = false;
    h.onActivity('Thinking', 'think');
    let promptArg = prompt;
    launch(resume && sessionId ? sessionId : null, false);
    return { kill() { killed = true; proc?.kill(); } };

    // resumeId: continue that conversation. Otherwise start a new one with an id we choose
    // (--session-id), which is only remembered once the run succeeds: a run that fails
    // early (e.g. not signed in) leaves no conversation behind to resume.
    function launch(resumeId, retried) {
    const newId = resumeId ? null : crypto.randomUUID();
    const args = ['-p', /^-/.test(promptArg) ? ` ${promptArg}` : promptArg, '--output-format', 'json', '--no-ask-user', ...(PERMS[permissionMode] || PERMS.acceptEdits)];
    if (model && model !== 'default') args.push('--model', model);
    args.push(resumeId ? `--resume=${resumeId}` : `--session-id=${newId}`);

    let session = resumeId || newId, recognised = false, pending = '', lastText = '', lastError = '';
    const plain = [];
    let usageSum = { input: 0, output: 0, cached: 0 }, finalUsage = null;
    const toolsSeen = new Map(); // tool call id -> { name, params }

    // if Copilot reports a different id for a new conversation (e.g. ignores --session-id), use its id
    const setSession = id => { if (id && !resumeId) session = id; };
    const flushText = () => {
      if (pending.trim()) { lastText = pending.trim(); h.onEntry({ k: 'text', text: clip(lastText, 6000) }); }
      pending = '';
    };

    const onLine = ev => {
      setSession(findSession(ev));
      const kind = String(ev.type || ev.event || ev.kind || '').toLowerCase();
      const d = ev.data && typeof ev.data === 'object' ? ev.data : ev;

      // Known Copilot events (seen in ~/.copilot/session-state/*/events.jsonl):
      //   session.start {sessionId}  assistant.turn_start  assistant.message {content, toolRequests}
      //   tool.execution_start {toolCallId, toolName, arguments}  tool.execution_complete {toolCallId, success, result.content}
      //   session.usage_record {usage: {inputTokens, outputTokens, cacheReadTokens}} (one per model call)
      //   session.error {errorType, message}   plus hook.*, permission.*, user.message, system.message
      if (/^(user|system|instruction|hook|permission)\./.test(kind)) { recognised = true; return; } // not the agent's words
      if (kind === 'session.error' || kind === 'error') {
        recognised = true;
        lastError = pickStr(d, ['message', 'error.message', 'error']) || 'Copilot error';
        h.onEntry({ k: 'err', text: clip(lastError, 600) });
        return;
      }
      if (kind === 'assistant.turn_start') { recognised = true; h.onActivity('Thinking', 'think'); return; }

      const u = findUsage(ev);
      if (u) {
        recognised = true;
        // one usage record per model call: add them up. A "final"/summary total replaces the sum.
        if (/summary|final|result$/.test(kind) && !/usage_record/.test(kind)) finalUsage = u;
        else { usageSum.input += u.input; usageSum.output += u.output; usageSum.cached += u.cached; }
        if (/usage/.test(kind)) return;
      }

      // other session bookkeeping (session.start, session.tool_baseline, session.resume, …) isn't shown
      if (/^session\./.test(kind)) { recognised = true; return; }
      if (/tool/.test(kind)) {
        recognised = true;
        flushText();
        const id = pickStr(d, ['toolCallId', 'tool_call_id', 'callId', 'id']) || kind + JSON.stringify(d).slice(0, 80);
        const isResult = /result|complete|end|output|finish/.test(kind);
        // the "finished" event may not repeat the tool's name and arguments: reuse them from the start
        const known = toolsSeen.get(id);
        const name = pickStr(d, ['toolName', 'tool_name', 'name', 'tool.name']) || known?.name || 'tool';
        const raw = d.arguments ?? d.args ?? d.input ?? d.parameters ?? d.tool?.arguments;
        const params = raw !== undefined ? parse(raw) : known?.params || {};
        const c = toolCall(name, params);
        if (!known) { toolsSeen.set(id, { name, params }); h.onEntry(c.entry); }
        h.onActivity(c.activity, c.screen);
        if (isResult) {
          const err = d.error || d.isError || d.success === false;
          const out = pickStr(d, ['result', 'output', 'content', 'result.content', 'result.output']);
          if (err) h.onEntry({ k: 'err', text: clip(str(d.error?.message || d.error) || out || 'Tool error', 600) });
          else if (c.tool === 'Bash') { const o = outEntry(out); if (o) h.onEntry(o); }
          h.onActivity('Thinking', 'think');
        }
        return;
      }

      // private reasoning ("I'm thinking about…") is shown as "Thinking", not as a reply
      if (/reason|think/.test(kind)) { recognised = true; h.onActivity('Thinking', 'think'); return; }
      if (kind === 'assistant.message' && !str(d.content).trim()) { recognised = true; if (d.reasoningText) h.onActivity('Thinking', 'think'); return; }

      const text = pickStr(d, ['delta', 'deltaContent', 'content', 'text', 'message', 'response', 'message.content']);
      if (text && /message|assistant|response|content|text|delta|answer|final|result/.test(kind || 'message')) {
        recognised = true;
        if (/delta|chunk|partial/.test(kind) || d.delta || d.deltaContent) pending += text;
        else { pending = ''; lastText = text.trim(); h.onEntry({ k: 'text', text: clip(lastText, 6000) }); }
        h.onActivity('Writing', 'think');
        return;
      }
      if (/reason|think/.test(kind)) { recognised = true; h.onActivity('Thinking', 'think'); }
    };

    const onText = line => {
      const m = line.match(/--resume[= ]([\w-]{8,})/);
      if (m) { setSession(m[1]); return; }
      plain.push(line);
    };

    proc = startProcess({
      bin, args, cwd, env: cleanEnv(KEY_VARS, allowApiKey), stdin: '', onLine, onText,
      onClose(code, errText) {
        flushText();
        const m = errText.match(/--resume[= ]([\w-]{8,})/);
        if (m) setSession(m[1]);
        const ok = code === 0;
        const all = `${errText}\n${plain.join('\n')}`;
        // the saved conversation is gone (or never existed): start a fresh one, once
        // a launcher that goes through a .cmd file refused the line breaks: send it as one line
        if (!ok && !killed && /UnsupportedWindowsCommandValue/i.test(all) && /[\r\n]/.test(promptArg)) {
          promptArg = promptArg.replace(/\s*[\r\n]+\s*/g, ' ');
          h.onEntry({ k: 'info', text: "Copilot's launcher couldn't take a message with line breaks, so it was sent as one line." });
          return launch(resumeId, retried);
        }
        if (!ok && resumeId && !retried && !killed && /no session, task, or name matched/i.test(all)) {
          h.onEntry({ k: 'info', text: "Couldn't find the previous Copilot conversation, so a new one was started." });
          return launch(null, true);
        }
        if (!recognised && plain.length) { lastText = plain.join('\n').trim(); h.onEntry({ k: 'text', text: clip(lastText, 6000) }); }
        if (ok) h.onInit(session); // only now is the conversation worth resuming
        const u = finalUsage || usageSum;
        let text = ok ? lastText : lastError || errText || plain.slice(-5).join('\n') || `copilot exited with code ${code}`;
        if (!ok && /no authentication information|not (signed|logged) in|please (log|sign) ?in|\/login/i.test(all)) {
          text = 'Copilot is not signed in. Open a terminal, run `copilot` once and use /login.';
        }
        h.onResult({ ok, text, tokens: { input: u.input, output: u.output, cached: u.cached, total: u.input + u.output } });
        h.onExit(code);
      },
    });
    }
  },
};
