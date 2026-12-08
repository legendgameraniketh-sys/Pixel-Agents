// Frontend: live state from the server, character behaviour, rendering, the hire picker and the chat.
'use strict';

const { T, MAP_W, MAP_H, SPAWN, FREE_AREA, seats, hangouts } = Office;
const TOKEN = new URLSearchParams(location.search).get('token') || '';
const SPEED = 52;                 // walking speed in map pixels per second
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = null;                 // last snapshot from the server
let background = null;
let builtDesks = -1;
let firstSnapshot = true;
let selectedId = null;
let hoverId = null;
let zoomDelta = 0;

const chars = new Map();          // agentId -> character on the map
const claims = new Map();         // seat/spot id -> agentId

const MODE_LABEL = {
  acceptEdits: 'accept edits', auto: 'auto mode', plan: 'plan mode', bypassPermissions: 'bypass perms',
};
const SETUP = {
  mini: { icon: '⚡⚡', desc: '~3.5k tokens. Short instructions + Bash/Read/Edit/Write. Cheapest.' },
  light: { icon: '⚡', desc: "~8k tokens. Claude Code's full instructions + 6 tools, no connectors or skills." },
  full: { icon: '●', desc: '~36k tokens. Everything, including connectors (Notion, Google Docs…) and skills.' },
};
const fmtTokens = v => (!v ? '0 tokens' : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M tokens` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k tokens` : `${v} tokens`);
const agentById = id => state?.agents.find(a => a.id === id);
const providerOf = a => state?.providers?.find(p => p.id === (a?.provider || 'claude')) || { id: 'claude', label: 'Claude', color: '#d97757', models: state?.models || [], efforts: state?.efforts, setups: state?.setups };
let hireAi = localStorage.getItem('pa.ai') || 'claude';
const projectOf = a => (a?.project && state?.projects?.find(p => p.id === a.project)) || null;
const providerById = id => state?.providers?.find(p => p.id === id) || { id, label: id, color: '#888' };
const hhmm = t => {
  const d = new Date(t), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
};

// ======================= server connection =======================
function api(path, body = {}) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': TOKEN },
    body: JSON.stringify(body),
  }).then(async r => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  });
}

function connect() {
  if (!TOKEN) { toast('No token in the URL. Open the link printed in the terminal.', 10000); return; }
  const es = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  es.addEventListener('state', e => onState(JSON.parse(e.data)));
  es.onerror = () => toast('Disconnected from the office server, retrying…');
}

function onState(s) {
  state = s;
  if (s.desks !== builtDesks) {
    background = Office.renderBackground(s.desks);
    builtDesks = s.desks;
    claims.clear();
    for (const c of chars.values()) c.target = null;
  }
  if (selectedId && !agentById(selectedId)) select(null);
  syncCharacters();
  renderHud();
  updateHireButton();
  renderChat();
  firstSnapshot = false;
}

// ======================= characters =======================
const tileToPx = (tx, ty) => ({ x: tx * T + 8, y: ty * T + 14 });

function createChar(a, atTarget) {
  const c = { id: a.id, x: 0, y: 0, tx: SPAWN.x, ty: SPAWN.y, path: [], dir: 'up', pose: 'stand', target: null, leaving: false, wanderUntil: 0, agent: a };
  Object.assign(c, tileToPx(SPAWN.x, SPAWN.y));
  chars.set(a.id, c);
  if (atTarget) {
    const goal = chooseTarget(c);
    c.tx = goal.x; c.ty = goal.y; Object.assign(c, tileToPx(goal.x, goal.y));
    c.target = goal; c.dir = goal.dir || 'down';
    claim(goal, c.id);
  }
  return c;
}

function claim(spot, id) {
  for (const [k, v] of claims) if (v === id) claims.delete(k);
  if (spot) claims.set(spot.id, id);
}
const isFree = (spot, id) => !claims.has(spot.id) || claims.get(spot.id) === id;
const pick = list => list[Math.floor(Math.random() * list.length)];

// Where should this character be, given what the agent is doing?
function chooseTarget(c) {
  const a = c.agent;
  const now = Date.now();
  if (c.leaving) return { id: 'exit', x: SPAWN.x, y: SPAWN.y, kind: 'exit' };

  if (a.desk !== null && seats.desk[a.desk]) return { ...seats.desk[a.desk], kind: 'desk' };

  if (a.status === 'working' || a.status === 'queued' || a.desk !== null) {
    // waiting for a desk (or more desks than computers): sit at the meeting table
    if (c.target?.kind === 'table') return c.target;
    const t = seats.table.find(s => isFree(s, c.id));
    if (t) return { ...t, kind: 'table' };
    return pickHangout(c);
  }

  if (a.status === 'resting') {
    if (c.target?.kind === 'sofa') return c.target;
    const free = seats.sofa.filter(s => isFree(s, c.id));
    if (free.length) return { ...pick(free), kind: 'sofa' };
    return pickHangout(c);
  }

  // idle: hang around the lounge and kitchen, switching spots now and then
  if (c.target && ['sofa', 'stool', 'hangout'].includes(c.target.kind) && now < c.wanderUntil) return c.target;
  c.wanderUntil = now + 9000 + Math.random() * 14000;
  const roll = Math.random();
  if (roll < 0.35) {
    const free = seats.sofa.filter(s => isFree(s, c.id));
    if (free.length) return { ...pick(free), kind: 'sofa' };
  } else if (roll < 0.55) {
    const free = seats.stool.filter(s => isFree(s, c.id));
    if (free.length) return { ...pick(free), kind: 'stool' };
  }
  return pickHangout(c);
}

