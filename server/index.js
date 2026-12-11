const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveTicketPriority, migrateServicePriority, insertWaitingTicket } = require('./priority');

// Carrega .env local sem dependência extra. Variáveis já definidas no ambiente vencem.
function loadEnvFile(file) {
  try {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch (e) { console.error('Env load error:', e.message); }
}
loadEnvFile(path.join(__dirname, '..', '.env'));

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/tv",    (req, res) => res.sendFile(path.join(__dirname, "..", "public", "tv.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "..", "public", "admin.html")));

// ── Admin auth ───────────────────────────────────────────────────────────────
// Sem ADMIN_PASSWORD o servidor recusa toda ação de admin (fail closed).
// Não há senha padrão e nada é impresso além do aviso.
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const adminAuthEnabled = ADMIN_PASSWORD.length > 0;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE_NAME = 'qf_admin';
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX = 5;

const sessions = new Map();       // token -> expiresAt (ms)
const loginAttempts = new Map();  // ip -> { count, resetAt }
const adminHandlers = new Map();  // path -> handler (reusado pelos eventos socket)

if (!adminAuthEnabled) {
  console.warn('⚠️  ADMIN_PASSWORD não definida. Ações de administrador estão DESATIVADAS.');
  console.warn('   Defina ADMIN_PASSWORD no ambiente (veja .env.example) para usar o painel admin.');
}

function passwordsMatch(input, expected) {
  const digest = (value) => crypto.createHash('sha256').update(String(value), 'utf8').digest();
  return crypto.timingSafeEqual(digest(input), digest(expected));
}

function pruneSessions() {
  const now = Date.now();
  for (const [token, exp] of sessions) {
    if (exp <= now) sessions.delete(token);
  }
}

function createSession() {
  pruneSessions();
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

function sessionValid(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return false;
  const exp = sessions.get(token);
  if (!exp) return false;
  if (exp <= Date.now()) { sessions.delete(token); return false; }
  return true;
}

function destroySession(token) {
  if (token) sessions.delete(token);
}

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    const key = part.slice(0, i).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(part.slice(i + 1).trim()); }
    catch { out[key] = part.slice(i + 1).trim(); }
  }
  return out;
}

function tokensFromReq(req) {
  const tokens = [];
  const auth = req.headers.authorization || '';
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) tokens.push(auth.slice(7).trim());
  const cookie = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (cookie) tokens.push(cookie);
  return tokens;
}

function requestIsAdmin(req) {
  return tokensFromReq(req).some(sessionValid);
}

function normalizeIp(ip) {
  let host = String(ip || '').trim();
  if (host.startsWith('::ffff:')) host = host.slice(7);
  return host;
}

// O Nginx opcional deste repositório fala com o Node a partir da rede Docker
// (172.16.0.0/12) ou de localhost e coloca o cliente em X-Real-IP. Só esse par
// é tratado como proxy: um cliente em 10/8 ou 192.168/16 não escolhe o próprio
// balde enviando o cabeçalho direto ao Node.
function isTrustedProxyPeer(ip) {
  if (ip === '127.0.0.1' || ip === '::1') return true;
  const lower = ip.toLowerCase();
  if (lower.startsWith('fe80:') || ip.startsWith('169.254.')) return true;
  const match = ip.match(/^172\.(\d+)\./);
  if (!match) return false;
  const second = Number(match[1]);
  return second >= 16 && second <= 31;
}

function forwardedClientIp(req) {
  const real = req.headers['x-real-ip'];
  if (typeof real !== 'string') return '';
  const ip = normalizeIp(real.split(',')[0]);
  if (!ip || ip.length > 64 || !/^[0-9a-f:.]+$/i.test(ip)) return '';
  return ip;
}

function clientIp(req) {
  const remote = normalizeIp((req.socket && req.socket.remoteAddress) || 'unknown');
  if (isTrustedProxyPeer(remote)) {
    const forwarded = forwardedClientIp(req);
    if (forwarded) return forwarded;
  }
  return remote;
}

function loginFailureLimited(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now >= rec.resetAt) return false;
  return rec.count >= LOGIN_MAX;
}

function recordLoginFailure(ip) {
  const now = Date.now();
  let rec = loginAttempts.get(ip);
  if (!rec || now >= rec.resetAt) {
    rec = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(ip, rec);
  }
  rec.count += 1;
  if (loginAttempts.size > 2000) {
    for (const [key, value] of loginAttempts) {
      if (now >= value.resetAt) loginAttempts.delete(key);
    }
  }
}

