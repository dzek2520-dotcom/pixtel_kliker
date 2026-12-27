import * as THREE from 'three';

// ============================================================ состояние
const $ = (id) => document.getElementById(id);
const fmt = (n) => {
  n = Math.floor(n);
  if (n < 1000) return '' + n;
  const units = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi'];
  let u = 0; let v = n;
  while (v >= 1000 && u < units.length - 1) { v /= 1000; u++; }
  return v.toFixed(v >= 100 ? 0 : 1) + units[u];
};

let me = null;              // мой публичный профиль с сервера
let upgradesDef = {};       // определения улучшений с сервера
let myName = '';
const remotePlayers = new Map(); // name -> {group, nameSprite, x, z, tx, tz}

// ============================================================ сеть
const wsProto = location.protocol === 'https:' ? 'wss://' : 'ws://';
const ws = new WebSocket(wsProto + location.host);

let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function showError(text) {
  if (!me) { $('login-error').textContent = text; }
  else toast('⚠️ ' + text);
}
function addChat(entry) {
  const log = $('chat-log');
  const div = document.createElement('div');
  if (entry.system) { div.className = 'sys'; div.textContent = entry.text; }
  else {
    const nick = document.createElement('span');
    nick.className = 'nick'; nick.style.color = entry.color || '#fff';
    nick.textContent = entry.name + ': ';
    div.appendChild(nick);
    div.appendChild(document.createTextNode(entry.text));
  }
  log.appendChild(div);
  while (log.children.length > 80) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
}
function renderShop() {
  const list = $('shop-list');
  list.innerHTML = '';
  for (const [id, u] of Object.entries(upgradesDef)) {
    const owned = me ? (me.upgrades[id] || 0) : 0;
    const cost = Math.ceil(u.baseCost * Math.pow(1.15, owned));
    const btn = document.createElement('button');
    btn.className = 'shop-item';
    btn.disabled = !me || me.gold < cost;
    const gain = u.cps > 0 ? `+${fmt(u.cps)}/сек` : `+${fmt(u.click)} за клик`;
    btn.innerHTML = `<div class="icon">${u.icon}</div>
      <div class="info"><div class="name">${u.name}</div><div class="desc">${gain}</div></div>
      <div><div class="cost">${fmt(cost)} 💰</div><div class="owned">у тебя: ${owned}</div></div>`;
    btn.onclick = () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'buy', id })); };
    list.appendChild(btn);
  }
}
function renderOnline(list) {
  const el = $('online-list');
  el.innerHTML = '';
  for (const p of list) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span class="dot" style="background:${p.color}"></span><span>${p.name}</span><span class="lvl">ур. ${p.level}</span>`;
    el.appendChild(row);
  }
}
function renderLeaderboard(list) {
  const el = $('leader-list');
  el.innerHTML = '';
  list.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'row';
    const medal = ['🥇','🥈','🥉'][i] || `${i + 1}.`;
    row.innerHTML = `<span class="pos">${medal}</span><span>${p.name}</span><span class="amt">${fmt(p.totalEarned)} 💰</span>`;
    el.appendChild(row);
  });
}
function applyState(player) {
  const wasGold = me ? me.gold : 0;
  me = player;
  myName = player.name;
  $('gold-val').textContent = fmt(player.gold);
  $('cps-val').textContent = fmt(player.cps);
  $('click-val').textContent = '+' + fmt(player.clickPower);
  $('me-name').textContent = player.name + ' · ур. ' + player.level;
  $('me-dot').style.background = player.color;
  renderShop();
  if (player.gold < wasGold) { /* покупка — ничего особенного */ }
}
function enterGame(data) {
  upgradesDef = data.upgrades || {};
  applyState(data.player);
  $('login-overlay').style.display = 'none';
  for (const id of ['topbar','shop','chatbox','onlinebox','leaderbox','hint','teleport-box']) $(id).style.display = '';
  $('shop').style.display = '';
  $('chat-log').innerHTML = '';
  (data.chat || []).forEach(e => addChat(e));
  renderOnline(data.online || []);
  renderLeaderboard(data.leaderboard || []);
  // мир: сокровища и участки игроков
  if (data.treasures) buildTreasures(data.treasures);
  refreshTreasures();
  if (data.player.plot) ensurePlotVisual(data.player.name, data.player.plot, data.player.color, data.player.upgrades, true);
  (data.online || []).forEach(p => { if (p.plot) ensurePlotVisual(p.name, p.plot, p.color, p.upgrades, false); });
  // ставим себя на карту
  camTarget.x = data.player.x; camTarget.z = data.player.z;
  setMyMarker(data.player.x, data.player.z, data.player.color);
  toast(`Добро пожаловать на остров, ${data.player.name}! Это твой участок — кликай свой кристалл 💎`);
}

ws.onmessage = (ev) => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }
  switch (msg.type) {
    case 'welcome': enterGame(msg); break;
    case 'state': if (me) { applyState(msg.player); syncMyBuildings(); } break;
    case 'error': showError(msg.text); break;
    case 'chat': addChat(msg); break;
    case 'system': addChat({ system: true, text: msg.text }); break;
    case 'treasureGot': {
      toast(`🎁 Сокровище открыто! +${fmt(msg.reward)} 💰`);
      refreshTreasures();
      break;
    }
    case 'online': renderOnline(msg.online); break;
    case 'pos': {
      const rp = remotePlayers.get(msg.name);
      if (rp) { rp.tx = msg.x; rp.tz = msg.z; }
      break;
    }
  }
};
ws.onclose = () => { if (me) toast('🔌 Соединение потеряно. Обнови страницу, чтобы переподключиться.'); };
ws.onerror = () => { if (!me) $('login-error').textContent = 'Не удалось подключиться к серверу. Проверь интернет и обнови страницу.'; };

// вход
function doLogin() {
  const name = $('login-name').value.trim();
  const pass = $('login-pass').value;
  if (name.length < 2) return showError('Ник слишком короткий (минимум 2 символа)');
  if (pass.length < 3) return showError('Пароль нужен минимум 3 символа');
  $('login-error').textContent = '';
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'auth', name, pass }));
  else $('login-error').textContent = 'Соединение ещё устанавливается… подожди секунду и нажми ещё раз';
}
$('login-btn').onclick = doLogin;
$('login-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chat-input').value.trim();
  if (!text) return;
  $('chat-input').value = '';
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'chat', text }));
});

// телепорты: домой на свой участок и к главному кристаллу
function teleportTo(x, z) {
  camTarget.x = x; camTarget.z = z;
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'pos', x: Math.round(x), z: Math.round(z) }));
}
$('tp-home').onclick = () => { if (me && me.plot) { teleportTo(me.plot.x, me.plot.z + PLOT_SIZE / 2 - 4); toast('🏠 Ты на своём участке'); } };
$('tp-center').onclick = () => { teleportTo(0, 22); toast('💎 Главный кристалл в центре острова'); };

// ============================================================ 3D сцена
const canvas = $('game-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87ceeb);
scene.fog = new THREE.Fog(0xa8d8f0, 320, 1600);

const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 4000);

const hemi = new THREE.HemisphereLight(0xcfeeff, 0x8a7a5a, 0.95);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d8, 1.9);
sun.position.set(120, 180, 80);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -220; sun.shadow.camera.right = 220;
sun.shadow.camera.top = 220; sun.shadow.camera.bottom = -220;
sun.shadow.camera.far = 900;
scene.add(sun);
scene.add(new THREE.AmbientLight(0xffffff, 0.25));

// ---------- материалы в приятной низкополигональной гамме ----------
const M = {
  sand:  new THREE.MeshStandardMaterial({ color: 0xf2ddae, flatShading: true, roughness: 1 }),
  grass: new THREE.MeshStandardMaterial({ color: 0x7ecb6a, flatShading: true, roughness: 1 }),
  grass2:new THREE.MeshStandardMaterial({ color: 0x63b954, flatShading: true, roughness: 1 }),
  rock:  new THREE.MeshStandardMaterial({ color: 0x9aa3ab, flatShading: true, roughness: 1 }),
  rockDark: new THREE.MeshStandardMaterial({ color: 0x5a5f66, flatShading: true, roughness: 1 }),
  lava:  new THREE.MeshStandardMaterial({ color: 0xff5a1f, emissive: 0xff3d00, emissiveIntensity: 1.4, flatShading: true }),
  path:  new THREE.MeshStandardMaterial({ color: 0xd9c08a, flatShading: true, roughness: 1 }),
  wood:  new THREE.MeshStandardMaterial({ color: 0xa9743f, flatShading: true, roughness: 1 }),
  woodDark: new THREE.MeshStandardMaterial({ color: 0x7a4f26, flatShading: true, roughness: 1 }),
  metal: new THREE.MeshStandardMaterial({ color: 0xb8c4cc, flatShading: true, roughness: 0.35, metalness: 0.7 }),
  brick: new THREE.MeshStandardMaterial({ color: 0xc96f5a, flatShading: true, roughness: 1 }),
  marble:new THREE.MeshStandardMaterial({ color: 0xf2ede2, flatShading: true, roughness: 0.8 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x9fdcff, flatShading: true, roughness: 0.15, metalness: 0.2, transparent: true, opacity: 0.75 }),
  chest: new THREE.MeshStandardMaterial({ color: 0x8a5a33, flatShading: true, roughness: 0.9 }),
  trunk: new THREE.MeshStandardMaterial({ color: 0x8a5a33, flatShading: true, roughness: 1 }),
  leaf:  new THREE.MeshStandardMaterial({ color: 0x3f9e4d, flatShading: true, roughness: 1 }),
  leaf2: new THREE.MeshStandardMaterial({ color: 0x55b866, flatShading: true, roughness: 1 }),
  water: new THREE.MeshStandardMaterial({ color: 0x3aa7d6, transparent: true, opacity: 0.82, roughness: 0.35, metalness: 0.1, flatShading: true }),
  cloud: new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: 1, transparent: true, opacity: 0.92 }),
  crystal: new THREE.MeshStandardMaterial({ color: 0x7be0ff, emissive: 0x1a7fae, emissiveIntensity: 0.7, flatShading: true, roughness: 0.15, metalness: 0.25, transparent: true, opacity: 0.95 }),
  gold:  new THREE.MeshStandardMaterial({ color: 0xffd93d, emissive: 0x8a6500, emissiveIntensity: 0.35, flatShading: true, roughness: 0.4, metalness: 0.5 }),
};
function rand(a, b) { return a + Math.random() * (b - a); }
// deterministic pseudo-random for world decoration (same island for everyone)
let _seed = 1234567;
function srand() { _seed = (_seed * 1103515245 + 12345) % 2147483648; return _seed / 2147483648; }
function srange(a, b) { return a + srand() * (b - a); }

// ---------- остров: ОГРОМНЫЙ, радиус ~1250. Биомы для исследования ----------
const island = new THREE.Group();
scene.add(island);

// пальмы
function makePalm(x, z, s) {
  const g = new THREE.Group();
  const trunkH = rand(6, 9) * s;
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.32 * s, 0.5 * s, trunkH, 6), M.trunk);
  trunk.position.y = trunkH / 2;
  trunk.rotation.z = rand(-0.12, 0.12);
  trunk.castShadow = true;
  g.add(trunk);
  const topX = -Math.sin(trunk.rotation.z) * trunkH;
  for (let i = 0; i < 6; i++) {
    const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.7 * s, 4.2 * s, 4), Math.random() < 0.5 ? M.leaf : M.leaf2);
    const a = (i / 6) * Math.PI * 2;
    leaf.position.set(topX + Math.cos(a) * 1.7 * s, trunkH + 0.4 * s, Math.sin(a) * 1.7 * s);
    leaf.rotation.set(Math.sin(a) * 1.15, 0, -Math.cos(a) * 1.15);
    leaf.castShadow = true;
    g.add(leaf);
  }
  g.position.set(x, 3.5, z);
  g.rotation.y = rand(0, Math.PI * 2);
  return g;
}
for (let i = 0; i < 90; i++) {
  const ang = rand(0, Math.PI * 2), dist = rand(45, 455);
  const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
  if (Math.hypot(x, z) < 42) continue; // поляна в центре свободна
  island.add(makePalm(x, z, rand(0.8, 1.3)));
}
// --- большой мир (радиус 1250): вместо старого кольца 45..455 выше — пальмы по пляжам ---
for (let i = 0; i < 260; i++) {
  const ang = srange(0, Math.PI * 2), dist = srange(1020, 1215);
  const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
  island.add(makePalm(x, z, srange(0.9, 1.5)));
}
// пальмовые рощи в биомах
for (const [cx, cz] of [[-560, -240], [640, 720], [90, -760], [-180, 820], [430, -380]]) {
  for (let i = 0; i < 14; i++) {
    const x = cx + srange(-90, 90), z = cz + srange(-90, 90);
    if (Math.hypot(x, z) > 1200) continue;
    island.add(makePalm(x, z, srange(0.9, 1.4)));
  }
}
// холмы большого мира
for (let i = 0; i < 60; i++) {
  const r = srange(18, 70);
  const hill = new THREE.Mesh(new THREE.SphereGeometry(r, 7, 5), srand() < 0.5 ? M.grass : M.grass2);
  const ang = srange(0, Math.PI * 2), dist = srange(80, 1150);
  hill.position.set(Math.cos(ang) * dist, -r * 0.5, Math.sin(ang) * dist);
  hill.scale.y = srange(0.3, 0.55);
  hill.receiveShadow = true; hill.castShadow = true;
  island.add(hill);
}
// скалы большого мира
for (let i = 0; i < 110; i++) {
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(srange(1.5, 6), 0), srand() < 0.4 ? M.rockDark : M.rock);
  const ang = srange(0, Math.PI * 2), dist = srange(40, 1200);
  rock.position.set(Math.cos(ang) * dist, srange(2, 5), Math.sin(ang) * dist);
  rock.rotation.set(srange(0, 3), srange(0, 3), srange(0, 3));
  rock.castShadow = true; rock.receiveShadow = true;
  island.add(rock);
}
// === ВУЛКАН на северо-западе (-700,-700): конус, кратер с лавой, потоки лавы ===
{
  const vx = -700, vz = -700;
  const cone = new THREE.Mesh(new THREE.CylinderGeometry(38, 150, 95, 10), M.rockDark);
  cone.position.set(vx, 42, vz);
  cone.castShadow = true; cone.receiveShadow = true;
  island.add(cone);
  const lavaLake = new THREE.Mesh(new THREE.CircleGeometry(30, 10), M.lava);
  lavaLake.rotation.x = -Math.PI / 2;
  lavaLake.position.set(vx, 90.5, vz);
  island.add(lavaLake);
  for (let i = 0; i < 5; i++) {
    const flow = new THREE.Mesh(new THREE.BoxGeometry(7, 1.2, 95), M.lava);
    const a = (i / 5) * Math.PI * 2 + 0.4;
    flow.position.set(vx + Math.cos(a) * 95, 22, vz + Math.sin(a) * 95);
    flow.rotation.y = -a + Math.PI / 2;
    flow.rotation.x = 0.42;
    island.add(flow);
  }
  for (let i = 0; i < 26; i++) {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(srange(2, 7), 0), M.rockDark);
    const a = srange(0, Math.PI * 2), d = srange(120, 230);
    rock.position.set(vx + Math.cos(a) * d, srange(2, 6), vz + Math.sin(a) * d);
    rock.rotation.set(srange(0, 3), srange(0, 3), srange(0, 3));
    rock.castShadow = true;
    island.add(rock);
  }
}
// === ОЗЕРО на северо-востоке (430,-380) ===
{
  const lakeBed = new THREE.Mesh(new THREE.CylinderGeometry(115, 95, 4, 20), M.sand);
  lakeBed.position.set(430, 3.0, -380);
  lakeBed.receiveShadow = true;
  island.add(lakeBed);
  const lakeWater = new THREE.Mesh(new THREE.CircleGeometry(100, 20), new THREE.MeshStandardMaterial({ color: 0x5fc8e8, transparent: true, opacity: 0.85, roughness: 0.25, flatShading: true }));
  lakeWater.rotation.x = -Math.PI / 2;
  lakeWater.position.set(430, 5.6, -380);
  island.add(lakeWater);
}
// === дороги-тропинки от центра к биомам ===
for (const [tx, tz] of [[430, -380], [-700, -700], [900, 260], [-780, 420], [60, 1120], [1120, 480], [-1020, -520], [250, 1050]]) {
  const len = Math.hypot(tx, tz);
  const road = new THREE.Mesh(new THREE.BoxGeometry(6, 0.5, len), M.path);
  road.position.set(tx / 2, 4.85, tz / 2);
  road.rotation.y = Math.atan2(tx, tz);
  road.receiveShadow = true;
  island.add(road);
}
// пляжный песок по краю острова
{
  const beach = new THREE.Mesh(new THREE.CylinderGeometry(1245, 1170, 5, 64), M.sand);
  beach.position.y = 0.8;
  beach.receiveShadow = true;
  island.add(beach);
  const land = new THREE.Mesh(new THREE.CylinderGeometry(1160, 1220, 6, 64), M.grass);
  land.position.y = 1.6;
  land.receiveShadow = true; land.castShadow = true;
  island.add(land);
}
// цветы и кусты
for (let i = 0; i < 520; i++) {
  const ang = srange(0, Math.PI * 2), dist = srange(35, 1180);
  const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
  if (Math.hypot(x, z) < 30) continue;
  const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(srange(0.7, 1.8), 0), srand() < 0.5 ? M.leaf2 : M.leaf);
  bush.position.set(x, srange(4, 5.2), z);
  bush.castShadow = true;
  island.add(bush);
}
// деревья обычные
function makeTree(x, z) {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.6, 3.4, 6), M.trunk);
  trunk.position.y = 1.7; trunk.castShadow = true;
  g.add(trunk);
  const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(2.2, 3.2), 0), Math.random() < 0.5 ? M.leaf : M.leaf2);
  crown.position.y = rand(4.2, 5.2); crown.castShadow = true;
  g.add(crown);
  g.position.set(x, 3.5, z);
  return g;
}
for (let i = 0; i < 260; i++) {
  const ang = srange(0, Math.PI * 2), dist = srange(60, 1150);
  const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
  if (Math.hypot(x, z) < 45) continue;
  if (Math.hypot(x + 700, z + 700) < 200) continue; // вулкан голый
  if (Math.hypot(x - 430, z + 380) < 130) continue; // озеро
  island.add(makeTree(x, z));
}

// океан
const ocean = new THREE.Mesh(new THREE.CircleGeometry(3200, 48), M.water);
ocean.rotation.x = -Math.PI / 2;
ocean.position.y = 0.6;
scene.add(ocean);

// облака
const clouds = [];
for (let i = 0; i < 34; i++) {
  const g = new THREE.Group();
  const n = 3 + Math.floor(rand(0, 3));
  for (let j = 0; j < n; j++) {
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(3, 7), 0), M.cloud);
    puff.position.set(j * rand(3, 5) - n * 2, rand(-0.8, 0.8), rand(-2, 2));
    puff.scale.y = 0.55;
    g.add(puff);
  }
  g.position.set(rand(-1500, 1500), rand(60, 110), rand(-1500, 1500));
  scene.add(g);
  clouds.push(g);
}

// ---------- главный кристалл (кликер) ----------
const crystalGroup = new THREE.Group();
const crystalMain = new THREE.Mesh(new THREE.OctahedronGeometry(5, 0), M.crystal);
crystalMain.scale.y = 1.7;
crystalMain.position.y = 9;
crystalMain.castShadow = true;
crystalGroup.add(crystalMain);
for (let i = 0; i < 5; i++) {
  const shard = new THREE.Mesh(new THREE.OctahedronGeometry(rand(1, 1.8), 0), M.crystal);
  const a = (i / 5) * Math.PI * 2;
  shard.position.set(Math.cos(a) * rand(4.5, 6.5), rand(4.5, 6.5), Math.sin(a) * rand(4.5, 6.5));
  shard.scale.y = 1.8;
  shard.castShadow = true;
  crystalGroup.add(shard);
}
const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 8, 3, 8), M.rock);
pedestal.position.y = 1.5;
pedestal.castShadow = true; pedestal.receiveShadow = true;
crystalGroup.add(pedestal);
const ringGold = new THREE.Mesh(new THREE.TorusGeometry(7.6, 0.35, 8, 40), M.gold);
ringGold.rotation.x = Math.PI / 2;
ringGold.position.y = 3.2;
crystalGroup.add(ringGold);
crystalGroup.position.set(0, 3.5, 0);
scene.add(crystalGroup);

const crystalLight = new THREE.PointLight(0x66d9ff, 60, 60, 1.8);
crystalLight.position.set(0, 13, 0);
scene.add(crystalLight);

// ============================================================ участки игроков и постройки
// У каждого игрока свой участок 46x46: огороженный двор, личный кристалл в центре
// и 3D-модельки построек, которые появляются при покупке улучшений.
const PLOT_SIZE = 46;
const plotVisuals = new Map(); // name -> {group, crystal, slots:{id:Group}, color, isMine}
const plotCrystals = [];       // {mesh, baseY} для анимации парения

function box(w, h, d, mat, x, y, z) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}

// --- фабрики построек: каждая возвращает группу 3D-модельки ---
function buildBot(colorHex) { // авто-кликер: робот с глазом и антенной
  const g = new THREE.Group();
  const colMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(colorHex), flatShading: true, roughness: 0.5, metalness: 0.3 });
  const body = box(2.2, 2.6, 2, colMat, 0, 1.8, 0); g.add(body);
  const head = box(1.7, 1.3, 1.6, M.metal, 0, 3.7, 0); g.add(head);
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), new THREE.MeshStandardMaterial({ color: 0x33e0ff, emissive: 0x00b8d9, emissiveIntensity: 1.6 }));
  eye.position.set(0, 3.8, 0.85); g.add(eye);
  const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.1, 6), M.metal);
  ant.position.set(0.5, 4.8, 0); g.add(ant);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), M.gold);
  tip.position.set(0.5, 5.4, 0); g.add(tip);
  g.add(box(0.7, 1.6, 0.7, M.metal, -1.5, 2, 0));
  g.add(box(0.7, 1.6, 0.7, M.metal, 1.5, 2, 0));
  g.add(box(0.8, 0.9, 0.8, M.metal, -0.6, 0.45, 0));
  g.add(box(0.8, 0.9, 0.8, M.metal, 0.6, 0.45, 0));
  return g;
}
function buildFarm() { // ферма кристаллов: грядки со светящимися кристаллами
  const g = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    g.add(box(7, 0.7, 1.6, M.woodDark, 0, 0.35, -2.4 + i * 2.4));
    for (let j = 0; j < 4; j++) {
      const cr = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), M.crystal);
      cr.scale.y = 1.8;
      cr.position.set(-2.6 + j * 1.7, 1.5, -2.4 + i * 2.4);
      cr.castShadow = true;
      g.add(cr);
    }
  }
  const hut = box(2.4, 2, 2, M.wood, -4.6, 1, 0); g.add(hut);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(2.2, 1.4, 4), M.leaf2);
  roof.position.set(-4.6, 2.7, 0); roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
  return g;
}
function buildMine() { // шахта: вход с балками, вагонетка, золотая жила
  const g = new THREE.Group();
  g.add(box(1, 5.5, 1, M.woodDark, -2.6, 2.75, 0));
  g.add(box(1, 5.5, 1, M.woodDark, 2.6, 2.75, 0));
  g.add(box(7, 1.1, 1.2, M.woodDark, 0, 5.6, 0));
  const dark = box(4.4, 4.6, 0.4, new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 1 }), 0, 2.3, -0.6); g.add(dark);
  const cart = box(2.4, 1.3, 1.8, M.metal, 3.4, 0.95, 1.6); g.add(cart);
  const ore = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0), M.gold);
  ore.position.set(3.4, 1.9, 1.6); ore.castShadow = true; g.add(ore);
  const pile = new THREE.Mesh(new THREE.ConeGeometry(1.6, 1.4, 7), M.rockDark);
  pile.position.set(-4.2, 0.7, 1.8); pile.castShadow = true; g.add(pile);
  return g;
}
function buildFactory() { // фабрика: цех с трубой и дымом
  const g = new THREE.Group();
  g.add(box(8, 4.5, 5.5, M.brick, 0, 2.25, 0));
  const roof = box(8.6, 0.5, 6.1, M.rockDark, 0, 4.75, 0); g.add(roof);
  const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1, 5, 8), M.metal);
  pipe.position.set(2.8, 7, -1); pipe.castShadow = true; g.add(pipe);
  g.add(box(2, 2.6, 0.3, M.woodDark, 0, 1.3, 2.85));
  for (let i = 0; i < 3; i++) g.add(box(1.2, 1.2, 0.2, M.glass, -2.6 + i * 2.6, 3, 2.8));
  return g;
}
function buildBank() { // банк: здание с колоннами и куполом
  const g = new THREE.Group();
  g.add(box(8.5, 5, 6, M.marble, 0, 2.5, 0));
  for (let i = 0; i < 4; i++) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, 4.2, 8), M.marble);
    col.position.set(-3.3 + i * 2.2, 2.1, 3.6); col.castShadow = true; g.add(col);
  }
  g.add(box(9.5, 0.7, 4.2, M.marble, 0, 4.6, 1.2));
  const dome = new THREE.Mesh(new THREE.SphereGeometry(2.6, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), M.gold);
  dome.position.set(0, 5, 0); dome.castShadow = true; g.add(dome);
  g.add(box(2.2, 3, 0.3, M.woodDark, 0, 1.5, 3.05));
  return g;
}
function buildTemple() { // храм: ступени, колонны, крыша
  const g = new THREE.Group();
  g.add(box(10, 0.8, 8, M.marble, 0, 0.4, 0));
  g.add(box(8.5, 0.8, 6.8, M.marble, 0, 1.2, 0));
  g.add(box(7, 3.6, 5.2, M.brick, 0, 3.4, 0));
  for (const [cx, cz] of [[-3.6, 2.8], [3.6, 2.8], [-3.6, -2.8], [3.6, -2.8]]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 4.6, 8), M.marble);
    col.position.set(cx, 3.9, cz); col.castShadow = true; g.add(col);
  }
  const roof = new THREE.Mesh(new THREE.ConeGeometry(6.4, 2.8, 4), M.gold);
  roof.position.set(0, 6.6, 0); roof.rotation.y = Math.PI / 4; roof.castShadow = true; g.add(roof);
  return g;
}
function buildPortal() { // портал: кольцо с вихрем
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.7, 8, 20), M.rockDark);
  ring.position.y = 4.2; ring.castShadow = true; g.add(ring);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(3, 20), new THREE.MeshStandardMaterial({ color: 0xb45cff, emissive: 0x8a2be2, emissiveIntensity: 1.1, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
  disc.position.y = 4.2; g.add(disc);
  g.add(box(1.2, 3, 1.2, M.rockDark, -3.6, 1.5, 0));
  g.add(box(1.2, 3, 1.2, M.rockDark, 3.6, 1.5, 0));
  const orb = new THREE.Mesh(new THREE.SphereGeometry(0.7, 10, 8), new THREE.MeshStandardMaterial({ color: 0xd9a0ff, emissive: 0xa64dff, emissiveIntensity: 1.4 }));
  orb.position.set(0, 4.2, 0); g.add(orb);
  return g;
}
const BUILDERS = { auto: buildBot, farm: buildFarm, mine: buildMine, factory: buildFactory, bank: buildBank, temple: buildTemple, portal: buildPortal };
// слоты построек на участке (относительно центра участка)
const BUILD_SLOTS = {
  auto:    [[-14, -13], [-6, -16], [3, -15], [12, -13], [-14, -5], [14, -5]],
  farm:    [[-13, 8], [13, 8]],
  mine:    [[-14, -2]],
  factory: [[13, -2]],
  bank:    [[-12, -14]],
  temple:  [[0, -16]],
  portal:  [[12, -14]],
};

function makePlotVisual(plot, colorHex, isMine) {
  const g = new THREE.Group();
  const half = PLOT_SIZE / 2;
  // дворовая плитка
  const yard = new THREE.Mesh(new THREE.BoxGeometry(PLOT_SIZE, 0.5, PLOT_SIZE), M.path);
  yard.position.y = 0.25; yard.receiveShadow = true;
  g.add(yard);
  // заборчик с воротами на юге
  const fenceMat = M.woodDark;
  const fh = 1.1;
  g.add(box(PLOT_SIZE, fh, 0.4, fenceMat, 0, fh / 2 + 0.4, -half));
  g.add(box(PLOT_SIZE, fh, 0.4, fenceMat, 0, fh / 2 + 0.4, half));
  g.add(box(0.4, fh, PLOT_SIZE, fenceMat, -half, fh / 2 + 0.4, 0));
  g.add(box(0.4, fh, PLOT_SIZE, fenceMat, half, fh / 2 + 0.4, 0));
  // угловые столбики в цвете игрока
  const colMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(colorHex), flatShading: true, roughness: 0.7 });
  for (const [cx, cz] of [[-half, -half], [half, -half], [-half, half], [half, half]]) {
    g.add(box(1.2, 2.4, 1.2, colMat, cx, 1.4, cz));
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.75, 8, 6), M.gold);
    cap.position.set(cx, 2.9, cz); cap.castShadow = true; g.add(cap);
  }
  // личный кристалл игрока (по нему кликают)
  const cr = new THREE.Group();
  const main = new THREE.Mesh(new THREE.OctahedronGeometry(2.6, 0), M.crystal);
  main.scale.y = 1.7; main.position.y = 5.2; main.castShadow = true;
  cr.add(main);
  for (let i = 0; i < 3; i++) {
    const sh = new THREE.Mesh(new THREE.OctahedronGeometry(0.8, 0), M.crystal);
    const a = (i / 3) * Math.PI * 2;
    sh.position.set(Math.cos(a) * 2.6, 3, Math.sin(a) * 2.6);
    sh.scale.y = 1.8; sh.castShadow = true;
    cr.add(sh);
  }
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 4, 1.8, 8), colMat);
  ped.position.y = 0.9; ped.castShadow = true; ped.receiveShadow = true;
  cr.add(ped);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.6, 0.22, 8, 24), M.gold);
  ring.rotation.x = Math.PI / 2; ring.position.y = 2;
  cr.add(ring);
  cr.position.set(0, 0.5, 2);
  g.add(cr);
  plotCrystals.push({ mesh: main, baseY: 5.2, group: cr });
  if (isMine) cr.userData.isMyCrystal = true;
  // табличка с ником над участком
  g.position.set(plot.x, 4.2, plot.z);
  return { group: g, crystal: cr, slots: {} };
}

function ensurePlotVisual(name, plot, colorHex, upgrades, isMine) {
  if (!plot) return;
  let pv = plotVisuals.get(name);
  if (!pv) {
    pv = makePlotVisual(plot, colorHex, isMine);
    scene.add(pv.group);
    plotVisuals.set(name, pv);
  }
  // синхронизируем постройки с улучшениями игрока
  const up = upgrades || {};
  for (const id of Object.keys(BUILDERS)) {
    const want = Math.min(up[id] || 0, (BUILD_SLOTS[id] || []).length);
    const have = pv.slots[id] || 0;
    if (want === have) continue;
    // пересобираем слот целиком — просто и надёжно
    if (pv['built_' + id]) { pv.group.remove(pv['built_' + id]); delete pv['built_' + id]; }
    const holder = new THREE.Group();
    for (let i = 0; i < want; i++) {
      const b = BUILDERS[id](colorHex);
      const [sx, sz] = BUILD_SLOTS[id][i];
      b.position.set(sx, 0.5, sz);
      b.rotation.y = (i * 0.7) % (Math.PI * 2);
      holder.add(b);
    }
    pv.group.add(holder);
    pv['built_' + id] = holder;
    pv.slots[id] = want;
  }
}
function syncMyBuildings() {
  if (!me || !me.plot) return;
  ensurePlotVisual(me.name, me.plot, me.color, me.upgrades, true);
}

// ============================================================ сокровища
const treasureMeshes = new Map(); // id -> group
function buildTreasureMesh(t) {
  const g = new THREE.Group();
  const chestBody = box(2.4, 1.4, 1.6, M.chest, 0, 0.7, 0); g.add(chestBody);
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 2.4, 10, 1, false, 0, Math.PI), M.chest);
  lid.rotation.z = Math.PI / 2; lid.rotation.y = Math.PI / 2;
  lid.position.set(0, 1.4, 0); lid.castShadow = true; g.add(lid);
  g.add(box(0.5, 1.9, 1.7, M.gold, -0.8, 0.95, 0));
  g.add(box(0.5, 1.9, 1.7, M.gold, 0.8, 0.95, 0));
  const lock = box(0.6, 0.7, 0.3, M.gold, 0, 1.1, 0.85); g.add(lock);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 1.6, 26, 10, 1, true), new THREE.MeshBasicMaterial({ color: 0xffd93d, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
  beam.position.y = 14; g.add(beam);
  g.position.set(t.x, 4.4, t.z);
  g.rotation.y = (t.x * 7 + t.z * 13) % (Math.PI * 2);
  g.userData.treasureId = t.id;
  return g;
}
function buildTreasures(list) {
  for (const t of list) {
    if (treasureMeshes.has(t.id)) continue;
    const m = buildTreasureMesh(t);
    scene.add(m);
    treasureMeshes.set(t.id, m);
  }
}
function refreshTreasures() {
  if (!me) return;
  const found = new Set(me.treasures || []);
  for (const [id, m] of treasureMeshes) {
    m.visible = !found.has(id);
  }
}
function tryOpenTreasureNear() {
  if (!me) return;
  const found = new Set(me.treasures || []);
  for (const [id, m] of treasureMeshes) {
    if (found.has(id) || !m.visible) continue;
    const d = Math.hypot(camTarget.x - m.position.x, camTarget.z - m.position.z);
    if (d < 9) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'treasure', id }));
      return;
    }
  }
}

// ---------- маркеры игроков ----------
function makeNameSprite(text, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 80;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(15,20,30,0.72)';
  const w = ctx.measureText(text).width;
  ctx.beginPath();
  ctx.roundRect(28, 14, 200, 52, 14);
  ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 4; ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 30px Arial';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 42);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const spr = new THREE.Sprite(mat);
  spr.scale.set(9, 2.8, 1);
  return spr;
}
function makePlayerMarker(name, color) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.85, 1.5, 4, 10),
    new THREE.MeshStandardMaterial({ color: new THREE.Color(color), flatShading: true, roughness: 0.6 })
  );
  body.position.y = 2.1; body.castShadow = true;
  g.add(body);
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.85, 10, 8),
    new THREE.MeshStandardMaterial({ color: 0xffd9a8, flatShading: true, roughness: 0.7 })
  );
  head.position.y = 3.9; head.castShadow = true;
  g.add(head);
  const label = makeNameSprite(name, color);
  label.position.y = 6;
  g.add(label);
  return g;
}

let myMarker = null;
function setMyMarker(x, z, color) {
  if (myMarker) scene.remove(myMarker);
  myMarker = makePlayerMarker(myName || 'Вы', color || '#ffffff');
  myMarker.position.set(x, 4.2, z);
  scene.add(myMarker);
}
function ensureRemote(name, color) {
  let rp = remotePlayers.get(name);
  if (!rp) {
    const group = makePlayerMarker(name, color || '#ffffff');
    scene.add(group);
    rp = { group, x: 0, z: 0, tx: 0, tz: 0, placed: false };
    remotePlayers.set(name, rp);
  }
  return rp;
}

// ============================================================ камера: перетаскивание + зум
const camTarget = new THREE.Vector3(0, 4, 0);
let camDist = 58;
let camYaw = 0, camPitch = 0.98; // камера южнее точки обзора и смотрит на север — на кристалл
let dragging = false, dragMoved = 0, lastPX = 0, lastPY = 0, downX = 0, downY = 0, downT = 0;
let lastSentPos = 0;

function updateCamera() {
  camPitch = Math.max(0.25, Math.min(1.35, camPitch));
  camDist = Math.max(18, Math.min(320, camDist));
  const cx = camTarget.x + Math.sin(camYaw) * Math.cos(camPitch) * camDist;
  const cy = camTarget.y + Math.sin(camPitch) * camDist;
  const cz = camTarget.z + Math.cos(camYaw) * Math.cos(camPitch) * camDist;
  camera.position.set(cx, cy, cz);
  camera.lookAt(camTarget.x, camTarget.y + 4, camTarget.z);
}
canvas.addEventListener('pointerdown', (e) => {
  dragging = true; dragMoved = 0;
  lastPX = downX = e.clientX; lastPY = downY = e.clientY; downT = performance.now();
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastPX, dy = e.clientY - lastPY;
  lastPX = e.clientX; lastPY = e.clientY;
  dragMoved += Math.abs(dx) + Math.abs(dy);
  if (dragMoved > 6) {
    camYaw -= dx * 0.006;
    camPitch += dy * 0.005;
  }
});
canvas.addEventListener('pointerup', (e) => {
  dragging = false;
  // короткий клик без перетаскивания = клик по кристаллу (если луч попал)
  if (dragMoved <= 6 && performance.now() - downT < 350) handleTap(e.clientX, e.clientY);
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  camDist *= (1 + Math.sign(e.deltaY) * 0.09);
}, { passive: false });
// pinch-зум для тачскринов
let pinchDist = 0;
canvas.addEventListener('touchmove', (e) => {
  if (e.touches.length === 2) {
    const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    if (pinchDist > 0) camDist *= pinchDist / d;
    pinchDist = d;
  }
}, { passive: true });
canvas.addEventListener('touchend', () => { pinchDist = 0; });

// ============================================================ клик по кристаллу
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const burstParticles = [];

function spawnBurst(pos, colorHex) {
  const geo = new THREE.TetrahedronGeometry(0.35);
  const mat = new THREE.MeshBasicMaterial({ color: colorHex });
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(pos);
    m.userData.vel = new THREE.Vector3(rand(-6, 6), rand(4, 11), rand(-6, 6));
    m.userData.life = 0;
    m.userData.spin = new THREE.Vector3(rand(-6, 6), rand(-6, 6), rand(-6, 6));
    scene.add(m);
    burstParticles.push(m);
  }
}
function floatNumber(x, y, text) {
  const el = document.createElement('div');
  el.className = 'float-num';
  el.textContent = text;
  el.style.left = (x + rand(-30, 30)) + 'px';
  el.style.top = (y - 10) + 'px';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 950);
}
let crystalPulse = 0;
function handleTap(clientX, clientY) {
  if (!me) return;
  pointerNDC.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointerNDC, camera);
  // кликабельны: главный кристалл в центре, свой кристалл на участке и сундуки
  const targets = [crystalGroup];
  for (const pv of plotVisuals.values()) if (pv.crystal) targets.push(pv.crystal);
  for (const m of treasureMeshes.values()) if (m.visible) targets.push(m);
  const hits = raycaster.intersectObjects(targets, true);
  if (!hits.length) return;
  // попали по сундуку?
  let obj = hits[0].object;
  while (obj && !obj.userData.treasureId) obj = obj.parent;
  if (obj && obj.userData.treasureId) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'treasure', id: obj.userData.treasureId }));
    spawnBurst(hits[0].point, 0xffd93d);
    return;
  }
  // отправляем клик на сервер (сервер сам начисляет золото)
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'click' }));
  crystalPulse = 1;
  spawnBurst(hits[0].point, 0xffd93d);
  spawnBurst(hits[0].point, 0x7be0ff);
  floatNumber(clientX, clientY, '+' + fmt(me.clickPower));
}

// ============================================================ WASD движение по острову
const keys = {};
addEventListener('keydown', (e) => {
  // e.code — физическая клавиша: WASD работает и при русской раскладке (ЦФЫВ)
  keys[e.code] = true;
  if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code) && document.activeElement.tagName !== 'INPUT') e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });

// ============================================================ главный цикл
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  // кристалл парит и вращается
  crystalMain.rotation.y += dt * 0.6;
  crystalMain.position.y = 9 + Math.sin(t * 1.3) * 0.5;
  ringGold.rotation.z += dt * 0.4;
  crystalLight.intensity = 55 + Math.sin(t * 2.2) * 12;
  if (crystalPulse > 0) {
    crystalPulse = Math.max(0, crystalPulse - dt * 4);
    const s = 1 + crystalPulse * 0.16;
    crystalMain.scale.set(s, 1.7 * s, s);
  }

  // океан дышит
  ocean.position.y = 0.6 + Math.sin(t * 0.7) * 0.18;

  // личные кристаллы на участках парят и вращаются
  for (const pc of plotCrystals) {
    pc.mesh.rotation.y += dt * 0.8;
    pc.mesh.position.y = pc.baseY + Math.sin(t * 1.4 + pc.group.position.x) * 0.35;
  }
  // сундуки мягко крутятся, лучи пульсируют
  for (const m of treasureMeshes.values()) {
    if (!m.visible) continue;
    m.rotation.y += dt * 0.4;
  }
  // подошёл к сундуку вплотную — он откроется сам
  if ((t * 60 | 0) % 20 === 0) tryOpenTreasureNear();

  // облака плывут
  for (const c of clouds) {
    c.position.x += dt * 1.6;
    if (c.position.x > 1600) c.position.x = -1600;
  }

  // частицы взрыва
  for (let i = burstParticles.length - 1; i >= 0; i--) {
    const p = burstParticles[i];
    p.userData.life += dt;
    p.userData.vel.y -= 14 * dt;
    p.position.addScaledVector(p.userData.vel, dt);
    p.rotation.x += p.userData.spin.x * dt;
    p.rotation.y += p.userData.spin.y * dt;
    p.rotation.z += p.userData.spin.z * dt;
    const k = Math.max(0, 1 - p.userData.life / 0.85);
    p.scale.setScalar(k);
    if (p.userData.life > 0.85) { scene.remove(p); burstParticles.splice(i, 1); }
  }

  // WASD: двигаем камеру-точку обзора по острову (и себя на карте)
  const speed = 65 * dt;
  let mx = 0, mz = 0;
  const fwdX = -Math.sin(camYaw), fwdZ = -Math.cos(camYaw);
  const rightX = Math.cos(camYaw), rightZ = -Math.sin(camYaw);
  if (keys['KeyW'] || keys['ArrowUp']) { mx += fwdX; mz += fwdZ; }
  if (keys['KeyS'] || keys['ArrowDown']) { mx -= fwdX; mz -= fwdZ; }
  if (keys['KeyD'] || keys['ArrowRight']) { mx += rightX; mz += rightZ; }
  if (keys['KeyA'] || keys['ArrowLeft']) { mx -= rightX; mz -= rightZ; }
  if (mx || mz) {
    const len = Math.hypot(mx, mz) || 1;
    camTarget.x += (mx / len) * speed;
    camTarget.z += (mz / len) * speed;
    camTarget.x = Math.max(-1200, Math.min(1200, camTarget.x));
    camTarget.z = Math.max(-1200, Math.min(1200, camTarget.z));
  }

  // мой маркер следует за камерой; позицию шлём на сервер ~10 раз/сек
  if (myMarker && me) {
    myMarker.position.x += (camTarget.x - myMarker.position.x) * Math.min(1, dt * 8);
    myMarker.position.z += (camTarget.z - myMarker.position.z) * Math.min(1, dt * 8);
    myMarker.position.y = 4.2 + Math.abs(Math.sin(t * 6)) * 0.35;
    const now = performance.now();
    if (now - lastSentPos > 100 && ws.readyState === WebSocket.OPEN) {
      lastSentPos = now;
      ws.send(JSON.stringify({ type: 'pos', x: Math.round(camTarget.x), z: Math.round(camTarget.z) }));
    }
  }

  // чужие маркеры плавно едут к своим позициям
  for (const rp of remotePlayers.values()) {
    rp.x += (rp.tx - rp.x) * Math.min(1, dt * 5);
    rp.z += (rp.tz - rp.z) * Math.min(1, dt * 5);
    rp.group.position.set(rp.x, 4.2 + Math.abs(Math.sin(t * 6 + rp.x)) * 0.35, rp.z);
  }

  updateCamera();
  renderer.render(scene, camera);
}

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
animate();

// чужие игроки появляются на карте из списка онлайна
setInterval(() => {
  if (!me) return;
  // список онлайна приходит в welcome/online; здесь просто гарантируем, что все из DOM-списка есть
}, 2000);

// подгружаем чужих из welcome-сообщения через хук в applyState нельзя —
// поэтому перехватываем online-события ещё раз:
const _origOnMessage = ws.onmessage;
ws.onmessage = (ev) => {
  try {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'online' && Array.isArray(msg.online)) {
      const seen = new Set();
      for (const p of msg.online) {
        seen.add(p.name);
        if (p.name !== myName) {
          const rp = ensureRemote(p.name, p.color);
          if (!rp.placed) { rp.x = rp.tx = p.x; rp.z = rp.tz = p.z; rp.placed = true; }
        }
      }
      for (const name of [...remotePlayers.keys()]) {
        if (!seen.has(name)) {
          scene.remove(remotePlayers.get(name).group);
          remotePlayers.delete(name);
        }
      }
    }
    if (msg.type === 'welcome' && Array.isArray(msg.online)) {
      for (const p of msg.online) {
        if (p.name !== msg.player.name) {
          const rp = ensureRemote(p.name, p.color);
          rp.x = rp.tx = p.x; rp.z = rp.tz = p.z; rp.placed = true;
        }
      }
    }
  } catch {}
  _origOnMessage(ev);
};

// прячем экран входа, если сервер недоступен слишком долго — подсказка
setTimeout(() => {
  if (!me && ws.readyState !== WebSocket.OPEN) {
    $('login-error').textContent = 'Сервер долго не отвечает. Если ты запустил игру локально — проверь, что node server.js работает.';
  }
}, 6000);