function pickHangout(c) {
  const free = hangouts.map((h, i) => ({ ...h, id: `hang-${i}`, kind: 'hangout' })).filter(h => isFree(h, c.id));
  if (free.length) return pick(free);
  for (let i = 0; i < 40; i++) {
    const x = FREE_AREA.x0 + Math.floor(Math.random() * (FREE_AREA.x1 - FREE_AREA.x0 + 1));
    const y = FREE_AREA.y0 + Math.floor(Math.random() * (FREE_AREA.y1 - FREE_AREA.y0 + 1));
    if (Office.walkable(x, y)) return { id: `free-${x}-${y}`, x, y, dir: 'down', kind: 'hangout' };
  }
  return { id: 'spawn', x: SPAWN.x, y: SPAWN.y - 1, dir: 'down', kind: 'hangout' };
}

function retarget(c) {
  const goal = chooseTarget(c);
  if (c.target && c.target.id === goal.id && c.target.x === goal.x && c.target.y === goal.y) return;
  c.target = goal;
  claim(goal.kind === 'exit' ? null : goal, c.id);
  const from = c.path.length ? c.path[0] : { x: c.tx, y: c.ty };
  const rest = Office.findPath(from.x, from.y, goal.x, goal.y);
  if (rest === null) { c.path = []; c.tx = goal.x; c.ty = goal.y; Object.assign(c, tileToPx(goal.x, goal.y)); return; }
  c.path = c.path.length ? [c.path[0], ...rest] : rest;
}

function syncCharacters() {
  const ids = new Set();
  for (const a of state.agents) {
    ids.add(a.id);
    let c = chars.get(a.id);
    if (!c) c = createChar(a, firstSnapshot); // new agents walk in through the front door
    const prev = c.agent.status;
    c.agent = a;
    c.leaving = false;
    if (prev !== a.status) {
      if (prev === 'working' && a.status !== 'working') c.finishedAt = Date.now();
      c.seatedSent = false; // a new arrival reports its own "sat down"
      c.wanderUntil = 0;
    }
    retarget(c);
  }
  for (const c of chars.values()) {
    if (!ids.has(c.id) && !c.leaving) { c.leaving = true; retarget(c); }
  }
}

function update(dt) {
  const now = Date.now();
  for (const c of chars.values()) {
    if (!c.leaving && c.agent.status === 'idle' && c.agent.desk === null && now > c.wanderUntil && !c.path.length) retarget(c);

    if (c.path.length) {
      const next = c.path[0];
      const goal = tileToPx(next.x, next.y);
      const dx = goal.x - c.x, dy = goal.y - c.y;
      const dist = Math.hypot(dx, dy), step = SPEED * dt;
      if (Math.abs(dx) > Math.abs(dy)) c.dir = dx > 0 ? 'right' : 'left'; else if (dy !== 0) c.dir = dy > 0 ? 'down' : 'up';
      if (dist <= step) { c.x = goal.x; c.y = goal.y; c.tx = next.x; c.ty = next.y; c.path.shift(); }
      else { c.x += (dx / dist) * step; c.y += (dy / dist) * step; }
      c.pose = 'walk';
      continue;
    }
    if (c.leaving) { chars.delete(c.id); claim(null, c.id); continue; }

    const tg = c.target;
    if (!tg) { c.pose = 'stand'; continue; }
    // reached the desk: tell the server, which starts Claude Code only now
    if (tg.kind === 'desk' && c.agent.status === 'arriving' && !c.seatedSent) {
      c.seatedSent = true;
      api(`/api/agents/${c.id}/seated`).catch(() => { c.seatedSent = false; });
    }
    c.dir = tg.dir || c.dir;
    const st = c.agent.status;
    if (tg.kind === 'desk') c.pose = st === 'working' ? 'type' : 'sit';
    else if (tg.kind === 'table' || tg.kind === 'stool') c.pose = 'sit';
    else if (tg.kind === 'sofa') c.pose = st === 'resting' && tg.dir === 'down' ? 'sleep' : 'sit';
    else c.pose = 'stand';
  }
}

// ======================= rendering =======================
const canvas = $('#cv');
const ctx = canvas.getContext('2d');
let view = { scale: 2, ox: 0, oy: 0, dpr: 1 };
const pan = { x: 0, y: 0 };

function layout() {
  const stage = $('#stage');
  const dpr = window.devicePixelRatio || 1;
  const w = stage.clientWidth, h = stage.clientHeight;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
  const fit = Math.min((canvas.width - 40 * dpr) / (MAP_W * T), (canvas.height - 130 * dpr) / (MAP_H * T));
  const scale = Math.max(1, Math.floor(fit * 2) / 2 + zoomDelta * 0.5);
  view = {
    scale, dpr,
    ox: Math.round((canvas.width - MAP_W * T * scale) / 2 + pan.x * dpr),
    oy: Math.round((canvas.height - MAP_H * T * scale) / 2 + pan.y * dpr),
  };
}

