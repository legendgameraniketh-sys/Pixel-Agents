// Watches Claude Code transcript files (~/.claude/projects/<project>/<session>.jsonl) so that
// sessions you run yourself (terminal, VS Code, etc.) also appear as characters in the office.
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { describeTool } = require('./claude');

const INITIAL_TAIL = 512 * 1024;    // bytes read from an existing transcript when first seen
const MAX_READ_PER_TICK = 8 * 1024 * 1024;
const NON_BLOCKING_TOOLS = new Set(['Task', 'Agent']); // long-running by nature, never "waiting"

class TranscriptWatcher {
  constructor({ dir, activeWindowMs, waitingAfterMs, isIgnored, onUpdate, onRemove }) {
    Object.assign(this, { dir, activeWindowMs, waitingAfterMs, isIgnored, onUpdate, onRemove });
    this.sessions = new Map(); // sessionId -> state
  }

  start() {
    this.scan();
    this.timer = setInterval(() => this.scan(), 1000);
  }

  stop() { clearInterval(this.timer); }

  scan() {
    const now = Date.now();
    const seen = new Set();
    let projects = [];
    try { projects = fs.readdirSync(this.dir, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return; }

    for (const p of projects) {
      const pdir = path.join(this.dir, p.name);
      let files = [];
      try { files = fs.readdirSync(pdir).filter(f => f.endsWith('.jsonl')); } catch { continue; }
      for (const f of files) {
        const id = f.slice(0, -6);
        if (this.isIgnored(id)) continue;
        const file = path.join(pdir, f);
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        if (now - st.mtimeMs > this.activeWindowMs) continue;
        seen.add(id);
        let s = this.sessions.get(id);
        if (!s) {
          s = {
            id, file, cwd: '', title: '', status: 'idle', activity: '', pending: new Map(),
            offset: Math.max(0, st.size - INITIAL_TAIL), skipFirst: st.size > INITIAL_TAIL,
            partial: '', decoder: new StringDecoder('utf8'), mtime: st.mtimeMs, lastSent: '',
          };
          this.sessions.set(id, s);
        }
        s.mtime = st.mtimeMs;
        if (st.size < s.offset) { s.offset = 0; s.partial = ''; } // file was rewritten
        if (st.size > s.offset) this.read(s, st.size);
        this.evaluate(s, now);
      }
    }

    for (const [id, s] of this.sessions) {
      if (!seen.has(id)) {
        this.sessions.delete(id);
        this.onRemove(id);
      }
    }
  }

  read(s, size) {
    const len = Math.min(size - s.offset, MAX_READ_PER_TICK);
    const buf = Buffer.alloc(len);
    let fd;
    try {
      fd = fs.openSync(s.file, 'r');
      fs.readSync(fd, buf, 0, len, s.offset);
    } catch { return; } finally { if (fd !== undefined) fs.closeSync(fd); }
    s.offset += len;
    const text = s.partial + s.decoder.write(buf);
    const lines = text.split('\n');
    s.partial = lines.pop();
    if (s.skipFirst) { lines.shift(); s.skipFirst = false; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      this.applyLine(s, o);
    }
  }

  applyLine(s, o) {
    // The first cwd is the project folder; later lines follow `cd` inside the session.
    if (o.cwd && !s.cwd) s.cwd = o.cwd;
    if (o.type === 'ai-title' && o.aiTitle) s.title = o.aiTitle;

    if (o.type === 'assistant') {
      const m = o.message || {};
      for (const b of m.content || []) {
        if (b.type === 'tool_use') {
          const d = describeTool(b.name, b.input);
          s.pending.set(b.id, { name: b.name, desc: d });
          s.status = 'working';
          s.activity = d;
        } else if (b.type === 'text' && b.text?.trim()) {
          s.status = 'working';
          s.activity = 'Writing';
        } else if (b.type === 'thinking') {
          s.status = 'working';
          s.activity = 'Thinking';
        }
      }
      if (m.stop_reason === 'end_turn' && !o.isSidechain) this.goIdle(s);
    } else if (o.type === 'user' && !o.isMeta) {
      const c = o.message?.content;
      const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
      for (const b of blocks) {
        if (b.type === 'tool_result') {
          s.pending.delete(b.tool_use_id);
          s.status = 'working';
          if (s.pending.size === 0) s.activity = 'Thinking';
        } else if (b.type === 'text' && typeof b.text === 'string') {
          const t = b.text.trim();
          if (t.startsWith('[Request interrupted')) { this.goIdle(s); continue; }
          if (!t || t.startsWith('<command-') || t.startsWith('<local-command') || t.startsWith('<system-reminder')) continue;
          s.status = 'working';
          s.activity = 'Thinking';
        }
      }
    }
  }

  goIdle(s) {
    s.status = 'idle';
    s.activity = '';
    s.pending.clear();
  }

  evaluate(s, now) {
    let status = s.status;
    let activity = s.activity;
    if (status === 'working' && s.pending.size > 0 && now - s.mtime > this.waitingAfterMs) {
      const blocking = [...s.pending.values()].filter(p => !NON_BLOCKING_TOOLS.has(p.name));
      if (blocking.length) {
        status = 'waiting';
        activity = `Waiting: ${blocking[blocking.length - 1].desc}`;
      }
    }
    const info = {
      id: s.id,
      cwd: s.cwd,
      title: s.title,
      status,
      activity,
    };
    const key = JSON.stringify(info);
    if (key !== s.lastSent) {
      s.lastSent = key;
      this.onUpdate(info);
    }
  }
}

module.exports = { TranscriptWatcher };