function cookieSuffix(req, maxAge) {
  const secure = !!(req.secure || req.headers['x-forwarded-proto'] === 'https');
  return [
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${maxAge}`,
    secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

function setSessionCookie(req, res, token) {
  res.append('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; ${cookieSuffix(req, Math.floor(SESSION_TTL_MS / 1000))}`);
}

function clearSessionCookie(req, res) {
  res.append('Set-Cookie', `${COOKIE_NAME}=; ${cookieSuffix(req, 0)}`);
}

function requireAdmin(req, res, next) {
  if (!adminAuthEnabled) {
    return res.status(503).json({ error: 'Ações de administrador desativadas: defina ADMIN_PASSWORD.' });
  }
  if (!requestIsAdmin(req)) {
    return res.status(401).json({ error: 'Não autorizado' });
  }
  next();
}

function adminRoute(path, handler) {
  adminHandlers.set(path, handler);
  app.post(path, requireAdmin, handler);
}

function runHandler(handler, body) {
  return new Promise((resolve) => {
    let statusCode = 200;
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve({ status: statusCode, body: payload });
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { finish(payload); return this; },
      set() { return this; },
      append() { return this; },
    };
    const req = { body: body && typeof body === 'object' ? body : {}, headers: {} };
    try {
      const ret = handler(req, res);
      if (ret && typeof ret.then === 'function') {
        ret.then(() => { if (!settled) finish({ ok: true }); }, (e) => finish({ error: e.message }));
      }
    } catch (e) {
      statusCode = 500;
      finish({ error: e.message });
    }
  });
}

const ADMIN_SOCKET_ACTIONS = {
  ticket: '/api/ticket',
  'issue-ticket': '/api/ticket',
  'call-next': '/api/call-next',
  done: '/api/done',
  skip: '/api/skip',
  recall: '/api/recall',
  config: '/api/config',
  services: '/api/services',
  counters: '/api/counters',
  reset: '/api/reset',
  'sound-config': '/api/sound-config',
};

function tokensFromHandshake(socket) {
  const tokens = [];
  const auth = (socket.handshake && socket.handshake.auth) || {};
  if (typeof auth.token === 'string' && auth.token) tokens.push(auth.token);
  const header = (socket.handshake.headers && socket.handshake.headers.authorization) || '';
  if (typeof header === 'string' && header.startsWith('Bearer ')) tokens.push(header.slice(7).trim());
  const cookieHeader = socket.handshake.headers && socket.handshake.headers.cookie;
  const cookie = parseCookies(cookieHeader)[COOKIE_NAME];
  if (cookie) tokens.push(cookie);
  return tokens;
}

function applySocketAuth(socket, extraToken) {
  const tokens = tokensFromHandshake(socket);
  if (extraToken) tokens.unshift(extraToken);
  const token = tokens.find(sessionValid) || '';
  socket.data.token = token;
  socket.data.admin = !!token;
  return socket.data.admin;
}

// ── Persistence ─────────────────────────────────────────────────────────────
const DATA_FILE = path.join(__dirname, '..', 'data', 'state.json');

const DEFAULT_STATE = {
  orgName: 'UNIDADE DE ATENDIMENTO',
  orgSubtitle: 'Bem-vindo',
  theme: 'dark-blue',
  services: [
    { id: 'A', name: 'Geral',        letter: 'A', color: '#00C6FF' },
    { id: 'B', name: 'Preferencial', letter: 'B', color: '#FFB300', priority: true },
    { id: 'C', name: 'Exames',       letter: 'C', color: '#00E676' },
    { id: 'D', name: 'Retorno',      letter: 'D', color: '#FF7043' },
  ],
  counters: [
    { id: 1, name: 'Guichê 01', status: 'available', currentTicket: null, operator: '' },
    { id: 2, name: 'Guichê 02', status: 'available', currentTicket: null, operator: '' },
    { id: 3, name: 'Guichê 03', status: 'closed',    currentTicket: null, operator: '' },
  ],
  queue: [],
  history: [],
  sequences: {},
  lastCalled: null,
  lastCalledCounter: null,
  lastCalledService: null,
  callLog: [],         // last 10 calls for TV display
  stats: {
    totalToday: 0,
    avgWaitMin: 0,
    peakHour: null,
  },
  sound: {
    enabled: true,
    chime: 'default',   // 'default' | 'ding' | 'beep' | 'fanfare' | 'custom'
    volume: 80,         // 0-100
    customUrl: '',      // URL externa de áudio (mp3, wav, ogg)
  }
};

