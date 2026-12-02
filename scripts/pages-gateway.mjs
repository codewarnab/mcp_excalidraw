// Excalidraw pages gateway.
// One mcp_excalidraw canvas server per page, each with its own port and data dir.
//   /                 -> redirect to /b/main/
//   /b/<id>/...       -> the canvas server of page <id> (prefix removed)
//   /api/...          -> page "main" (keeps old API clients and the MCP server working)
//   /boards           -> GET list, POST {title} create
//   /boards/<id>      -> PATCH {title} rename, DELETE (moves data to trash)
//   anything else     -> page "main" (static assets are the same for every page)
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.PORT || 3031);
const HOST = process.env.HOST || '127.0.0.1';
const CANVAS_DIR = process.env.CANVAS_DIR; // mcp_excalidraw checkout
const BASE = process.env.BOARDS_DIR;       // registry + per-page data
const MAIN_DATA = process.env.MAIN_DATA_DIR; // existing data dir for "main"
const FIRST_CHILD_PORT = Number(process.env.FIRST_CHILD_PORT || 3101);
if (!CANVAS_DIR || !BASE || !MAIN_DATA) throw new Error('CANVAS_DIR, BOARDS_DIR and MAIN_DATA_DIR are required');

const REG = path.join(BASE, 'boards.json');
fs.mkdirSync(path.join(BASE, 'pages'), { recursive: true });

function loadReg() {
  try { return JSON.parse(fs.readFileSync(REG, 'utf8')); }
  catch { return { boards: [{ id: 'main', title: 'Main', port: FIRST_CHILD_PORT, createdAt: new Date().toISOString() }] }; }
}
let reg = loadReg();
function saveReg() {
  const tmp = REG + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2));
  fs.renameSync(tmp, REG);
}
saveReg();

const dataDir = (b) => (b.id === 'main' ? MAIN_DATA : path.join(BASE, 'pages', b.id));
const find = (id) => reg.boards.find((b) => b.id === id);

const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
function newId(title) {
  const base = slug(title) || 'page';
  let id = base, n = 2;
  while (find(id) || id === 'main' && find('main')) id = `${base}-${n++}`;
  return id;
}
function nextPort() {
  const used = new Set(reg.boards.map((b) => b.port));
  let p = FIRST_CHILD_PORT;
  while (used.has(p)) p++;
  return p;
}

// ---- child processes ----
const children = new Map(); // id -> { proc, ready: Promise }

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

