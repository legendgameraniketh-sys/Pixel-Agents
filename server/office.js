// The office: agents you hire, their chats, the desks, and the scheduler.
//
//  you message an agent ──▶ they walk to a free desk and work (claude -p, same conversation each time)
//                               │ all desks taken? they wait at the meeting table
//                               ▼ done
//  they get up and rest on the sofa ──▶ the desk goes to the next agent who has work
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createProviders } = require('./providers');
const { isLimitError, parseReset, isNetworkError } = require('./limits');

const CHAT_LIMIT = 250;
const TASK_SEP = '\n\nTask: ';
const LOOKS = 8;
const NAMES = ['Ace', 'Bella', 'Kai', 'Luna', 'Max', 'Zoe', 'Remy', 'Ivy'];

class Office extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.providers = createProviders(config);
    this.agents = new Map();
    this.desks = new Array(config.desks).fill(null);
    this.runs = new Map();           // agentId -> process handle
    this.ownSessions = new Set();    // session ids we started (hidden from the transcript watcher)
    this.planUsage = null;
    this.tokensTotal = 0;
    this.projects = new Map();       // shared projects: several agents (any AI) on one folder
    this.limits = {};                // provider id -> { until, reason }: out of usage, skipped until then
    try { fs.mkdirSync(config.defaultCwd, { recursive: true }); } catch (e) { console.error('Could not create projects folder:', e.message); }
    // Codex, Antigravity and Copilot read AGENTS.md from their working folder, so the
    // "one subfolder per project" rule reaches them too (Claude gets it in its system prompt).
    if (config.projectFolders) this.writeRules(config.defaultCwd, `# Workspace rules\n\n${config.projectRule}\n`);
    this.load();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  // ---------- persistence (data/agents.json) ----------

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.config.dataFile, 'utf8'));
      this.tokensTotal = data.tokensTotal || 0;
      this.planUsage = data.planUsage || null;
      for (const p of data.projects || []) this.projects.set(p.id, { ...p, order: this.checkOrder(p.order) });
      for (const [id, l] of Object.entries(data.limits || {})) if (l.until > Date.now()) this.limits[id] = l;
      for (const a of data.agents || []) {
        const agent = this.newAgent(a);
        // agents that used to work in the app folder itself move to the shared projects folder
        if (agent.cwd && path.resolve(agent.cwd) === path.resolve(this.config.appDir) && fs.existsSync(this.config.defaultCwd)) {
          agent.cwd = this.config.defaultCwd; agent.sessionId = null; agent.sessionStarted = false;
          (a.chat = a.chat || []).push({ k: 'info', text: `Moved to the shared projects folder: ${agent.cwd}. New projects get their own subfolder there. Starting a new conversation.`, t: Date.now() });
        }
        agent.chat = (a.chat || []).slice(-CHAT_LIMIT);
        this.agents.set(agent.id, agent);
        if (agent.sessionId) this.ownSessions.add(agent.sessionId);
      }
    } catch { /* first start */ }
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const agents = [...this.agents.values()].filter(a => a.kind === 'agent').map(a => ({
        id: a.id, provider: a.provider, project: a.project, name: a.name, look: a.look, cwd: a.cwd, permissionMode: a.permissionMode, model: a.model, setup: a.setup, effort: a.effort,
        sessionId: a.sessionId, sessionStarted: a.sessionStarted, sessionSetup: a.sessionSetup, tokens: a.tokens, tasksDone: a.tasksDone,
        createdAt: a.createdAt, chat: a.chat.slice(-CHAT_LIMIT),
      }));
      try {
        fs.mkdirSync(path.dirname(this.config.dataFile), { recursive: true });
        fs.writeFileSync(this.config.dataFile, JSON.stringify({
          tokensTotal: this.tokensTotal, planUsage: this.planUsage, limits: this.limits, projects: [...this.projects.values()], agents,
        }, null, 1));
      } catch (e) { console.error('Could not save agents:', e.message); }
    }, 500);
  }

  newAgent(f) {
    const provider = this.providers.byId[f.provider] ? f.provider : 'claude';
    const p = this.providers.byId[provider];
    return {
      id: f.id || `a-${crypto.randomBytes(4).toString('hex')}`,
      kind: f.kind || 'agent',
      provider,
      project: f.project || null,
      name: f.name, look: f.look ?? 0,
      cwd: f.cwd || this.config.defaultCwd,
      permissionMode: f.permissionMode || this.config.defaultPermissionMode,
      model: p.models.includes(f.model) ? f.model : provider === 'claude' ? this.config.defaultModel : p.models[0],
      // older saves stored light: true/false
      setup: this.config.setups.includes(f.setup) ? f.setup : f.light === undefined ? this.config.defaultSetup : f.light ? 'light' : 'full',
      effort: !p.efforts ? null : p.efforts.includes(f.effort) ? f.effort : this.config.defaultEffort,
      sessionId: f.sessionId || null, sessionStarted: !!f.sessionStarted,
      sessionSetup: f.sessionSetup || (f.sessionLight ? 'light' : 'full'),
      status: 'idle', activity: '', screen: 'off', desk: null, restUntil: 0,
      inbox: [], waitingSince: 0, startedAt: 0, idleSince: Date.now(), seated: false, arriveDeadline: 0,
      tokens: f.tokens || 0, tasksDone: f.tasksDone || 0, createdAt: f.createdAt || Date.now(),
      chat: [],
    };
  }

  // ---------- public API ----------

  snapshot() {
    return {
      desks: this.desks.length,
      claudeFound: !!this.providers.bin('claude'),
      providers: this.providers.describe(),
      defaultCwd: this.config.defaultCwd,
      defaultPermissionMode: this.config.defaultPermissionMode,
      permissionModes: this.config.permissionModes,
      models: this.config.models,
      setups: this.config.setups,
      efforts: this.config.efforts,
      restSeconds: this.config.restMs / 1000,
      idleSeconds: this.config.idleAtDeskMs / 1000,
      planUsage: this.planUsage,
      tokensTotal: this.tokensTotal,
      allowApiKey: this.config.allowApiKey,
      projects: [...this.projects.values()],
      limits: Object.fromEntries(Object.entries(this.limits).filter(([, l]) => l.until > Date.now())),
      names: NAMES,
      agents: [...this.agents.values()].map(a => ({ ...a, inbox: a.inbox.length })),
    };
  }

  createAgent({ name, look, cwd, permissionMode, provider, project, note } = {}) {
    provider = provider || 'claude';
    if (!this.providers.byId[provider]) throw new Error('Unknown AI');
    const proj = project ? this.projects.get(project) : null;
    if (project && !proj) throw new Error('Unknown project');
    if (proj) cwd = proj.folder;
    if (look === undefined || look === null || look === '') {
      const used = new Set([...this.agents.values()].map(a => a.look));
      look = [...Array(LOOKS).keys()].find(i => !used.has(i)) ?? Math.floor(Math.random() * LOOKS);
    }
    look = Math.abs(parseInt(look, 10) || 0) % LOOKS;
    name = String(name || '').trim().slice(0, 16) || this.uniqueName(NAMES[look]);
    const a = this.newAgent({ name, look, provider, project: proj?.id, cwd: this.checkCwd(cwd), permissionMode: this.checkMode(permissionMode) });
    const p = this.providers.byId[provider];
    a.chat.push({ k: 'info', text: `${a.name} joined the office (${p.label}, via ${p.cli}). ${proj ? `Team project: ${proj.name}` : 'Working folder'}: ${a.cwd}`, t: Date.now() });
    if (note) a.chat.push({ k: 'info', text: note, t: Date.now() });
    if (!this.providers.bin(provider, true)) a.chat.push({ k: 'err', text: `${p.cli} isn't installed yet. ${p.install}`, t: Date.now() });
    this.agents.set(a.id, a);
    this.changed();
    return a;
  }

  updateAgent(id, { name, cwd, permissionMode, model, setup, effort, project }) {
    const a = this.get(id);
    if (project !== undefined && (project || null) !== a.project) {
      const proj = project ? this.projects.get(project) : null;
      if (project && !proj) throw new Error('Unknown project');
      a.project = proj ? proj.id : null;
      cwd = proj ? proj.folder : this.config.defaultCwd; // handled below: new folder = new conversation
      this.push(a, { k: 'info', text: proj ? `Joined the team project "${proj.name}".` : 'Left the team project.' });
    }
    const p = this.providers.byId[a.provider] || this.providers.byId.claude;
    if (model !== undefined) {
      if (!p.models.includes(model)) throw new Error('Unknown model');
      a.model = model;
    }
    if (effort !== undefined) {
      if (!p.efforts?.includes(effort)) throw new Error('Unknown effort level');
      a.effort = effort; // applies from the next message, same conversation
    }
    if (setup !== undefined && setup !== a.setup && a.provider === 'claude') {
      if (!this.config.setups.includes(setup)) throw new Error('Unknown setup');
      a.setup = setup;
      // Claude Code records a conversation's setup on its first message and reuses it
      // (--system-prompt-snapshot), so a new setup only takes effect in a new conversation.
      if (a.sessionStarted) {
        a.sessionId = null; a.sessionStarted = false;
        this.push(a, { k: 'info', text: `${setup[0].toUpperCase() + setup.slice(1)} setup applies to new conversations, so a new one starts with your next message.` });
      }
    }
    if (name !== undefined) a.name = String(name).trim().slice(0, 16) || a.name;
    if (permissionMode !== undefined) a.permissionMode = this.checkMode(permissionMode);
    if (cwd !== undefined) {
      const c = this.checkCwd(cwd);
      if (c !== a.cwd) {
        a.cwd = c;
        // a conversation belongs to its folder, so changing folder starts a new one
        a.sessionId = null; a.sessionStarted = false;
        this.push(a, { k: 'info', text: `Folder changed to ${c}. Starting a new conversation.` });
      }
    }
    this.changed();
    return a;
  }

  // ---------- team projects ----------
  // A project is a folder several agents (any AI) work in together. They take turns (one at a
  // time, so nobody overwrites anyone) and share PROGRESS.md, since they can't see each other's chats.

  createProject({ name, order } = {}) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) throw new Error('Give the project a name');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
    const folder = path.join(this.config.defaultCwd, slug); // an existing folder (e.g. made earlier by an agent) is reused
    if ([...this.projects.values()].some(p => p.folder === folder)) throw new Error('There is already a project for that folder');
    fs.mkdirSync(folder, { recursive: true });
    const progress = path.join(folder, 'PROGRESS.md');
    if (!fs.existsSync(progress)) {
      fs.writeFileSync(progress, `# ${name}: progress\n\nShared notes for every AI agent working on this project (Claude, ChatGPT, Gemini, Copilot).\n` +
        'Read this first. When you finish a task, update it.\n\n## Done\n- (nothing yet)\n\n## Next\n- \n\n## Important files\n- \n\n## Notes for the next agent\n- \n');
    }
    this.writeRules(folder, `# Team rules\n\n${this.config.teamRule(name)}\n`);
    const p = { id: `p-${crypto.randomBytes(3).toString('hex')}`, name, folder, order: this.checkOrder(order), createdAt: Date.now() };
    this.projects.set(p.id, p);
    this.save(); this.changed();
    return p;
  }

  updateProject(id, { name, order } = {}) {
    const p = this.projects.get(id);
    if (!p) throw new Error('Unknown project');
    if (order !== undefined) p.order = this.checkOrder(order);
    if (name !== undefined && String(name).trim()) p.name = String(name).trim().slice(0, 40);
    this.save(); this.changed();
  }

  // The folder and its files stay; the agents just leave the team.
  deleteProject(id) {
    if (!this.projects.delete(id)) throw new Error('Unknown project');
    for (const a of this.agents.values()) if (a.project === id) this.updateAgent(a.id, { project: null });
    this.save(); this.changed();
  }

  checkOrder(order) {
    const ids = this.providers.list.map(p => p.id);
    const list = (Array.isArray(order) ? order : []).filter((x, i, arr) => ids.includes(x) && arr.indexOf(x) === i);
    for (const id of [...this.config.defaultOrder, ...ids]) if (!list.includes(id)) list.push(id);
    return list;
  }

  // AGENTS.md (read by Codex, Antigravity and Copilot). Only our own file is ever rewritten.
  writeRules(folder, text) {
    const f = path.join(folder, 'AGENTS.md');
    try {
      const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
      if (cur === null || (/^# (Workspace|Team) rules/.test(cur) && cur !== text)) fs.writeFileSync(f, text);
    } catch { /* read-only folder */ }
  }

  rulesFor(a) {
    const p = a.project && this.projects.get(a.project);
    if (p) return this.config.teamRule(p.name);
    return this.config.projectFolders ? this.config.projectRule : '';
  }

  // ---------- usage limits and take-over ----------

  limitOf(provider) {
    const l = this.limits[provider];
    return l && l.until > Date.now() ? l : null;
  }

  markLimited(provider, until, reason) {
    const prev = this.limitOf(provider);
    this.limits[provider] = { until: Math.max(until || 0, prev?.until || 0) || Date.now() + this.config.limitFallbackMs, reason: String(reason || '').slice(0, 300) };
    this.save(); this.changed();
  }

  clearLimit(provider) {
    delete this.limits[provider];
    this.save(); this.changed(); this.tick();
  }

  // An agent whose AI is out of usage has work waiting: hand it to the next AI on the project.
  failover(a) {
    const proj = a.project && this.projects.get(a.project);
    if (!proj || !a.inbox.length) return false;
    const order = proj.order;
    const start = order.indexOf(a.provider);
    const candidates = [...order.slice(start + 1), ...order.slice(0, Math.max(0, start))];
    for (const prov of candidates) {
      if (this.limitOf(prov) || !this.providers.bin(prov)) continue;
      const label = this.providers.byId[prov].label;
      const from = `${a.name} (${this.providers.byId[a.provider].label})`;
      let t = [...this.agents.values()].find(x => x.kind === 'agent' && x.project === proj.id && x.provider === prov);
      if (!t) {
        t = this.createAgent({ provider: prov, project: proj.id, permissionMode: a.permissionMode, note: `Hired automatically to take over "${proj.name}" from ${from}, who ran out of usage.` });
      }
      const prompts = a.inbox.splice(0);
      prompts.forEach((raw, i) => {
        const text = raw.startsWith('[Handover]') && raw.includes(TASK_SEP) ? raw.slice(raw.indexOf(TASK_SEP) + TASK_SEP.length) : raw; // handed over twice
        const msg = i > 0 ? text : `[Handover] ${from} was working on this project but reached its usage limit, so you are taking over. ` +
          `First read PROGRESS.md and look at the files in this folder to see what is already done, then continue with the task below. Keep PROGRESS.md up to date.${TASK_SEP}${text}`;
        t.inbox.push(msg);
        this.push(t, { k: 'user', text, prompt: msg, queued: true, from });
      });
      for (const e of a.chat) if (e.k === 'user' && e.queued) e.queued = false;
      a.waitingSince = 0;
      if (a.status === 'queued') Object.assign(a, { status: 'idle', activity: '', idleSince: Date.now() });
      this.push(a, { k: 'info', text: `Handed the work over to ${t.name} (${label}), who continues the project.` });
      if (!t.waitingSince) t.waitingSince = Date.now();
      return true;
    }
    return false;
  }

  removeAgent(id) {
    const a = this.get(id);
    a.inbox = [];
    this.agents.delete(id); // delete first so the run's exit handler ignores this agent
    this.runs.get(id)?.kill();
    if (a.desk !== null) this.desks[a.desk] = null;
    a.desk = null;
    this.changed();
    this.tick();
  }

  sendMessage(id, text) {
    const a = this.get(id);
    if (a.kind !== 'agent') throw new Error('This is your own Claude Code session; reply to it in its own window.');
    text = String(text || '').trim();
    if (!text) throw new Error('Message is empty');
    if (text === '/clear') return this.clearChat(id);
    a.inbox.push(text);
    a.netRetried = false; a.retryAt = 0;
    this.push(a, { k: 'user', text, queued: this.runs.has(id) });
    if (!a.waitingSince) a.waitingSince = Date.now();
    this.tick();
    this.changed();
  }

  stop(id) {
    const a = this.get(id);
    const had = a.inbox.length;
    a.inbox = [];
    if (this.runs.has(id)) { a.cancelled = true; this.runs.get(id).kill(); }
    else if (had) {
      a.waitingSince = 0;
      if (a.status === 'queued') a.status = 'idle';
      if (a.status === 'arriving') Object.assign(a, { status: 'idle', activity: '', screen: 'idle', idleSince: Date.now() });
      this.push(a, { k: 'info', text: 'Cancelled queued messages.' });
    }
    this.changed();
  }

  clearChat(id) {
    const a = this.get(id);
    this.stop(id);
    a.sessionId = null; a.sessionStarted = false;
    a.chat = [{ k: 'info', text: 'New conversation started.', t: Date.now() }];
    this.changed();
  }

  // ---------- scheduler ----------
  //
  //  message ──▶ desk assigned ──▶ "arriving": walks over ──▶ sits down ──▶ Claude Code starts
  //  done ──▶ stays at the desk ("Idle"), ready for your next message
  //       ──▶ no message for IDLE_AT_DESK seconds, or another agent needs the desk
  //           ──▶ gets up and rests on the sofa for REST_SECONDS ──▶ wanders around

  tick() {
    const now = Date.now();
    let dirty = false;

    for (const a of this.agents.values()) {
      if (a.kind !== 'agent') continue;
      if (a.status === 'resting' && now >= a.restUntil) { a.status = 'idle'; a.activity = ''; dirty = true; }
      // idle at the desk for too long: get up and take a break
      if (a.status === 'idle' && a.desk !== null && !a.inbox.length && now - a.idleSince >= this.config.idleAtDeskMs) {
        this.leaveDesk(a); dirty = true;
      }
      // walking to the desk: start once they sit down (or after a timeout if no browser is watching)
      if (a.status === 'arriving' && (a.seated || now >= a.arriveDeadline)) { this.start(a); dirty = true; }
    }

    // usage limits that have passed: that AI can work again
    for (const [id, l] of Object.entries(this.limits)) if (l.until <= now) { delete this.limits[id]; dirty = true; this.save(); }

    const needDesk = [...this.agents.values()]
      .filter(a => a.kind === 'agent' && a.inbox.length && !this.runs.has(a.id) && a.status !== 'arriving' && !(a.retryAt > now))
      .sort((x, y) => x.waitingSince - y.waitingSince);
    for (const a of needDesk) {
      // this AI is out of usage: a teammate on another AI takes over, or the agent waits for the reset
      const limit = this.limitOf(a.provider);
      if (limit) {
        if (this.failover(a)) { dirty = true; continue; }
        // in a team, work resumes as soon as the first AI of the project is back
        const proj = a.project && this.projects.get(a.project);
        const back = proj ? Math.min(...proj.order.filter(id => this.providers.bin(id)).map(id => this.limitOf(id)?.until || limit.until)) : limit.until;
        const act = `Out of usage · resumes ${fmtWhen(back)}`;
        if (a.desk !== null) { this.desks[a.desk] = null; a.desk = null; } // don't block a desk while waiting
        if (a.status !== 'queued' || a.activity !== act) { a.status = 'queued'; a.activity = act; a.screen = 'off'; dirty = true; }
        if (!a.limitNoted) {
          a.limitNoted = true;
          const why = a.project ? 'No other AI on this project is available right now' : 'Add this agent to a team project so another AI can take over';
          this.push(a, { k: 'info', text: `${this.providers.byId[a.provider].label} is out of usage. ${why}, so the work waits until ${fmtWhen(back)}. If an AI has usage again sooner, click ✕ on its chip at the top left.` });
        }
        continue;
      }
      a.limitNoted = false;
      // team projects: one agent works at a time, so nobody overwrites anyone's files
      const busy = a.project && [...this.agents.values()].find(o => o !== a && o.project === a.project && (this.runs.has(o.id) || o.status === 'arriving'));
      if (busy) {
        const act = `Waiting for ${busy.name} (same project)`;
        if (a.status !== 'queued' || a.activity !== act) { a.status = 'queued'; a.activity = act; dirty = true; }
        continue;
      }
      if (a.desk !== null) { this.start(a); dirty = true; continue; } // already sitting there
      let desk = this.desks.indexOf(null);
      if (desk < 0) desk = this.freeIdleDesk();
      if (desk < 0) {
        if (a.status !== 'queued') { a.status = 'queued'; a.activity = 'Waiting for a free desk'; dirty = true; }
        continue;
      }
      this.desks[desk] = a.id;
      Object.assign(a, { desk, status: 'arriving', activity: 'Walking to the desk', screen: 'off', seated: false, arriveDeadline: now + 15000 });
      dirty = true;
    }
    if (dirty) this.changed();
  }

  // The browser reports when the character has actually sat down at the desk.
  seated(id) {
    const a = this.get(id);
    if (a.status === 'arriving') { a.seated = true; this.tick(); }
  }

  // Someone needs a desk and none is free: the agent idling longest at a desk makes room.
  freeIdleDesk() {
    const idle = [...this.agents.values()]
      .filter(a => a.kind === 'agent' && a.status === 'idle' && a.desk !== null && !a.inbox.length)
      .sort((x, y) => x.idleSince - y.idleSince)[0];
    if (!idle) return -1;
    const d = idle.desk;
    this.leaveDesk(idle);
    return d;
  }

  leaveDesk(a) {
    if (a.desk !== null) this.desks[a.desk] = null;
    Object.assign(a, { desk: null, status: 'resting', activity: 'Resting', screen: 'off', restUntil: Date.now() + this.config.restMs });
  }

  start(a) {
    const prompt = a.inbox.shift();
    if (prompt === undefined) { a.status = 'idle'; a.idleSince = Date.now(); return; }
    Object.assign(a, { status: 'working', activity: 'Thinking', screen: 'think', startedAt: Date.now(), cancelled: false, seated: false, currentPrompt: prompt, retryAt: 0 });
    a.runChatStart = a.chat.length;
    a.waitingSince = a.inbox.length ? Date.now() : 0;
    for (const e of a.chat) if (e.k === 'user' && e.queued && (e.text === prompt || e.prompt === prompt)) { e.queued = false; break; }

    const provider = this.providers.byId[a.provider];
    const bin = this.providers.bin(a.provider, true);
    if (!bin) {
      return this.finish(a, { ok: false, text: `${provider.cli} was not found on this computer. ${provider.install}`, tokens: { total: 0 } });
    }

    const isClaude = a.provider === 'claude';
    const resume = !!(a.sessionId && a.sessionStarted);
    if (!resume) {
      // Claude Code accepts our own session id; the other CLIs report theirs when they start.
      a.sessionId = isClaude ? crypto.randomUUID() : null;
      a.sessionStarted = false; a.sessionSetup = a.setup;
    }
    if (a.sessionId) this.ownSessions.add(a.sessionId);

    let result = null;
    const handle = provider.run({
      bin, prompt, cwd: a.cwd, permissionMode: a.permissionMode,
      sessionId: a.sessionId, resume, allowApiKey: this.config.allowApiKey,
      model: a.model, effort: a.effort,
      // Claude-only setup options (the other CLIs ignore them)
      tools: !isClaude ? null : a.setup === 'mini' ? this.config.miniTools : a.setup === 'light' ? this.config.lightTools : null,
      systemPrompt: isClaude && a.setup === 'mini' ? this.miniPrompt(a) : null,
      systemRule: isClaude ? this.rulesFor(a) || null : null,
    }, {
      onInit: sid => {
        if (sid) { a.sessionId = sid; this.ownSessions.add(sid); }
        a.sessionStarted = true;
        this.save();
      },
      onActivity: (text, screen) => { a.activity = text; a.screen = screen; this.changed(); },
      onEntry: e => { this.push(a, e); },
      onPlanUsage: info => {
        const { rejected, resetsAt, ...usage } = info;
        this.planUsage = { ...usage, at: Date.now() };
        // refused, or a window at 100%: Claude is out of usage until it resets
        const full = [info.fiveHour, info.weekly].filter(w => w && w.used >= (rejected ? 0.95 : 1) && w.resetsAt > Date.now());
        if (rejected || full.length) this.markLimited('claude', resetsAt || (full.length ? Math.max(...full.map(w => w.resetsAt)) : 0), 'Plan usage limit reached');
        this.changed();
      },
      onResult: r => { result = r; },
      onExit: () => {
        this.runs.delete(a.id);
        if (a.cancelled) result = { ok: false, text: 'Interrupted by you', tokens: result?.tokens || { total: 0 } };
        this.finish(a, result || { ok: false, text: 'No result', tokens: { total: 0 } });
      },
    });
    this.runs.set(a.id, handle);
  }

  finish(a, r) {
    if (this.agents.get(a.id) !== a) return; // agent was dismissed while working
    const secs = Math.max(1, Math.round((Date.now() - a.startedAt) / 1000));
    const tokens = r.tokens?.total || 0;
    a.tokens += tokens;
    a.tasksDone += 1;
    this.tokensTotal += tokens;
    const errText = String(r.text || 'Failed').slice(0, 1500);
    const lastEntry = a.chat[a.chat.length - 1];
    if (!r.ok && !(lastEntry?.k === 'err' && errText.startsWith(lastEntry.text.replace(/…$/, '')))) this.push(a, { k: 'err', text: errText }); // not twice
    const cached = r.tokens?.cached || 0;
    const detail = tokens ? ` · ${fmtTokens(tokens)}${cached ? ` (${fmtTokens(cached).replace(' tokens', '')} re-read from cache)` : ''}` : '';
    this.push(a, { k: 'done', ok: r.ok, text: `${r.ok ? 'Done' : 'Stopped'} in ${secs}s${detail}` });

    // Out of usage: remember until when, and put the task back so it is retried (by a teammate on
    // another AI if the agent is in a team project, otherwise by this agent after the reset).
    const limited = !r.ok && !a.cancelled && (r.limit || isLimitError(r.text));
    a.cancelled = false;
    if (limited) {
      const p = this.providers.byId[a.provider];
      const w = a.provider === 'claude' && this.planUsage ? [this.planUsage.fiveHour, this.planUsage.weekly].filter(x => x && x.resetsAt > Date.now() && x.used >= 0.95) : [];
      const until = parseReset(r.text) || (w.length ? Math.max(...w.map(x => x.resetsAt)) : 0) || Date.now() + this.config.limitFallbackMs;
      this.markLimited(a.provider, until, r.text);
      if (a.currentPrompt !== undefined) {
        a.inbox.unshift(a.currentPrompt);
        a.waitingSince = Date.now();
        const e = [...a.chat].reverse().find(x => x.k === 'user' && (x.text === a.currentPrompt || x.prompt === a.currentPrompt));
        if (e) e.queued = true;
      }
      this.push(a, { k: 'info', text: `${p.label} reached its usage limit (back around ${fmtWhen(this.limits[a.provider].until)}).` });
    }
    // A network hiccup before the agent did anything: try once more after a few seconds.
    const didWork = a.chat.slice(a.runChatStart || 0).some(e => e.k === 'tool' || e.k === 'text');
    if (!r.ok && !limited && !a.cancelled && !didWork && !a.netRetried && a.currentPrompt !== undefined && isNetworkError(r.text)) {
      a.netRetried = true;
      a.inbox.unshift(a.currentPrompt);
      a.retryAt = Date.now() + 5000;
      if (!a.waitingSince) a.waitingSince = Date.now();
      setTimeout(() => this.tick(), 5100);
      this.push(a, { k: 'info', text: 'Network hiccup: the connection was blocked or dropped before any work started. Trying again in 5 seconds…' });
    } else if (r.ok) a.netRetried = false;
    a.currentPrompt = undefined;

    // Stay seated at the desk, ready for the next message.
    Object.assign(a, { status: 'idle', activity: '', screen: 'idle', idleSince: Date.now(), lastDoneAt: Date.now() });
    this.save();
    this.changed();
    setImmediate(() => this.tick()); // picks up any queued message right away
  }

  // ---------- your own Claude Code sessions (optional, WATCH_SESSIONS=1) ----------

  isOwnSession(id) { return this.ownSessions.has(id); }

  externalUpdate(info) {
    const id = `ext-${info.id}`;
    let a = this.agents.get(id);
    if (!a) {
      a = this.newAgent({ id, kind: 'external', look: parseInt(info.id.replace(/-/g, '').slice(0, 6), 16) % LOOKS, name: 'session' });
      a.sessionId = info.id;
      this.agents.set(id, a);
    }
    const folder = info.cwd ? info.cwd.split(/[\\/]/).filter(Boolean).pop() : 'session';
    a.name = folder.length > 14 ? folder.slice(0, 13) + '…' : folder;
    a.cwd = info.cwd;
    const busy = info.status === 'working' || info.status === 'waiting';
    if (info.activity && info.activity !== a.activity && !/^(Thinking|Writing)$/.test(info.activity)) {
      this.push(a, { k: 'tool', name: info.activity.split(' ')[0], arg: info.activity.split(' ').slice(1).join(' ') });
    }
    a.status = info.status; a.activity = info.activity;
    a.screen = busy ? guessScreen(info.activity) : 'off';
    if (busy && a.desk === null) {
      const d = this.desks.indexOf(null);
      if (d >= 0) { this.desks[d] = a.id; a.desk = d; }
    } else if (!busy && a.desk !== null) {
      this.desks[a.desk] = null; a.desk = null;
    }
    this.changed();
    this.tick();
  }

  externalRemove(sessionId) {
    const a = this.agents.get(`ext-${sessionId}`);
    if (!a) return;
    if (a.desk !== null) this.desks[a.desk] = null;
    this.agents.delete(a.id);
    this.changed();
    this.tick();
  }

  // ---------- helpers ----------

  get(id) {
    const a = this.agents.get(id);
    if (!a) throw new Error('Unknown agent');
    return a;
  }

  // Short replacement for Claude Code's own system prompt (Mini setup).
  miniPrompt(a) {
    return [
      'You are a coding agent. Use your tools to read, create and edit files and run shell commands, and finish the task fully.',
      `Environment: ${process.platform === 'win32' ? 'Windows (the Bash tool runs Git Bash)' : process.platform}. Working directory: ${a.cwd}.`,
      'Read a file before editing it. Prefer small, targeted edits. Never delete or overwrite files you did not create unless asked.',
      'Be concise: short replies, no recap of the code you wrote, no long explanations unless asked.',
      this.rulesFor(a),
    ].filter(Boolean).join(' '); // one line: survives being passed through cmd.exe for .cmd installs
  }

  checkCwd(cwd) {
    const c = path.resolve(String(cwd || this.config.defaultCwd));
    if (!fs.existsSync(c) || !fs.statSync(c).isDirectory()) throw new Error(`Folder not found: ${c}`);
    return c;
  }

  checkMode(m) {
    if (!m) return this.config.defaultPermissionMode;
    if (!this.config.permissionModes.includes(m)) throw new Error('Invalid permission mode');
    return m;
  }

  uniqueName(base) {
    const names = new Set([...this.agents.values()].map(a => a.name));
    if (!names.has(base)) return base;
    for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  }

  push(a, entry) {
    entry.t = entry.t || Date.now();
    a.chat.push(entry);
    if (a.chat.length > CHAT_LIMIT) a.chat.splice(0, a.chat.length - CHAT_LIMIT);
    this.changed();
  }

  changed() {
    // Coalesce bursts of updates into one broadcast.
    if (this.pending) return;
    this.pending = setTimeout(() => { this.pending = null; this.emit('change'); }, 120);
  }

  shutdown() {
    clearInterval(this.timer);
    for (const h of this.runs.values()) h.kill();
  }
}

function fmtTokens(v) {
  return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M tokens` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k tokens` : `${v} tokens`;
}

// "3:40 pm" today, "Tue 3:40 pm" on another day
function fmtWhen(t) {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

function guessScreen(activity = '') {
  const tool = activity.replace(/^Waiting: /, '').split(' ')[0];
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return 'code';
  if (/^(Bash|PowerShell)$/.test(tool)) return 'term';
  if (/^(Read|Grep|Glob|WebFetch|WebSearch)$/.test(tool)) return 'search';
  return 'think';
}

module.exports = { Office };
