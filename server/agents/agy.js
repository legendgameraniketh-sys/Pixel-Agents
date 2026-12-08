// Gemini agents: Google's Antigravity CLI (`agy`), which replaced Gemini CLI for free and
// Google AI Pro/Ultra accounts in June 2026. Run as `agy -p ... --output-format stream-json`.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { findBin, home, startProcess, cleanEnv, toolCall, outEntry, clip } = require('../runner');

// Only used by agy when "modelProvider": "gemini" is set, but stripped anyway so a key never bills.
const KEY_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GEMINI_BASE_URL'];
const list = (v, d) => (v ? v.split(',').map(s => s.trim()).filter(Boolean) : d);

// In a background (-p) run Antigravity can't ask you: anything that needs approval is refused and
// the whole turn is cancelled. Its "accept-edits" mode still asks before every command, and Auto
// mode isn't offered to headless runs on every account, so commands are allowed with permission
// rules for this run only (--settings, never saved): everything except deleting and destructive git.
// Deny rules win over the allow rule.
const RULES = JSON.stringify({
  permissions: {
    allow: ['command(*)'],
    deny: ['rm', 'rmdir', 'rd', 'del', 'erase', 'Remove-Item', 'git push', 'git reset', 'git clean', 'format', 'Format-Volume'].map(c => `command(${c})`),
  },
});
const MODE = {
  acceptEdits: ['--mode', 'accept-edits', '--settings', RULES],
  auto: ['--mode', 'accept-edits', '--settings', RULES],
  plan: ['--mode', 'plan'],
  bypassPermissions: ['--dangerously-skip-permissions'],
};

// API-key mode is switched on in agy's settings file, not by the environment.
function usesApiKey() {
  try {
    const s = JSON.parse(fs.readFileSync(home('.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
    return s.modelProvider === 'gemini';
  } catch { return false; }
}

const parse = v => { if (typeof v !== 'string') return v || {}; try { return JSON.parse(v); } catch { return {}; } };

module.exports = {
  id: 'gemini',
  label: 'Gemini',
  cli: 'Antigravity CLI',
  color: '#4285f4',
  install: 'Install Antigravity CLI from antigravity.google/download, then run `agy` once and sign in with Google.',
  models: list(process.env.AGY_MODELS, ['default', 'gemini-4-hydrogen-medium']),
  efforts: ['low', 'medium', 'high'],

  find() {
    // the Windows installer puts it in %LOCALAPPDATA%\agy\bin
    return process.env.AGY_BIN || findBin(['agy', 'antigravity'], [process.env.LOCALAPPDATA && require('path').join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'), home('.local', 'bin', 'agy')]);
  },

  run({ bin, prompt, cwd, permissionMode, sessionId, resume, allowApiKey, model, effort }, h) {
    if (!allowApiKey && usesApiKey()) {
      setImmediate(() => {
        h.onResult({ ok: false, text: 'Stopped: Antigravity is set to use a Gemini API key ("modelProvider": "gemini" in ~/.gemini/antigravity-cli/settings.json), which bills your Google Cloud account. Remove that setting to use your Google sign-in, or start the server with ALLOW_API_KEY=1.', tokens: { total: 0 } });
        h.onExit(1);
      });
      return { kill() {} };
    }

    // a prompt starting with "-" would look like a flag
    const args = ['-p', /^-/.test(prompt) ? ` ${prompt}` : prompt, '--output-format', 'stream-json', ...(MODE[permissionMode] || MODE.acceptEdits)];
    if (model && model !== 'default') args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (resume && sessionId) args.push('--conversation', sessionId);
    // refusals only show up in agy's log, so give this run its own log file and read it afterwards
    const logFile = path.join(os.tmpdir(), `pixel-agents-agy-${crypto.randomBytes(4).toString('hex')}.log`);
    args.push('--log-file', logFile);

    let inited = false, result = null, wroteText = false;
    const steps = new Map(); // step_index -> { text, shown }

    const onLine = ev => {
      if (ev.event === 'init') { h.onActivity('Thinking', 'think'); return; }
      if (ev.event === 'step_update') {
        const s = ev.step_update || {};
        if (s.conversation_id && !inited) { inited = true; h.onInit(s.conversation_id); }
        const st = steps.get(s.step_index) || { text: '', shown: false };
        steps.set(s.step_index, st);
        const done = s.state === 'DONE';
        if (s.step_type === 'agent_response') {
          if (s.text_delta) st.text += s.text_delta;
          h.onActivity('Writing', 'think');
          if (done && st.text.trim() && !st.shown) { st.shown = true; wroteText = true; h.onEntry({ k: 'text', text: clip(st.text.trim(), 6000) }); }
        } else if (s.step_type === 'tool') {
          const info = s.tool_info || {};
          const c = toolCall(info.name || s.tool_name || 'tool', parse(info.parameters));
          if (!st.shown) { st.shown = true; h.onEntry(c.entry); }
          h.onActivity(c.activity, c.screen);
          if (done) {
            if (info.error) h.onEntry({ k: 'err', text: clip(info.error.message || info.error.type || 'Tool error', 600) });
            else if (c.tool === 'Bash') { const o = outEntry(typeof info.output === 'string' ? info.output : JSON.stringify(info.output || '')); if (o) h.onEntry(o); }
            h.onActivity('Thinking', 'think');
          }
        } else if (s.step_type !== 'user_input') {
          h.onActivity('Thinking', 'think');
        }
        return;
      }
      if (ev.event === 'result') {
        result = ev.result || {};
        if (result.conversation_id && !inited) { inited = true; h.onInit(result.conversation_id); }
      }
    };

    const proc = startProcess({
      bin, args, cwd, env: cleanEnv(KEY_VARS, allowApiKey), onLine, onText: () => {},
      onClose(code, errText) {
        let log = '';
        try { log = fs.readFileSync(logFile, 'utf8'); fs.unlinkSync(logFile); } catch { /* no log */ }
        const denied = [...new Set([...log.matchAll(/soft-denying tool confirmation "([^"]+)"/g)].map(m => m[1]))];
        if (denied.length) {
          h.onEntry({ k: 'err', text: `Antigravity stopped this turn: ${denied.join(', ')} needed your approval, and a background run can't ask. ` +
            (permissionMode === 'plan' ? 'Plan mode is read-only; switch the mode (⏵⏵) to let it make changes.'
              : 'Deleting files and git push/reset/clean are blocked in accept edits. Switch this agent to bypass (⏵⏵) if you want to allow it.') });
        }
        const ok = !!result && result.status === 'SUCCESS';
        if (ok && !wroteText && result.response?.trim()) h.onEntry({ k: 'text', text: clip(result.response.trim(), 6000) });
        const u = result?.usage || {};
        const input = u.input_tokens || 0, output = (u.output_tokens || 0) + (u.thinking_tokens || 0), cached = u.cache_read_tokens || 0;
        let text = result?.response || '';
        if (!ok) {
          text = result?.error?.message || result?.error || errText || `agy exited with code ${code}`;
          if (/authentication required/i.test(text)) text = 'Antigravity is not signed in. Open a terminal, run `agy` once and sign in with Google.';
        }
        h.onResult({ ok, text: String(text), tokens: { input, output, cached, total: u.total_tokens || input + output } });
        h.onExit(code);
      },
    });
    return { kill: () => proc.kill() };
  },
};