function render(t) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#1b1c2e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!background) return;
  ctx.imageSmoothingEnabled = false;
  ctx.setTransform(view.scale, 0, 0, view.scale, view.ox, view.oy);
  ctx.drawImage(background, 0, 0);

  // what each computer screen shows
  const screens = {};
  for (const c of chars.values()) {
    if (c.target?.kind !== 'desk' || c.path.length) continue;
    const a = c.agent;
    screens[c.target.desk] = a.status === 'working' ? (a.screen || 'think') : a.status === 'waiting' ? 'waiting' : 'idle';
  }
  Office.drawMonitors(ctx, screens, t);

  const items = Office.foregroundItems();
  const mixed = new Set(state.agents.map(a => a.provider || 'claude')).size > 1;
  for (const c of chars.values()) {
    items.push({
      y: c.y, draw: g => {
        Sprites.drawCharacter(g, c.x, c.y, c.agent.look, c.dir, c.pose, t + c.id.charCodeAt(2) * 97, {
          headset: c.agent.kind === 'external',
          highlight: c.id === selectedId || c.id === hoverId,
        });
        // little coloured badge so you can tell Claude, ChatGPT, Gemini and Copilot apart
        if (mixed && c.agent.kind !== 'external') {
          const bx = Math.round(c.x) + 4, by = Math.round(c.y) - (c.pose === 'walk' || c.pose === 'stand' ? 30 : 28);
          g.fillStyle = '#10111d'; g.fillRect(bx - 1, by - 1, 6, 6);
          g.fillStyle = providerOf(c.agent).color; g.fillRect(bx, by, 4, 4);
          g.fillStyle = 'rgba(255,255,255,0.6)'; g.fillRect(bx, by, 2, 1);
        }
      },
    });
  }
  items.sort((a, b) => a.y - b.y);
  for (const it of items) it.draw(ctx);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const c of [...chars.values()].sort((a, b) => a.y - b.y)) drawLabels(c, t);
}

const screen = (x, y) => ({ x: view.ox + x * view.scale, y: view.oy + y * view.scale });

function roundRect(x, y, w, h, rad) {
  ctx.beginPath();
  ctx.moveTo(x + rad, y); ctx.arcTo(x + w, y, x + w, y + h, rad); ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad); ctx.arcTo(x, y, x + w, y, rad); ctx.closePath();
}