function loadState() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const loaded = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      try {
        if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)
            && migrateServicePriority(loaded.services, DEFAULT_STATE.services)) {
          fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
          fs.writeFileSync(DATA_FILE, JSON.stringify(loaded, null, 2));
        }
      } catch (e) { console.error('State migrate error:', e.message); }
      return loaded;
    }
  } catch (e) { console.error('State load error:', e.message); }
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
  } catch (e) { console.error('State save error:', e.message); }
}

let state = loadState();

function broadcast() {
  io.emit('state', sanitizeForClient(state));
  saveState();
}

function sanitizeForClient(s) {
  return JSON.parse(JSON.stringify(s)); // deep clone
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function pad(n) { return String(n).padStart(3, '0'); }
function nowTime() {
  return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function nowFull() { return new Date().toISOString(); }

function getService(id) { return state.services.find(s => s.id === id); }
function getCounter(id) { return state.counters.find(c => c.id === id); }

// ── REST API ─────────────────────────────────────────────────────────────────

app.post('/api/login', (req, res) => {
  const ip = clientIp(req);
  if (loginFailureLimited(ip)) {
    res.set('Retry-After', '60');
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
  }
  if (!adminAuthEnabled) {
    return res.status(503).json({ error: 'Autenticação não configurada. Defina a variável ADMIN_PASSWORD.' });
  }
  const password = req.body && typeof req.body.password === 'string' ? req.body.password : '';
  if (!password || password.length > 1024 || !passwordsMatch(password, ADMIN_PASSWORD)) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: 'Senha incorreta' });
  }
  const token = createSession();
  setSessionCookie(req, res, token);
  res.json({ ok: true, token, expiresIn: Math.floor(SESSION_TTL_MS / 1000) });
});

app.post('/api/logout', (req, res) => {
  for (const token of tokensFromReq(req)) destroySession(token);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/session', (req, res) => {
  if (!adminAuthEnabled) {
    return res.status(503).json({ error: 'Autenticação não configurada. Defina a variável ADMIN_PASSWORD.' });
  }
  if (!requestIsAdmin(req)) return res.status(401).json({ error: 'Não autorizado' });
  res.json({ ok: true });
});

// Current full state (leitura pública: TV e painel)
app.get('/api/state', (req, res) => res.json(sanitizeForClient(state)));

// Issue ticket
adminRoute('/api/ticket', (req, res) => {
  const { serviceId, priority = false, name = '' } = req.body;
  const svc = getService(serviceId);
  if (!svc) return res.status(400).json({ error: 'Serviço inválido' });

  if (!state.sequences[svc.letter]) state.sequences[svc.letter] = 0;
  state.sequences[svc.letter]++;

  const code = svc.letter + pad(state.sequences[svc.letter]);
  const isPriority = resolveTicketPriority(priority, svc);
  const ticket = {
    id: Date.now(),
    code,
    serviceId,
    serviceName: svc.name,
    priority: isPriority,
    name: name.trim(),
    status: 'waiting',
    issuedAt: nowTime(),
    issuedTs: nowFull(),
    calledAt: null,
    doneAt: null,
    counterId: null,
  };

  insertWaitingTicket(state.queue, ticket);

  state.stats.totalToday++;
  broadcast();
  res.json({ ticket });
});

// Call next for a counter
adminRoute('/api/call-next', (req, res) => {
  const { counterId } = req.body;
  const counter = getCounter(counterId);
  if (!counter) return res.status(400).json({ error: 'Guichê inválido' });
  if (counter.status === 'closed') return res.status(400).json({ error: 'Guichê fechado' });

  // Finish current if any
  if (counter.currentTicket) {
    const cur = state.queue.find(t => t.code === counter.currentTicket && t.status === 'serving');
    if (cur) {
      cur.status = 'done';
      cur.doneAt = nowTime();
      pushHistory(cur);
    }
    counter.currentTicket = null;
  }

  const next = state.queue.find(t => t.status === 'waiting');
  if (!next) {
    counter.status = 'available';
    broadcast();
    return res.status(404).json({ error: 'Fila vazia' });
  }

  next.status = 'serving';
  next.calledAt = nowTime();
  next.counterId = counterId;
  counter.currentTicket = next.code;
  counter.status = 'busy';
  state.lastCalled = next.code;
  state.lastCalledCounter = counter.name;
  state.lastCalledService = next.serviceName;

  // Track call log for TV
  state.callLog.unshift({ code: next.code, counter: counter.name, service: next.serviceName, at: nowTime() });
  state.callLog = state.callLog.slice(0, 8);

  broadcast();
  res.json({ ticket: next, counter });
});

