// Pixel Agents Office: HTTP server, live updates (Server-Sent Events) and the task API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { Office } = require('./office');
const { TranscriptWatcher } = require('./watcher');

const PUBLIC = path.join(__dirname, '..', 'public');
const TOKEN = process.env.TOKEN || crypto.randomUUID();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const office = new Office(config);
const claudeBin = office.providers.bin('claude');

let watcher = null;
if (config.watchSessions) {
  watcher = new TranscriptWatcher({
    dir: config.projectsDir,
    activeWindowMs: config.activeWindowMs,
    waitingAfterMs: config.waitingAfterMs,
    isIgnored: id => office.isOwnSession(id),
    onUpdate: info => office.externalUpdate(info),
    onRemove: id => office.externalRemove(id),
  });
  watcher.start();
}

// ---------- live updates ----------
const clients = new Set();
office.on('change', () => {
  const data = `event: state\ndata: ${JSON.stringify(office.snapshot())}\n\n`;
  for (const res of clients) res.write(data);
});
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 20000);

// ---------- helpers ----------
function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });
}

function authorized(req, url) {
  const t = req.headers['x-token'] || url.searchParams.get('token');
  return typeof t === 'string' && t.length === TOKEN.length &&
    crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN));
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  // Only answer requests addressed to this machine (blocks DNS-rebinding tricks).
  const host = (req.headers.host || '').split(':')[0];
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return send(res, 403, { error: 'Forbidden host' });

  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (!p.startsWith('/api/')) return serveStatic(res, p);
  if (!authorized(req, url)) return send(res, 401, { error: 'Missing or wrong token. Open the URL printed in the terminal.' });

  try {
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify(office.snapshot())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, office.snapshot());
    if (req.method === 'POST' && p === '/api/agents') {
      const a = office.createAgent(await readJson(req));
      return send(res, 200, { id: a.id });
    }
    const m = p.match(/^\/api\/agents\/([\w-]+)(?:\/(message|stop|clear|delete|seated))?$/);
    if (req.method === 'POST' && m) {
      const [, id, action] = m;
      const body = await readJson(req);
      if (!action) office.updateAgent(id, body);
      else if (action === 'message') office.sendMessage(id, body.text);
      else if (action === 'stop') office.stop(id);
      else if (action === 'clear') office.clearChat(id);
      else if (action === 'delete') office.removeAgent(id);
      else if (action === 'seated') office.seated(id);
      return send(res, 200, { ok: true });
    }
    // team projects
    if (req.method === 'POST' && p === '/api/projects') {
      const proj = office.createProject(await readJson(req));
      return send(res, 200, { id: proj.id });
    }
    const pm = p.match(/^\/api\/projects\/([\w-]+)(?:\/(delete))?$/);
    if (req.method === 'POST' && pm) {
      const body = await readJson(req);
      if (pm[2] === 'delete') office.deleteProject(pm[1]);
      else office.updateProject(pm[1], body);
      return send(res, 200, { ok: true });
    }
    // "this AI has usage again": stop skipping it
    const lm = p.match(/^\/api\/limits\/([\w-]+)\/clear$/);
    if (req.method === 'POST' && lm) { office.clearLimit(lm[1]); return send(res, 200, { ok: true }); }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});

// If the port is taken (say, the office is already open in another window), try the next one.
let port = config.port;
server.on('error', e => {
  if (e.code === 'EADDRINUSE' && !process.env.PORT && port < config.port + 10) { port++; server.listen(port, config.host); return; }
  console.error(`
  Could not start the office: ${e.message}
`);
  process.exit(1);
});
server.listen(port, config.host);
server.on('listening', () => {
  const url = `http://${config.host}:${port}/?token=${TOKEN}`;
  console.log('\n  Pixel Agents Office is open for business\n');
  console.log(`  ${url}\n`);
  for (const p of office.providers.list) {
    const bin = office.providers.bin(p.id);
    console.log(`  ${(p.label + ' ').padEnd(9)}: ${bin ? `${p.cli} (${bin})` : `not installed (${p.cli}, optional)`}`);
  }
  if (!claudeBin) {
    console.log('             Install the "Claude Code" extension in VS Code (or the claude CLI), sign in once,');
    console.log('             then restart this. Or set CLAUDE_BIN to the path of claude / claude.exe.');
  }
  console.log(`  Desks    : ${config.desks}`);
  console.log(`  Billing  : ${config.allowApiKey ? 'API keys allowed' : 'your own plans / sign-ins only (runs that would use an API key are stopped)'}`);
  console.log(`  Saved to : ${config.dataFile}\n`);
  if (process.argv.includes('--open')) {
    const { exec } = require('child_process');
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd);
  }
});

function shutdown() {
  office.shutdown();
  watcher?.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