function tag(x, y, text, { bg = 'rgba(20,21,36,0.92)', fg = '#e8e8f0', border = '#5b5f97', tail = true } = {}) {
  const d = view.dpr;
  const fs = Math.round(Math.max(10, Math.min(13, view.scale * 3.2)) * d);
  ctx.font = `600 ${fs}px ui-monospace, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (text.length > 28) text = text.slice(0, 27) + '…';
  const tw = ctx.measureText(text).width + 12 * d, th = fs + 8 * d;
  const bx = Math.round(x - tw / 2), by = Math.round(y - th - (tail ? 5 * d : 0));
  ctx.fillStyle = bg; ctx.strokeStyle = border; ctx.lineWidth = 2 * d;
  ctx.fillRect(bx, by, tw, th); ctx.strokeRect(bx, by, tw, th);
  if (tail) {
    ctx.beginPath(); ctx.moveTo(x - 4 * d, by + th); ctx.lineTo(x, by + th + 5 * d); ctx.lineTo(x + 4 * d, by + th); ctx.closePath();
    ctx.fillStyle = border; ctx.fill();
  }
  ctx.fillStyle = fg;
  ctx.fillText(text, x, by + th / 2 + 1);
  return { bx, by, tw, th };
}

function drawLabels(c, t) {
  const a = c.agent;
  const d = view.dpr;
  const seated = !c.path.length && c.target?.kind === 'desk';
  // bubbles for people at a desk float above the monitor so the screen stays visible
  const head = screen(c.x, c.y - (seated ? 44 : 28));
  const justFinished = c.finishedAt && Date.now() - c.finishedAt < 4000;

  let text = '', style = {};
  if (a.status === 'arriving') { text = c.path.length ? 'On my way…' : 'Sitting down…'; style = { border: '#4fc3f7' }; }
  else if (a.status === 'working') { text = c.path.length ? 'On my way…' : a.activity || 'Working'; style = { border: '#4fc3f7' }; }
  else if (a.status === 'waiting') { text = '! ' + (a.activity || 'Waiting'); style = { border: '#ffca28', fg: '#ffe082' }; }
  else if (a.status === 'queued') { text = a.activity || 'Waiting for a desk'; style = { border: '#ffca28', fg: '#ffe082' }; }
  else if (justFinished) { text = '✓ Done'; style = { border: '#66bb6a', fg: '#c8f7c5' }; }
  else if (a.status === 'resting') { text = ['z', 'z Z', 'z Z z'][Math.floor(t / 500) % 3]; style = { border: '#9575cd', fg: '#d1c4e9' }; }
  else if (seated && a.status === 'idle' && (c.id === hoverId || c.id === selectedId)) {
    const left = Math.max(0, Math.round(((a.idleSince || 0) + state.idleSeconds * 1000 - Date.now()) / 1000));
    text = `Ready · break in ${left}s`; style = { border: '#66bb6a', fg: '#c8f7c5' };
  }
  if (text) tag(head.x, head.y, text, style);

  // name only when you point at someone (or they're selected) to keep the office tidy
  if (c.id === hoverId || c.id === selectedId) {
    const feet = screen(c.x, c.y);
    const proj = projectOf(a);
    tag(feet.x, feet.y + 22 * d, a.kind === 'external' ? a.name : `${a.name} · ${providerOf(a).label}${proj ? ` · ▣ ${proj.name}` : ''}`, { tail: false, border: a.kind === 'external' ? '#4fc3f7' : providerOf(a).color });
  }
}

let last = performance.now();
function frame(t) {
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  update(dt);
  render(t);
  requestAnimationFrame(frame);
}

// ======================= map input =======================
function charAt(ev) {
  const rect = canvas.getBoundingClientRect();
  const mx = ((ev.clientX - rect.left) * view.dpr - view.ox) / view.scale;
  const my = ((ev.clientY - rect.top) * view.dpr - view.oy) / view.scale;
  let best = null;
  for (const c of chars.values()) {
    if (c.leaving) continue;
    if (Math.abs(mx - c.x) <= 8 && my <= c.y + 2 && my >= c.y - 26 && (!best || c.y > best.y)) best = c;
  }
  return best;
}

let drag = null;
canvas.addEventListener('mousedown', e => { drag = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false }; });
window.addEventListener('mousemove', e => {
  if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) { pan.x = drag.px + dx; pan.y = drag.py + dy; layout(); }
  }
});
window.addEventListener('mouseup', () => setTimeout(() => { drag = null; }, 0));
canvas.addEventListener('mousemove', e => {
  const c = charAt(e);
  hoverId = c ? c.id : null;
  canvas.style.cursor = c ? 'pointer' : drag?.moved ? 'grabbing' : 'default';
});
canvas.addEventListener('click', e => {
  if (drag?.moved) return;
  closePopups();
  const c = charAt(e);
  if (c) select(c.id);
});
canvas.addEventListener('wheel', e => { e.preventDefault(); zoomDelta += e.deltaY < 0 ? 1 : -1; layout(); }, { passive: false });
window.addEventListener('resize', layout);
$('#zoom-in').onclick = () => { zoomDelta++; layout(); };
$('#zoom-out').onclick = () => { zoomDelta--; layout(); };

// ======================= HUD: usage, roster, hiring =======================
function renderHud() {
  // plan usage bars (subscription limits, not money)
  const u = state.planUsage;
  const setBar = (bar, lbl, w, name) => {
    $(bar).style.width = w ? `${Math.round(w.used * 100)}%` : '0';
    $(lbl).textContent = w ? `${name} ${Math.round(w.used * 100)}%` : `${name} –`;
  };
  setBar('#bar-5h', '#lbl-5h', u?.fiveHour, '5h');
  setBar('#bar-wk', '#lbl-wk', u?.weekly, 'week');
  $('#usage').title = [
    'Your Claude subscription usage (no API credits are used).',
    u?.fiveHour ? `5-hour limit: ${Math.round(u.fiveHour.used * 100)}% used, resets ${new Date(u.fiveHour.resetsAt).toLocaleTimeString()}` : '5-hour limit: shown after the first task',
    u?.weekly ? `Weekly limit: ${Math.round(u.weekly.used * 100)}% used` : '',
    `Tokens used by agents here: ${fmtTokens(state.tokensTotal)}`,
  ].filter(Boolean).join('\n');

  // roster of agents (top-right)
  const key = state.agents.map(a => `${a.id}:${a.status}:${a.look}:${a.name}:${a.provider}`).join('|') + selectedId + (state.providers || []).map(p => p.found).join();
  if (key !== renderHud.key) {
    renderHud.key = key;
    const roster = $('#roster');
    roster.innerHTML = '';
    for (const a of state.agents) {
      const b = document.createElement('button');
      b.className = `who-btn ${a.id === selectedId ? 'sel' : ''} ${a.kind === 'external' ? 'ext' : ''}`;
      b.title = `${a.name} · ${a.kind === 'external' ? 'your session' : providerOf(a).label} · ${a.status}`;
      b.appendChild(Sprites.avatar(a.look, 2, true));
      if (a.kind !== 'external') { const ai = document.createElement('span'); ai.className = 'ai'; ai.style.background = providerOf(a).color; b.appendChild(ai); }
      const st = document.createElement('span');
      st.className = `st ${a.status}`;
      b.appendChild(st);
      b.onclick = () => select(a.id === selectedId ? null : a.id);
      roster.appendChild(b);
    }
  }
  $('#empty-hint').hidden = state.agents.length > 0;

  // AIs that are out of usage (skipped until they reset; ✕ if you know it has usage again)
  const limits = Object.entries(state.limits || {});
  const lkey = JSON.stringify(limits);
  if (lkey !== renderHud.lkey) {
    renderHud.lkey = lkey;
    $('#limits').innerHTML = limits.map(([id, l]) => {
      const p = providerById(id);
      return `<span class="limit-chip" style="--ai:${p.color}" title="${esc(`${p.label} reached its usage limit${l.reason ? `:\n${l.reason}` : ''}\n\nTeam projects hand its work to the next AI meanwhile. Click ✕ if it has usage again.`)}">` +
        `<i></i>${esc(p.label)} out of usage · back ${hhmm(l.until)}<button data-clear="${esc(id)}" title="It has usage again">✕</button></span>`;
    }).join('');
  }

  if (!$('#projects').hidden) renderProjects();

  if (!renderHud.settingsInit) {
    renderHud.settingsInit = true;
    $('#set-cwd').value = localStorage.getItem('pa.folder') || state.defaultCwd;
    $('#set-mode').innerHTML = state.permissionModes.map(m => `<option value="${m}">${m}</option>`).join('');
    $('#set-mode').value = localStorage.getItem('pa.mode') || state.defaultPermissionMode;
    $('#set-note').textContent = `${state.desks} desks · after a task they stay at the desk; idle ${state.idleSeconds}s → short ${state.restSeconds}s break · ` +
      (state.allowApiKey ? 'API keys allowed' : 'runs on your Claude subscription only (API-key runs are stopped)');
    if (!state.claudeFound) toast('Claude Code CLI not found. Start the server with CLAUDE_BIN=<path to claude>.', 10000);
  }
}

function buildPicker() {
  const p = $('#picker');
  p.innerHTML = '';
  // which AI to hire
  const tabs = document.createElement('div');
  tabs.className = 'ai-tabs';
  for (const pr of state?.providers || []) {
    const t = document.createElement('button');
    t.className = `ai-tab ${pr.id === hireAi ? 'on' : ''} ${pr.found ? '' : 'missing'}`;
    t.style.setProperty('--ai', pr.color);
    t.innerHTML = `<i></i>${esc(pr.label)}${pr.found ? '' : ' <small>not installed</small>'}`;
    t.title = pr.found ? `${pr.label} agents run on ${pr.cli}, signed in with your own account.` : `${pr.cli} is not installed. ${pr.install}`;
    t.onclick = e => {
      e.stopPropagation();
      hireAi = pr.id; localStorage.setItem('pa.ai', hireAi);
      if (!pr.found) toast(`${pr.cli} is not installed yet. ${pr.install}`, 8000);
      buildPicker(); updateHireButton();
    };
    tabs.appendChild(t);
  }
  p.appendChild(tabs);
  const row = document.createElement('div');
  row.className = 'pick-row';
  const add = (label, look, cls = '') => {
    const b = document.createElement('button');
    b.className = `pick ${cls}`;
    if (look === null) b.innerHTML = '<b>+</b>New';
    else { b.appendChild(Sprites.avatar(look, 2)); b.appendChild(document.createTextNode(label)); }
    b.onclick = () => { closePopups(); hire(look); };
    row.appendChild(b);
  };
  add('New', null, 'new');
  Sprites.LOOKS.forEach((_, i) => add(state?.names?.[i] || `#${i + 1}`, i));
  p.appendChild(row);
}