// Finish a ticket (mark as done)
adminRoute('/api/done', (req, res) => {
  const { code } = req.body;
  const ticket = state.queue.find(t => t.code === code);
  if (!ticket) return res.status(404).json({ error: 'Senha não encontrada' });

  ticket.status = 'done';
  ticket.doneAt = nowTime();
  pushHistory(ticket);

  const counter = state.counters.find(c => c.currentTicket === code);
  if (counter) { counter.currentTicket = null; counter.status = 'available'; }

  broadcast();
  res.json({ ok: true });
});

// Skip / no-show
adminRoute('/api/skip', (req, res) => {
  const { code } = req.body;
  const ticket = state.queue.find(t => t.code === code);
  if (!ticket) return res.status(404).json({ error: 'Senha não encontrada' });

  ticket.status = 'skipped';
  ticket.doneAt = nowTime();
  pushHistory(ticket);

  const counter = state.counters.find(c => c.currentTicket === code);
  if (counter) { counter.currentTicket = null; counter.status = 'available'; }

  broadcast();
  res.json({ ok: true });
});

// Re-call (call same ticket again on TV)
adminRoute('/api/recall', (req, res) => {
  const { code } = req.body;
  const ticket = state.queue.find(t => t.code === code && t.status === 'serving');
  if (!ticket) return res.status(404).json({ error: 'Senha não em atendimento' });
  const counter = state.counters.find(c => c.currentTicket === code);
  state.lastCalled = ticket.code;
  state.lastCalledCounter = counter ? counter.name : '';
  state.lastCalledService = ticket.serviceName;
  broadcast();
  res.json({ ok: true });
});

// Update config (orgName, services, counters)
adminRoute('/api/config', (req, res) => {
  const { orgName, orgSubtitle, theme } = req.body;
  if (orgName !== undefined) state.orgName = orgName;
  if (orgSubtitle !== undefined) state.orgSubtitle = orgSubtitle;
  if (theme !== undefined) state.theme = theme;
  broadcast();
  res.json({ ok: true });
});

// Add / remove service
adminRoute('/api/services', (req, res) => {
  const { action, service } = req.body;
  if (action === 'add') {
    if (!service || typeof service !== 'object')
      return res.status(400).json({ error: 'Serviço inválido' });
    const next = { ...service, priority: service.priority === true };
    if (state.services.find(s => s.id === next.id || s.name === next.name))
      return res.status(400).json({ error: 'Serviço já existe' });
    state.services.push(next);
  } else if (action === 'remove') {
    state.services = state.services.filter(s => s.id !== service.id);
  }
  broadcast();
  res.json({ ok: true });
});

// Add / remove / update counter
adminRoute('/api/counters', (req, res) => {
  const { action, counter } = req.body;
  if (action === 'add') {
    state.counters.push({ ...counter, currentTicket: null });
  } else if (action === 'remove') {
    state.counters = state.counters.filter(c => c.id !== counter.id);
  } else if (action === 'update') {
    const c = getCounter(counter.id);
    if (c) Object.assign(c, counter);
  }
  broadcast();
  res.json({ ok: true });
});

// Reset day (clear queue, history, sequences)
adminRoute('/api/reset', (req, res) => {
  const { what } = req.body; // 'day' | 'all'
  state.queue = [];
  state.history = [];
  state.callLog = [];
  state.lastCalled = null;
  state.lastCalledCounter = null;
  state.lastCalledService = null;
  state.counters.forEach(c => { c.currentTicket = null; if (c.status === 'busy') c.status = 'available'; });
  if (what === 'all') {
    state.sequences = {};
    state.stats = { totalToday: 0, avgWaitMin: 0, peakHour: null };
  }
  broadcast();
  res.json({ ok: true });
});

function pushHistory(ticket) {
  state.history.unshift({ ...ticket });
  if (state.history.length > 200) state.history = state.history.slice(0, 200);
}

// ── Notícias regionais (Google News RSS, sem chave de API) ─────────────────────
// O servidor busca o RSS (evita CORS no navegador) e devolve JSON enxuto.
// Cache em memória de 10 min por consulta; se o Google falhar, serve o cache antigo.
const NEWS_TTL_MS = 10 * 60 * 1000;
const newsCache = new Map(); // chave -> { ts, items }

function decodeEntities(str) {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function tagText(block, tag) {
  const m = block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? decodeEntities(m[1]).trim() : '';
}

function parseNewsRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) && items.length < 12) {
    const block = m[1];
    let title = tagText(block, 'title');
    const source = tagText(block, 'source');
    // O Google anexa " - Fonte" ao título; removemos para não repetir.
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    if (!title) continue;
    items.push({ title, source, link: tagText(block, 'link'), pubDate: tagText(block, 'pubDate') });
  }
  return items;
}