function start(b) {
  const have = children.get(b.id);
  if (have) return have.ready;
  fs.mkdirSync(dataDir(b), { recursive: true });
  const proc = spawn(process.execPath, ['dist/server.js'], {
    cwd: CANVAS_DIR,
    env: { ...process.env, PORT: String(b.port), HOST: '127.0.0.1', EXCALIDRAW_DATA_DIR: dataDir(b) },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const ready = (async () => {
    for (let i = 0; i < 150; i++) {
      if (proc.exitCode !== null) throw new Error(`page ${b.id} exited with ${proc.exitCode}`);
      if (await portOpen(b.port)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`page ${b.id} did not start`);
  })();
  const entry = { proc, ready };
  children.set(b.id, entry);
  proc.on('exit', (code) => {
    console.log(`[gateway] page ${b.id} exited (${code})`);
    if (children.get(b.id) === entry) children.delete(b.id);
  });
  ready.catch(() => children.delete(b.id));
  return ready;
}

function stop(id) {
  const c = children.get(id);
  if (!c) return Promise.resolve();
  children.delete(id);
  return new Promise((resolve) => {
    c.proc.once('exit', resolve);
    c.proc.kill('SIGTERM');
    setTimeout(() => { c.proc.kill('SIGKILL'); resolve(); }, 5000);
  });
}

// ---- routing ----
function route(url) {
  const m = /^\/b\/([a-z0-9-]+)(\/.*)?$/.exec(url.split('?')[0]);
  const q = url.includes('?') ? url.slice(url.indexOf('?')) : '';
  if (m) return { id: m[1], rest: (m[2] || '/') + q, prefixed: true, bare: !m[2] };
  return { id: 'main', rest: url, prefixed: false };
}

function sendJson(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const publicBoard = (b) => ({ id: b.id, title: b.title, createdAt: b.createdAt, url: `/b/${b.id}/` });

async function boardsApi(req, res, id) {
  try {
    if (!id && req.method === 'GET') return sendJson(res, 200, { boards: reg.boards.map(publicBoard) });
    if (!id && req.method === 'POST') {
      const { title } = await readBody(req);
      const t = String(title || '').trim().slice(0, 80);
      if (!t) return sendJson(res, 400, { error: 'title is required' });
      const b = { id: newId(t), title: t, port: nextPort(), createdAt: new Date().toISOString() };
      reg.boards.push(b); saveReg();
      return sendJson(res, 201, publicBoard(b));
    }
    const b = id && find(id);
    if (!b) return sendJson(res, 404, { error: 'no such page' });
    if (req.method === 'PATCH') {
      const { title } = await readBody(req);
      const t = String(title || '').trim().slice(0, 80);
      if (!t) return sendJson(res, 400, { error: 'title is required' });
      b.title = t; saveReg();
      return sendJson(res, 200, publicBoard(b));
    }
    if (req.method === 'DELETE') {
      if (b.id === 'main') return sendJson(res, 400, { error: 'the main page cannot be deleted' });
      await stop(b.id);
      const trash = path.join(BASE, 'trash', `${b.id}-${Date.now()}`);
      fs.mkdirSync(path.dirname(trash), { recursive: true });
      if (fs.existsSync(dataDir(b))) fs.renameSync(dataDir(b), trash);
      fs.writeFileSync(path.join(BASE, 'trash', `${path.basename(trash)}.json`), JSON.stringify(b, null, 2));
      reg.boards = reg.boards.filter((x) => x !== b); saveReg();
      return sendJson(res, 200, { deleted: b.id, trash });
    }
    sendJson(res, 405, { error: 'method not allowed' });
  } catch (e) {
    sendJson(res, 500, { error: String(e.message || e) });
  }
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  const pathOnly = url.split('?')[0];
  if (pathOnly === '/') { res.writeHead(302, { location: '/b/main/' }); return res.end(); }
  const bm = /^\/boards(?:\/([a-z0-9-]+))?\/?$/.exec(pathOnly);
  if (bm) return boardsApi(req, res, bm[1]);
  if (pathOnly === '/gateway/health') return sendJson(res, 200, { ok: true, running: [...children.keys()] });

  const r = route(url);
  if (r.prefixed && r.bare) { res.writeHead(301, { location: `/b/${r.id}/` + (url.split('?')[1] ? '?' + url.split('?')[1] : '') }); return res.end(); }
  const b = find(r.id);
  if (!b) {
    res.writeHead(404, { 'content-type': 'text/html' });
    return res.end(`<p style="font-family:sans-serif">No page called "${r.id}". <a href="/b/main/">Open the main page</a>.</p>`);
  }
  try { await start(b); } catch (e) { return sendJson(res, 502, { error: String(e.message || e) }); }
  const up = http.request({ host: '127.0.0.1', port: b.port, method: req.method, path: r.rest, headers: req.headers }, (ur) => {
    res.writeHead(ur.statusCode || 502, ur.headers);
    ur.pipe(res);
  });
  up.on('error', (e) => { if (!res.headersSent) sendJson(res, 502, { error: String(e.message) }); else res.destroy(); });
  req.pipe(up);
});

server.on('upgrade', async (req, socket, head) => {
  const r = route(req.url || '/');
  const b = find(r.id);
  if (!b) return socket.destroy();
  try { await start(b); } catch { return socket.destroy(); }
  const up = net.connect(b.port, '127.0.0.1', () => {
    let h = `${req.method} ${r.rest} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) h += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    up.write(h + '\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
});

async function shutdown() {
  await Promise.all([...children.keys()].map(stop));
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`[gateway] listening on ${HOST}:${PORT}; ${reg.boards.length} pages`);
  start(find('main')).catch((e) => console.error('[gateway] main failed', e));
});