function updateHireButton() {
  const pr = state?.providers?.find(x => x.id === hireAi);
  if (!pr) { hireAi = 'claude'; return; }
  $('#hire').title = `Hire a ${pr.label} agent (▴ to choose the AI and character)`;
  $('#hire').style.boxShadow = `inset 0 -4px 0 ${pr.color}`;
}

function hire(look, project) {
  api('/api/agents', { look, provider: hireAi, project, cwd: $('#set-cwd').value, permissionMode: $('#set-mode').value })
    .then(r => { pendingSelect = r.id; })
    .catch(e => toast(e.message));
}
let pendingSelect = null;

// ---------- team projects panel ----------
function renderProjects() {
  const projects = state.projects || [];
  const key = JSON.stringify([projects, state.agents.map(a => [a.id, a.project, a.status, a.name, a.look]), state.limits, hireAi, (state.providers || []).map(p => p.found)]);
  if (key === renderProjects.key) return;
  renderProjects.key = key;
  const list = $('#proj-list');
  if (!projects.length) { list.innerHTML = '<p class="note">No team projects yet. Create one below, then hire agents into it (or pick it in an agent\'s chat bar).</p>'; return; }
  const hirePr = providerById(hireAi);
  list.innerHTML = projects.map(p => {
    const members = state.agents.filter(a => a.project === p.id);
    const order = p.order.map((id, i) => {
      const pr = providerById(id);
      const lim = state.limits?.[id];
      const off = lim ? ` out of usage until ${hhmm(lim.until)}` : pr.found === false ? ' not installed' : '';
      return `<button class="ord ${off ? 'off' : ''}" style="--ai:${pr.color}" data-proj="${p.id}" data-up="${i}" title="${esc(`${i + 1}. ${pr.label}${off}${i ? '\nClick to move earlier in the take-over order' : ''}`)}">${i + 1} ${esc(pr.label)}</button>`;
    }).join('<span class="arrow">›</span>');
    const who = members.map(a => `<button class="mem" data-sel="${a.id}" title="${esc(`${a.name} · ${providerOf(a).label} · ${a.status}${a.activity ? ` · ${a.activity}` : ''}`)}" style="--ai:${providerOf(a).color}"><i class="st ${a.status}"></i>${esc(a.name)}</button>`).join('');
    return `<div class="proj">
      <div class="proj-top"><b>▣ ${esc(p.name)}</b><span class="folder" title="${esc(p.folder)}">${esc(p.folder.split(/[\\/]/).pop())}</span>
        <button class="x" data-del="${p.id}" title="Remove the project (the folder and its files stay)">✕</button></div>
      <div class="row"><span class="lbl">Order</span>${order}</div>
      <div class="row"><span class="lbl">Team</span>${who || '<span class="none">nobody yet</span>'}
        <button class="hire-here" data-hire="${p.id}" style="--ai:${hirePr.color}" title="Hire a ${esc(hirePr.label)} agent into this project (▴ to change the AI)">+ ${esc(hirePr.label)}</button></div>
    </div>`;
  }).join('');
}