function cleanPlace(v, max) {
  return String(v || '').replace(/[^\p{L}\p{N} .'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

app.get('/api/news', async (req, res) => {
  const cidade = cleanPlace(req.query.cidade, 60);
  const uf = cleanPlace(req.query.uf, 30);
  const query = cidade ? `${cidade}${uf ? ' ' + uf : ''} when:2d` : 'Brasil when:1d';
  const key = query.toLowerCase();
  const cached = newsCache.get(key);
  if (cached && Date.now() - cached.ts < NEWS_TTL_MS) {
    return res.json({ query, cached: true, items: cached.items });
  }
  try {
    const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(query) +
      '&hl=pt-BR&gl=BR&ceid=BR:pt-419';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (QueueFlow)' } });
    clearTimeout(timer);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const items = parseNewsRss(await r.text());
    if (!items.length) throw new Error('Sem itens no feed');
    if (newsCache.size >= 50) newsCache.delete(newsCache.keys().next().value);
    newsCache.set(key, { ts: Date.now(), items });
    res.json({ query, cached: false, items });
  } catch (e) {
    console.error('News fetch error:', e.message);
    if (cached) return res.json({ query, cached: true, stale: true, items: cached.items });
    res.status(502).json({ error: 'Notícias indisponíveis no momento' });
  }
});

// ── Sound API ─────────────────────────────────────────────────────────────────

// Get current sound config (used by TV on load)
app.get('/api/sound-info', (req, res) => {
  res.json(state.sound || { enabled: true, chime: 'default', volume: 80, customUrl: '' });
});

// Update sound config from Admin — broadcasts to all TVs via socket
adminRoute('/api/sound-config', (req, res) => {
  const { enabled, chime, volume, customUrl } = req.body;
  if (!state.sound) state.sound = { enabled: true, chime: 'default', volume: 80, customUrl: '' };
  if (enabled  !== undefined) state.sound.enabled   = enabled;
  if (chime    !== undefined) state.sound.chime      = chime;
  if (volume   !== undefined) state.sound.volume     = volume;
  if (customUrl !== undefined) state.sound.customUrl = customUrl;
  saveState();
  // Push updated sound config to all connected TVs
  io.emit('sound-config', state.sound);
  res.json({ ok: true, sound: state.sound });
});

// ── Socket.io ─────────────────────────────────────────────────────────────────
// Conexões anônimas (TV, leitura) continuam abertas. Eventos que alteram estado
// exigem sessão de admin válida no handshake, no cookie ou via `authenticate`.
io.on('connection', (socket) => {
  applySocketAuth(socket);
  console.log(`Client connected: ${socket.id}${socket.data.admin ? ' (admin)' : ''}`);
  socket.emit('state', sanitizeForClient(state));
  socket.emit('sound-config', state.sound || { enabled: true, chime: 'default', volume: 80, customUrl: '' });

  socket.on('authenticate', (payload, ack) => {
    if (typeof payload === 'function') { ack = payload; payload = {}; }
    const token = payload && typeof payload.token === 'string' ? payload.token : '';
    const ok = applySocketAuth(socket, token);
    const result = ok ? { ok: true } : { error: 'Não autorizado' };
    if (!ok) socket.emit('admin-error', result);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('deauthenticate', () => {
    socket.data.token = '';
    socket.data.admin = false;
  });

  for (const [event, path] of Object.entries(ADMIN_SOCKET_ACTIONS)) {
    socket.on(event, async (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      const token = payload && typeof payload.token === 'string' ? payload.token : '';
      const allowed = adminAuthEnabled && applySocketAuth(socket, token || socket.data.token);
      if (!allowed) {
        const err = { error: 'Não autorizado' };
        socket.emit('admin-error', err);
        if (typeof ack === 'function') ack(err);
        return;
      }
      const result = await runHandler(adminHandlers.get(path), payload);
      if (result.status >= 400) socket.emit('admin-error', result.body);
      if (typeof ack === 'function') ack({ ...result.body, status: result.status });
    });
  }

  socket.on('disconnect', () => {
    console.log(`Client disconnected: ${socket.id}`);
  });
});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🟢 QueueFlow server running on http://0.0.0.0:${PORT}`);
  console.log(`   TV Display  → http://localhost:${PORT}/tv`);
  console.log(`   Admin Panel → http://localhost:${PORT}/admin`);
  console.log(`   API         → http://localhost:${PORT}/api/state`);
  console.log(adminAuthEnabled
    ? '   Admin auth  → ativa (sessão de 12h; POST e eventos de admin exigem login)'
    : '   Admin auth  → DESATIVADA (defina ADMIN_PASSWORD)');
  console.log('');
});
