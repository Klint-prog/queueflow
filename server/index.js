const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/tv",    (req, res) => res.sendFile(path.join(__dirname, "..", "public", "tv.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "..", "public", "admin.html")));;

// ── Persistence ─────────────────────────────────────────────────────────────
const DATA_FILE = path.join(__dirname, '..', 'data', 'state.json');

const DEFAULT_STATE = {
  orgName: 'UNIDADE DE ATENDIMENTO',
  orgSubtitle: 'Bem-vindo',
  theme: 'dark-blue',
  services: [
    { id: 'A', name: 'Geral',        letter: 'A', color: '#00C6FF' },
    { id: 'B', name: 'Preferencial', letter: 'B', color: '#FFB300' },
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
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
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

// Current full state
app.get('/api/state', (req, res) => res.json(sanitizeForClient(state)));

// Issue ticket
app.post('/api/ticket', (req, res) => {
  const { serviceId, priority = false, name = '' } = req.body;
  const svc = getService(serviceId);
  if (!svc) return res.status(400).json({ error: 'Serviço inválido' });

  if (!state.sequences[svc.letter]) state.sequences[svc.letter] = 0;
  state.sequences[svc.letter]++;

  const code = svc.letter + pad(state.sequences[svc.letter]);
  const ticket = {
    id: Date.now(),
    code,
    serviceId,
    serviceName: svc.name,
    priority,
    name: name.trim(),
    status: 'waiting',
    issuedAt: nowTime(),
    issuedTs: nowFull(),
    calledAt: null,
    doneAt: null,
    counterId: null,
  };

  if (priority) {
    // insert after other priority tickets
    const lastPri = state.queue.reduceRight((acc, t, i) => acc === -1 && t.priority && t.status === 'waiting' ? i : acc, -1);
    state.queue.splice(lastPri + 1, 0, ticket);
  } else {
    state.queue.push(ticket);
  }

  state.stats.totalToday++;
  broadcast();
  res.json({ ticket });
});

// Call next for a counter
app.post('/api/call-next', (req, res) => {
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
app.post('/api/done', (req, res) => {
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
app.post('/api/skip', (req, res) => {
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
app.post('/api/recall', (req, res) => {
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
app.post('/api/config', (req, res) => {
  const { orgName, orgSubtitle, theme } = req.body;
  if (orgName !== undefined) state.orgName = orgName;
  if (orgSubtitle !== undefined) state.orgSubtitle = orgSubtitle;
  if (theme !== undefined) state.theme = theme;
  broadcast();
  res.json({ ok: true });
});

// Add / remove service
app.post('/api/services', (req, res) => {
  const { action, service } = req.body;
  if (action === 'add') {
    if (state.services.find(s => s.id === service.id || s.name === service.name))
      return res.status(400).json({ error: 'Serviço já existe' });
    state.services.push(service);
  } else if (action === 'remove') {
    state.services = state.services.filter(s => s.id !== service.id);
  }
  broadcast();
  res.json({ ok: true });
});

// Add / remove / update counter
app.post('/api/counters', (req, res) => {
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
app.post('/api/reset', (req, res) => {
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
app.post('/api/sound-config', (req, res) => {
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
io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);
  socket.emit('state', sanitizeForClient(state));
  socket.emit('sound-config', state.sound || { enabled: true, chime: 'default', volume: 80, customUrl: '' });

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
  console.log(`   API         → http://localhost:${PORT}/api/state\n`);
});