$('#proj-list').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  e.stopPropagation();
  if (b.dataset.sel) { select(b.dataset.sel); return; }
  if (b.dataset.hire) { hire(null, b.dataset.hire); return; }
  if (b.dataset.del) {
    const p = state.projects.find(x => x.id === b.dataset.del);
    if (p && confirm(`Remove the team project "${p.name}"? Its agents leave the team; the folder and its files stay.`)) api(`/api/projects/${p.id}/delete`).catch(err => toast(err.message));
    return;
  }
  if (b.dataset.up) {
    const p = state.projects.find(x => x.id === b.dataset.proj);
    const i = +b.dataset.up;
    if (!p || i === 0) return;
    const order = [...p.order];
    [order[i - 1], order[i]] = [order[i], order[i - 1]];
    api(`/api/projects/${p.id}`, { order }).catch(err => toast(err.message));
  }
});
function createProject() {
  const name = $('#proj-name').value.trim();
  if (!name) { $('#proj-name').focus(); return; }
  api('/api/projects', { name }).then(() => { $('#proj-name').value = ''; toast(`Project "${name}" created. Now hire agents into it with the + buttons.`, 5000); })
    .catch(e => toast(e.message));
}
$('#proj-create').onclick = e => { e.stopPropagation(); createProject(); };
$('#proj-name').addEventListener('keydown', e => { if (e.key === 'Enter') createProject(); });
$('#projects-btn').onclick = e => {
  e.stopPropagation();
  const show = $('#projects').hidden; closePopups();
  if (show) { renderProjects.key = ''; renderProjects(); $('#projects').hidden = false; }
};
$('#limits').addEventListener('click', e => {
  const id = e.target.closest('[data-clear]')?.dataset.clear;
  if (id) api(`/api/limits/${id}/clear`).catch(err => toast(err.message));
});

function closePopups() { $('#picker').hidden = true; $('#settings').hidden = true; $('#projects').hidden = true; }
$('#hire').onclick = () => { closePopups(); hire(null); };
$('#hire-pick').onclick = e => { e.stopPropagation(); const show = $('#picker').hidden; closePopups(); if (show) { buildPicker(); $('#picker').hidden = false; } };
$('#settings-btn').onclick = e => { e.stopPropagation(); const show = $('#settings').hidden; closePopups(); $('#settings').hidden = !show; };
$('#set-cwd').onchange = () => localStorage.setItem('pa.folder', $('#set-cwd').value);
$('#set-mode').onchange = () => localStorage.setItem('pa.mode', $('#set-mode').value);

// ======================= chat =======================
function select(id) {
  selectedId = id;
  renderHud.key = '';
  if (state) { renderHud(); renderChat(true); }
  $('#chat').hidden = !id;
  setTimeout(layout, 0);
  if (id) setTimeout(() => { const log = $('#chat-log'); log.scrollTop = log.scrollHeight; $('#chat-text').focus(); }, 0);
}

