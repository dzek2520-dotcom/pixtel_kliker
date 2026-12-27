'use strict';
/**
 * Pixel Clicker 3D — сервер мультиплеерного 3D кликера.
 * - Express раздаёт клиент из /public
 * - WebSocket (ws) держит игроков онлайн: позиции, чат, клики
 * - Прогресс каждого игрока сохраняется в JSON-базу (data/db.json).
 *   На Render укажи DATA_DIR=/var/data и подключи Persistent Disk —
 *   тогда база не сбросится при рестарте. Без диска тоже работает.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const WebSocket = require('ws');

const PORT = process.env.PORT || 10000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------------------------------------------------------------- база
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { players: {}, chat: [] };
try {
  if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
} catch (e) { console.error('Не удалось прочитать базу, начинаю с пустой:', e.message); }
if (!db.players) db.players = {};
if (!db.chat) db.chat = [];

let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  }, 300);
}
process.on('SIGTERM', () => { clearTimeout(saveTimer); try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch {} process.exit(0); });

// ------------------------------------------------------------- экономика
// Единый источник правды на сервере: клиент шлёт только "клик" и "купить id",
// а цену и доход считает сервер — так нельзя накрутить себе золото.
const UPGRADES = {
  finger:   { name: 'Сильный палец',    baseCost: 15,     cps: 0,    click: 1,   icon: '👆' },
  auto:     { name: 'Авто-кликер',      baseCost: 100,    cps: 1,    click: 0,   icon: '🤖' },
  farm:     { name: 'Ферма кристаллов', baseCost: 1100,   cps: 8,    click: 0,   icon: '💎' },
  mine:     { name: 'Шахта',            baseCost: 12000,  cps: 47,   click: 0,   icon: '⛏️' },
  factory:  { name: 'Фабрика',          baseCost: 130000, cps: 260,  click: 0,   icon: '🏭' },
  bank:     { name: 'Банк',             baseCost: 1400000,cps: 1400, click: 0,   icon: '🏦' },
  temple:   { name: 'Храм',             baseCost: 20000000,cps: 7800,click: 0,   icon: '🛕' },
  portal:   { name: 'Портал',           baseCost: 330000000,cps: 44000,click: 0, icon: '🌀' },
};
function upgradeCost(id, owned) { return Math.ceil(UPGRADES[id].baseCost * Math.pow(1.15, owned)); }
function calcStats(p) {
  let click = 1, cps = 0;
  for (const id of Object.keys(UPGRADES)) {
    const n = p.upgrades[id] || 0;
    click += n * UPGRADES[id].click;
    cps += n * UPGRADES[id].cps;
  }
  return { click, cps };
}
function publicPlayer(p) {
  const s = calcStats(p);
  return {
    name: p.name, gold: Math.floor(p.gold), totalClicks: p.totalClicks, totalEarned: Math.floor(p.totalEarned),
    clickPower: s.click, cps: s.cps, upgrades: p.upgrades, color: p.color, x: p.x, z: p.z, level: p.level,
    plot: p.plot || null, treasures: p.treasures || [],
  };
}
const COLORS = ['#ff6b6b','#4ecdc4','#ffd93d','#6bcbff','#95e06c','#c39bff','#ff9f68','#7be0ff'];
// ------------------------------------------------- участки игроков и сокровища
// Мир большой (радиус ~1250). У каждого игрока свой участок 46x46 м на сетке:
// там его кристалл и 3D-постройки. Участки начинаются от радиуса 130 — центр
// острова (главный кристалл, поляна) остаётся общим местом встречи.
const WORLD_R = 1250;
const PLOT_SIZE = 46;
const PLOT_STEP = 58;
const PLOT_MIN_R = 130;
const PLOT_MAX_R = 1150;

function plotCells() {
  const cells = [];
  const maxI = Math.floor(PLOT_MAX_R / PLOT_STEP);
  for (let i = -maxI; i <= maxI; i++) for (let j = -maxI; j <= maxI; j++) {
    const x = i * PLOT_STEP, z = j * PLOT_STEP;
    const d = Math.hypot(x, z);
    if (d >= PLOT_MIN_R && d <= PLOT_MAX_R) cells.push({ x, z });
  }
  // сортируем по расстоянию от центра: первые игроки получают участки ближе к кристаллу
  cells.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  return cells;
}
const PLOT_CELLS = plotCells();

function assignPlot(p) {
  const taken = new Set(Object.values(db.players).map(q => q.plot ? q.plot.x + ',' + q.plot.z : '').filter(Boolean));
  for (const c of PLOT_CELLS) {
    if (!taken.has(c.x + ',' + c.z)) return { x: c.x, z: c.z };
  }
  // если все участки заняты — ставим рядом с последним (игроков больше ~1300: не наш случай)
  const last = PLOT_CELLS[PLOT_CELLS.length - 1];
  return { x: last.x + PLOT_STEP, z: last.z };
}

// Сокровища для исследования: сундуки по всему острову. Каждый игрок может
// собрать каждое по одному разу — сервер хранит список найденных id.
const TREASURES = [];
{
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const spots = [
    // озеро на северо-востоке
    { x: 430, z: -380 }, { x: 520, z: -300 }, { x: 380, z: -470 },
    // пляжи и скалы у воды
    { x: 900, z: 260 }, { x: -780, z: 420 }, { x: -1020, z: -520 }, { x: 250, z: 1050 }, { x: -350, z: -1080 },
    // пальмовые рощи
    { x: -560, z: -240 }, { x: 640, z: 720 }, { x: 90, z: -760 }, { x: -180, z: 820 },
    // дальние холмы
    { x: 820, z: -640 }, { x: -880, z: 90 }, { x: 1080, z: -120 }, { x: -620, z: 760 },
    // вулкан на северо-западе
    { x: -700, z: -700 }, { x: -560, z: -820 }, { x: -830, z: -560 },
    // южный мыс
    { x: 60, z: 1120 }, { x: -240, z: 980 },
    // восточные утёсы
    { x: 1120, z: 480 }, { x: 980, z: 640 },
  ];
  for (const s of spots) TREASURES.push({ id: 't' + TREASURES.length, x: s.x, z: s.z, reward: 150 + Math.floor(rnd() * 850) });
}

function newPlayer(name) {
  const plot = assignPlot({ plot: null });
  return {
    name, passHash: '', gold: 0, totalClicks: 0, totalEarned: 0, upgrades: {},
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    // новичок появляется у себя на участке, лицом к своему кристаллу
    x: plot.x + (Math.random() - 0.5) * 6, z: plot.z + PLOT_SIZE / 2 - 4,
    plot, treasures: [],
    level: 1, lastSeen: Date.now(),
  };
}
const hashPass = (pw) => crypto.createHash('sha256').update(String(pw)).digest('hex');

// --------------------------------------------------------------- express
const app = express();
app.use(express.json({ limit: '32kb' }));
app.use(express.static(PUBLIC_DIR, { maxAge: '1h' }));
app.get('/health', (req, res) => res.json({ ok: true, players: Object.keys(db.players).length, online: clients.size }));
app.get('/api/upgrades', (req, res) => res.json(UPGRADES));

// ------------------------------------------------------------- websocket
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 16 * 1024 });
const clients = new Map(); // ws -> { name, lastClickAt }

function send(ws, obj) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function broadcast(obj, exceptWs) {
  const data = JSON.stringify(obj);
  for (const ws of clients.keys()) if (ws !== exceptWs && ws.readyState === WebSocket.OPEN) ws.send(data);
}
function onlineList() {
  const arr = [];
  for (const c of clients.values()) {
    const p = db.players[c.name];
    if (p) arr.push({ name: p.name, color: p.color, x: p.x, z: p.z, level: p.level, plot: p.plot || null, upgrades: p.upgrades });
  }
  return arr;
}
function leaderboard() {
  return Object.values(db.players)
    .sort((a, b) => b.totalEarned - a.totalEarned)
    .slice(0, 10)
    .map(p => ({ name: p.name, totalEarned: Math.floor(p.totalEarned), level: p.level }));
}

// Пассивный доход: каждые 100 мс начисляем cps * 0.1 всем онлайн-игрокам
setInterval(() => {
  const now = Date.now();
  for (const c of clients.values()) {
    const p = db.players[c.name];
    if (!p) continue;
    const { cps } = calcStats(p);
    if (cps > 0) { const gain = cps * 0.1; p.gold += gain; p.totalEarned += gain; }
    p.lastSeen = now;
  }
  // раз в секунду рассылаем свежие балансы
  if (now % 1000 < 100) {
    for (const [ws, c] of clients.entries()) {
      const p = db.players[c.name];
      if (p) send(ws, { type: 'state', player: publicPlayer(p) });
    }
    saveDb();
  }
}, 100);

wss.on('connection', (ws) => {
  clients.set(ws, { name: null, lastClickAt: 0, lastPosAt: 0 });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const session = clients.get(ws);
    if (!session) return;

    // --- вход / регистрация ---
    if (msg.type === 'auth') {
      const name = String(msg.name || '').trim().slice(0, 16);
      const pass = String(msg.pass || '').slice(0, 64);
      if (!/^[a-zA-Zа-яА-ЯёЁ0-9_ -]+$/.test(name) || name.length < 2) return send(ws, { type: 'error', text: 'Ник: от 2 символов, буквы, цифры, _ и -' });
      if (pass.length < 3) return send(ws, { type: 'error', text: 'Пароль нужен минимум 3 символа (он защищает твой прогресс)' });
      let p = db.players[name];
      if (!p) {
        p = newPlayer(name); p.passHash = hashPass(pass); db.players[name] = p;
      } else if (p.passHash && p.passHash !== hashPass(pass)) {
        return send(ws, { type: 'error', text: 'Неверный пароль для этого ника' });
      }
      // один ник — одно подключение: вытесняем старое
      for (const [otherWs, other] of clients.entries()) {
        if (otherWs !== ws && other.name === name) { send(otherWs, { type: 'error', text: 'Вы вошли с другого устройства' }); otherWs.close(); }
      }
      session.name = name;
      // старые аккаунты без участка получают свой при первом входе
      if (!p.plot) { p.plot = assignPlot(p); p.x = p.plot.x; p.z = p.plot.z + PLOT_SIZE / 2 - 4; }
      if (!p.treasures) p.treasures = [];
      send(ws, { type: 'welcome', player: publicPlayer(p), upgrades: UPGRADES, chat: db.chat.slice(-60), online: onlineList(), leaderboard: leaderboard(), treasures: TREASURES });
      broadcast({ type: 'online', online: onlineList() });
      broadcast({ type: 'system', text: `${name} зашёл на остров! 🏝️` }, ws);
      saveDb();
      return;
    }

    if (!session.name) return send(ws, { type: 'error', text: 'Сначала войди по нику и паролю' });
    const p = db.players[session.name];
    if (!p) return;

    // --- клик по кристаллу ---
    if (msg.type === 'click') {
      const now = Date.now();
      if (now - session.lastClickAt < 45) return; // античит: не чаще ~22 кликов/сек
      session.lastClickAt = now;
      const { click } = calcStats(p);
      p.gold += click; p.totalEarned += click; p.totalClicks += 1;
      const newLevel = 1 + Math.floor(Math.log10(p.totalEarned + 1));
      if (newLevel > p.level) { p.level = newLevel; broadcast({ type: 'system', text: `⭐ ${p.name} прокачался до уровня ${newLevel}!` }); }
      send(ws, { type: 'state', player: publicPlayer(p) });
      return;
    }

    // --- покупка улучшения ---
    if (msg.type === 'buy') {
      const id = String(msg.id || '');
      if (!UPGRADES[id]) return;
      const owned = p.upgrades[id] || 0;
      const cost = upgradeCost(id, owned);
      if (p.gold < cost) return send(ws, { type: 'error', text: 'Не хватает золота' });
      p.gold -= cost; p.upgrades[id] = owned + 1;
      send(ws, { type: 'state', player: publicPlayer(p) });
      broadcast({ type: 'system', text: `🛒 ${p.name} купил «${UPGRADES[id].name}»` }, ws);
      saveDb();
      return;
    }

    // --- позиция игрока на 3D-карте ---
    if (msg.type === 'pos') {
      const now = Date.now();
      if (now - session.lastPosAt < 60) return;
      session.lastPosAt = now;
      const x = Number(msg.x), z = Number(msg.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      p.x = Math.max(-WORLD_R, Math.min(WORLD_R, x));
      p.z = Math.max(-WORLD_R, Math.min(WORLD_R, z));
      broadcast({ type: 'pos', name: p.name, x: p.x, z: p.z }, ws);
      return;
    }

    // --- сокровище: собираем только если игрок реально рядом ---
    if (msg.type === 'treasure') {
      const t = TREASURES.find(tt => tt.id === msg.id);
      if (!t) return;
      if (!p.treasures) p.treasures = [];
      if (p.treasures.includes(t.id)) return send(ws, { type: 'error', text: 'Этот сундук ты уже нашёл 🗺️' });
      const dist = Math.hypot(p.x - t.x, p.z - t.z);
      if (dist > 14) return send(ws, { type: 'error', text: 'Подойди ближе к сундуку, чтобы открыть его' });
      p.treasures.push(t.id);
      p.gold += t.reward; p.totalEarned += t.reward;
      send(ws, { type: 'treasureGot', id: t.id, reward: t.reward });
      send(ws, { type: 'state', player: publicPlayer(p) });
      broadcast({ type: 'system', text: `🗺️ ${p.name} нашёл сокровище (+${t.reward} 💰)` }, ws);
      saveDb();
      return;
    }

    // --- чат ---
    if (msg.type === 'chat') {
      const text = String(msg.text || '').trim().slice(0, 300);
      if (!text) return;
      const entry = { name: p.name, color: p.color, text, ts: Date.now() };
      db.chat.push(entry);
      if (db.chat.length > 200) db.chat = db.chat.slice(-200);
      broadcast({ type: 'chat', ...entry });
      saveDb();
      return;
    }
  });

  ws.on('close', () => {
    const session = clients.get(ws);
    clients.delete(ws);
    if (session && session.name) {
      broadcast({ type: 'online', online: onlineList() });
      broadcast({ type: 'system', text: `${session.name} вышел с острова` });
      saveDb();
    }
  });
});

server.listen(PORT, () => console.log(`Pixel Clicker 3D запущен на порту ${PORT}, база: ${DB_FILE}`));