let chatKey = '';
function renderChat(force) {
  if (pendingSelect && agentById(pendingSelect)) { const id = pendingSelect; pendingSelect = null; select(id); return; }
  const a = agentById(selectedId);
  if (!a) return;

  const avatarKey = `${a.id}:${a.look}`;
  if ($('#chat-avatar').dataset.key !== avatarKey) {
    $('#chat-avatar').innerHTML = '';
    $('#chat-avatar').appendChild(Sprites.avatar(a.look, 2, true));
    $('#chat-avatar').dataset.key = avatarKey;
  }
  $('#chat-name').textContent = a.name;
  const queuedText = /^Out of usage/.test(a.activity) ? 'out of usage' : /same project/.test(a.activity) ? 'waiting turn' : 'waiting for desk';
  const statusText = { arriving: 'walking to desk', working: 'working', queued: queuedText, resting: 'resting', idle: 'idle', waiting: 'waiting' }[a.status] || a.status;
  $('#chat-status').textContent = statusText;
  $('#chat-status').className = `pill ${a.status}`;
  $('#chat-sub').textContent = a.kind === 'external' ? `your own session · ${a.cwd}` : `${providerOf(a).label} · ${a.cwd}`;
  $('#chat-sub').title = a.cwd;

  const ext = a.kind === 'external';
  for (const id of ['#chat-rename', '#chat-clear', '#chat-dismiss']) $(id).hidden = ext;
  $('#chat-text').disabled = ext;
  $('#chat-text').placeholder = ext ? 'This is your own Claude Code session. Reply to it in its own window.'
    : `Message ${a.name}…`;
  $('#chat-text').title = 'Enter: send · Shift+Enter: new line · Shift+Tab: change mode · Esc: stop';
  $('#mode-btn').textContent = `⏵⏵ ${MODE_LABEL[a.permissionMode] || a.permissionMode}`;
  $('#mode-btn').className = `mode ${a.permissionMode}`;
  $('#mode-btn').hidden = ext;
  $('#model-btn').textContent = `◆ ${a.model || 'default'}`;
  $('#model-btn').hidden = ext;
  const pr = providerOf(a);
  // A conversation keeps the setup it started with, so an old full-mode chat stays heavy.
  const stale = a.sessionStarted && a.setup !== a.sessionSetup;
  $('#light-btn').textContent = stale ? `${SETUP[a.setup].icon} ${a.setup}: press ⟲` : `${SETUP[a.setup]?.icon || '●'} ${a.setup}`;
  $('#light-btn').className = `light ${stale ? 'stale' : a.setup}`;
  $('#light-btn').title = (stale
    ? `This conversation started with the ${a.sessionSetup} setup and keeps it. Press ⟲ (new conversation) to switch to ${a.setup}.\n\n`
    : '') + 'Setup sent with every message (click to change, starts a new conversation):\n' +
    Object.entries(SETUP).map(([k, v]) => `${k === a.setup ? '▸' : '  '} ${k}: ${v.desc}`).join('\n');
  $('#light-btn').hidden = ext || !pr.setups;
  $('#effort-btn').textContent = `◔ ${a.effort}`;
  $('#effort-btn').className = `effort ${a.effort}`;
  $('#effort-btn').title = 'How much the model thinks before answering. Thinking counts as output, the costliest kind of token.\nlow: fewest tokens, fine for most tasks · medium · high: for hard problems. Click to change.';
  $('#effort-btn').hidden = ext || !pr.efforts;
  $('#cwd-btn').textContent = `📁 ${a.cwd.split(/[\\/]/).filter(Boolean).pop() || a.cwd}`;
  $('#cwd-btn').hidden = ext;
  const sel = $('#proj-sel');
  sel.hidden = ext;
  const opts = `<option value="">no team project</option>` + (state.projects || []).map(p => `<option value="${p.id}">▣ ${esc(p.name)}</option>`).join('');
  if (sel.dataset.opts !== opts) { sel.innerHTML = opts; sel.dataset.opts = opts; }
  sel.value = a.project || '';
  sel.className = `proj-sel ${a.project ? 'on' : ''}`;
  $('#chat-tokens').textContent = ext ? '' : `${fmtTokens(a.tokens)}${a.inbox ? ` · ${a.inbox} queued` : ''}`;

  const last = a.chat[a.chat.length - 1];
  const key = `${a.id}:${a.chat.length}:${last?.t}:${last?.queued}:${a.chat.filter(e => e.queued).length}`;
  if (force || key !== chatKey) {
    chatKey = key;
    const log = $('#chat-log');
    const atBottom = force || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = a.chat.map(renderEntry).join('') || '<div class="m info">Say hi, or give them a task.</div>';
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
  updateWorking();
}

// A light markdown: code blocks, inline code, bold.
function md(text) {
  const parts = String(text).split(/```(?:[\w+-]*)\n?([\s\S]*?)```/g);
  return parts.map((p, i) => i % 2 ? `<pre>${esc(p.replace(/\n$/, ''))}</pre>`
    : esc(p).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')).join('');
}

function renderEntry(e) {
  switch (e.k) {
    case 'user': return `<div class="m user">${e.from ? `<div class="from">↪ handed over from ${esc(e.from)}</div>` : ''}<span class="gt">›</span>${esc(e.text)}${e.queued ? '<span class="q">(queued)</span>' : ''}</div>`;
    case 'text': return `<div class="m text"><span class="dot">●</span><div class="body">${md(e.text)}</div></div>`;
    case 'tool': {
      let h = `<div class="m tool"><span class="dot">●</span><b>${esc(e.name)}</b>${e.arg ? `(<span class="arg">${esc(e.arg)}</span>)` : ''}</div>`;
      if (e.diff?.length) {
        const adds = e.diff.filter(d => d[0] === '+').length, dels = e.diff.length - adds;
        h += `<div class="res"><span class="elbow">⎿</span>${adds ? `Added ${adds} line${adds > 1 ? 's' : ''}` : ''}${adds && dels ? ', ' : ''}${dels ? `removed ${dels} line${dels > 1 ? 's' : ''}` : ''}</div>`;
        h += `<div class="diff">${e.diff.map(([s, l]) => `<div class="${s === '+' ? 'add' : 'del'}">${s} ${esc(l)}</div>`).join('')}${e.more ? `<div class="more">${esc(e.more)}</div>` : ''}</div>`;
      } else if (e.todos?.length) {
        h += `<div class="todos">${e.todos.map(([s, c]) => `<div class="${s}">${s === 'completed' ? '☒' : '☐'} ${esc(c)}</div>`).join('')}</div>`;
      }
      return h;
    }
    case 'out': return `<div class="m out"><span class="elbow">⎿ </span><pre>${esc(e.text)}</pre></div>`;
    case 'err': return `<div class="m err">⎿ ${esc(e.text)}</div>`;
    case 'done': return `<div class="m done ${e.ok ? 'ok' : 'fail'}">${esc(e.text)}</div>`;
    default: return `<div class="m info">${esc(e.text)}</div>`;
  }
}

// "✶ Editing app.js… (12s · esc to interrupt)" while the agent works
const SPIN = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
function updateWorking() {
  const a = agentById(selectedId);
  const el = $('#chat-working');
  if (!a || !['working', 'queued', 'arriving'].includes(a.status)) { el.hidden = true; return; }
  el.hidden = false;
  if (a.status === 'arriving') { el.innerHTML = `<span class="spin">${SPIN[Math.floor(Date.now() / 120) % SPIN.length]}</span>Walking to the desk… <span class="hint">(starts as soon as they sit down)</span>`; return; }
  if (a.status === 'queued') {
    const act = a.activity || 'Waiting for a free desk';
    const hint = /^Out of usage/.test(act) ? 'another AI takes over if this agent is in a team project' : /same project/.test(act) ? 'team members take turns' : 'all desks are busy';
    el.innerHTML = `<span class="spin">◌</span>${esc(act)}… <span class="hint">(${hint})</span>`;
    return;
  }
  const secs = Math.max(0, Math.round((Date.now() - a.startedAt) / 1000));
  const spin = SPIN[Math.floor(Date.now() / 120) % SPIN.length];
  el.innerHTML = `<span class="spin">${spin}</span>${esc(a.activity || 'Thinking')}… <span class="hint">(${secs}s · esc to interrupt)</span>`;
}
setInterval(updateWorking, 120);

function send() {
  const a = agentById(selectedId);
  const box = $('#chat-text');
  const text = box.value.trim();
  if (!a || !text) return;
  box.value = ''; autoGrow();
  api(`/api/agents/${a.id}/message`, { text }).catch(e => { toast(e.message); box.value = text; });
}

function cycleMode() {
  const a = agentById(selectedId);
  if (!a || a.kind !== 'agent') return;
  const modes = state.permissionModes;
  const next = modes[(modes.indexOf(a.permissionMode) + 1) % modes.length];
  if (next === 'bypassPermissions') toast('Bypass permissions: the agent can run any command without asking. Use with care.', 4000);
  api(`/api/agents/${a.id}`, { permissionMode: next }).catch(e => toast(e.message));
}

function autoGrow() { const b = $('#chat-text'); b.style.height = 'auto'; b.style.height = Math.min(160, b.scrollHeight) + 'px'; }
$('#chat-text').addEventListener('input', autoGrow);
$('#chat-text').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  else if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); cycleMode(); }
  else if (e.key === 'Escape') { const a = agentById(selectedId); if (a?.status === 'working' || a?.status === 'arriving' || a?.inbox) api(`/api/agents/${a.id}/stop`).catch(err => toast(err.message)); }
});
$('#mode-btn').onclick = cycleMode;
$('#model-btn').onclick = () => {
  const a = agentById(selectedId);
  if (!a) return;
  const models = providerOf(a).models;
  const next = models[(models.indexOf(a.model) + 1) % models.length];
  if (a.provider && a.provider !== 'claude') toast(next === 'default' ? `Using ${providerOf(a).label}'s default model.` : `Switched to ${next}.`, 4000);
  else toast(a.sessionStarted
    ? `Switched to ${next}. The next message re-reads the whole conversation into a fresh cache, so it costs more than usual.`
    : next === 'opus' ? 'Opus is the strongest model but uses your plan limits fastest.' : `Switched to ${next}.`, 5000);
  api(`/api/agents/${a.id}`, { model: next }).catch(e => toast(e.message));
};
$('#light-btn').onclick = () => {
  const a = agentById(selectedId);
  if (!a) return;
  const next = state.setups[(state.setups.indexOf(a.setup) + 1) % state.setups.length];
  toast(`${next[0].toUpperCase() + next.slice(1)}: ${SETUP[next].desc}${a.sessionStarted ? ' A new conversation starts with your next message.' : ''}`, 6000);
  api(`/api/agents/${a.id}`, { setup: next }).catch(e => toast(e.message));
};
$('#effort-btn').onclick = () => {
  const a = agentById(selectedId);
  if (!a) return;
  const efforts = providerOf(a).efforts || state.efforts;
  const next = efforts[(efforts.indexOf(a.effort) + 1) % efforts.length];
  toast({ low: 'Low effort: thinks briefly, uses the fewest tokens.', medium: 'Medium effort: thinks a bit more.', high: 'High effort: thinks the most. Uses many more tokens; save it for hard problems.' }[next], 4000);
  api(`/api/agents/${a.id}`, { effort: next }).catch(e => toast(e.message));
};
$('#cwd-btn').onclick = () => {
  const a = agentById(selectedId);
  const v = a && prompt(`Working folder for ${a.name}:\n(changing it starts a new conversation)`, a.cwd);
  if (v && v !== a.cwd) api(`/api/agents/${a.id}`, { cwd: v }).catch(e => toast(e.message));
};
$('#proj-sel').onchange = () => {
  const a = agentById(selectedId);
  if (!a) return;
  const v = $('#proj-sel').value;
  const p = state.projects.find(x => x.id === v);
  toast(p ? `${a.name} joins "${p.name}" and works in its folder (new conversation). Team members take turns.` : `${a.name} left the team project.`, 5000);
  api(`/api/agents/${a.id}`, { project: v || null }).catch(e => { toast(e.message); renderChat(true); });
};
$('#chat-rename').onclick = () => {
  const a = agentById(selectedId);
  const v = a && prompt('New name:', a.name);
  if (v) api(`/api/agents/${a.id}`, { name: v }).catch(e => toast(e.message));
};
$('#chat-clear').onclick = () => {
  const a = agentById(selectedId);
  if (a && confirm(`Start a new conversation with ${a.name}? (They forget this chat.)`)) api(`/api/agents/${a.id}/clear`).catch(e => toast(e.message));
};
$('#chat-dismiss').onclick = () => {
  const a = agentById(selectedId);
  if (a && confirm(`Dismiss ${a.name}? They will leave the office and their chat is deleted.`)) {
    api(`/api/agents/${a.id}/delete`).then(() => select(null)).catch(e => toast(e.message));
  }
};
$('#chat-close').onclick = () => select(null);
document.addEventListener('click', e => { if (!e.target.closest('.hud-bl')) closePopups(); });

let toastTimer;
function toast(msg, ms = 3000) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

layout();
connect();
requestAnimationFrame(frame);
