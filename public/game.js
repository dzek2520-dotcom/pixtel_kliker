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
  for (const id of ['topbar','shop','chatbox','onlinebox','leaderbox','hint']) $(id).style.display = '';
  $('shop').style.display = '';
  $('chat-log').innerHTML = '';
  (data.chat || []).forEach(e => addChat(e));
  renderOnline(data.online || []);
  renderLeaderboard(data.leaderboard || []);
  // ставим себя на карту
  camTarget.x = data.player.x; camTarget.z = data.player.z;
  setMyMarker(data.player.x, data.player.z, data.player.color);
  toast(`Добро пожаловать на остров, ${data.player.name}! Кликай по кристаллу 💎`);
}

ws.onmessage = (ev) => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }
  switch (msg.type) {
    case 'welcome': enterGame(msg); break;
    case 'state': if (me) applyState(msg.player); break;
    case 'error': showError(msg.text); break;
    case 'chat': addChat(msg); break;
    case 'system': addChat({ system: true, text: msg.text }); break;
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

// ============================================================ 3D сцена
const canvas = $('game-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87ceeb);
scene.fog = new THREE.Fog(0xa8d8f0, 220, 700);

const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 2000);

const hemi = new THREE.HemisphereLight(0xcfeeff, 0x8a7a5a, 0.95);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d8, 1.9);
sun.position.set(120, 180, 80);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -160; sun.shadow.camera.right = 160;
sun.shadow.camera.top = 160; sun.shadow.camera.bottom = -160;
sun.shadow.camera.far = 600;
scene.add(sun);
scene.add(new THREE.AmbientLight(0xffffff, 0.25));

// ---------- материалы в приятной низкополигональной гамме ----------
const M = {
  sand:  new THREE.MeshStandardMaterial({ color: 0xf2ddae, flatShading: true, roughness: 1 }),
  grass: new THREE.MeshStandardMaterial({ color: 0x7ecb6a, flatShading: true, roughness: 1 }),
  grass2:new THREE.MeshStandardMaterial({ color: 0x63b954, flatShading: true, roughness: 1 }),
  rock:  new THREE.MeshStandardMaterial({ color: 0x9aa3ab, flatShading: true, roughness: 1 }),
  trunk: new THREE.MeshStandardMaterial({ color: 0x8a5a33, flatShading: true, roughness: 1 }),
  leaf:  new THREE.MeshStandardMaterial({ color: 0x3f9e4d, flatShading: true, roughness: 1 }),
  leaf2: new THREE.MeshStandardMaterial({ color: 0x55b866, flatShading: true, roughness: 1 }),
  water: new THREE.MeshStandardMaterial({ color: 0x3aa7d6, transparent: true, opacity: 0.82, roughness: 0.35, metalness: 0.1, flatShading: true }),
  cloud: new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: 1, transparent: true, opacity: 0.92 }),
  crystal: new THREE.MeshStandardMaterial({ color: 0x7be0ff, emissive: 0x1a7fae, emissiveIntensity: 0.7, flatShading: true, roughness: 0.15, metalness: 0.25, transparent: true, opacity: 0.95 }),
  gold:  new THREE.MeshStandardMaterial({ color: 0xffd93d, emissive: 0x8a6500, emissiveIntensity: 0.35, flatShading: true, roughness: 0.4, metalness: 0.5 }),
};
function rand(a, b) { return a + Math.random() * (b - a); }

// ---------- остров: огромный, радиус ~480 ----------
const island = new THREE.Group();
scene.add(island);

const sandDisc = new THREE.Mesh(new THREE.CylinderGeometry(500, 430, 7, 48), M.sand);
sandDisc.position.y = -3.5;
sandDisc.receiveShadow = true;
island.add(sandDisc);

const grassDisc = new THREE.Mesh(new THREE.CylinderGeometry(468, 488, 6, 48), M.grass);
grassDisc.position.y = 1.2;
grassDisc.receiveShadow = true;
grassDisc.castShadow = true;
island.add(grassDisc);

// холмы
for (let i = 0; i < 26; i++) {
  const r = rand(14, 46);
  const hill = new THREE.Mesh(new THREE.SphereGeometry(r, 7, 5), Math.random() < 0.5 ? M.grass : M.grass2);
  const ang = rand(0, Math.PI * 2), dist = rand(60, 420);
  hill.position.set(Math.cos(ang) * dist, -r * 0.55, Math.sin(ang) * dist);
  hill.scale.y = rand(0.35, 0.6);
  hill.receiveShadow = true; hill.castShadow = true;
  island.add(hill);
}
// скалы
for (let i = 0; i < 40; i++) {
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(rand(1.5, 5), 0), M.rock);
  const ang = rand(0, Math.PI * 2), dist = rand(30, 450);
  rock.position.set(Math.cos(ang) * dist, rand(2, 4.5), Math.sin(ang) * dist);
  rock.rotation.set(rand(0, 3), rand(0, 3), rand(0, 3));
  rock.castShadow = true; rock.receiveShadow = true;
  island.add(rock);
}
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
// цветы и кусты
for (let i = 0; i < 160; i++) {
  const ang = rand(0, Math.PI * 2), dist = rand(35, 460);
  const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
  if (Math.hypot(x, z) < 30) continue;
  const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(0.7, 1.6), 0), Math.random() < 0.5 ? M.leaf2 : M.leaf);
  bush.position.set(x, rand(4, 5), z);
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
for (let i = 0; i < 70; i++) {
  const ang = rand(0, Math.PI * 2), dist = rand(60, 450);
  const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
  if (Math.hypot(x, z) < 45) continue;
  island.add(makeTree(x, z));
}

// океан
const ocean = new THREE.Mesh(new THREE.CircleGeometry(1400, 48), M.water);
ocean.rotation.x = -Math.PI / 2;
ocean.position.y = 0.6;
scene.add(ocean);

// облака
const clouds = [];
for (let i = 0; i < 22; i++) {
  const g = new THREE.Group();
  const n = 3 + Math.floor(rand(0, 3));
  for (let j = 0; j < n; j++) {
    const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(3, 7), 0), M.cloud);
    puff.position.set(j * rand(3, 5) - n * 2, rand(-0.8, 0.8), rand(-2, 2));
    puff.scale.y = 0.55;
    g.add(puff);
  }
  g.position.set(rand(-700, 700), rand(55, 95), rand(-700, 700));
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
  const hits = raycaster.intersectObjects(crystalGroup.children, true);
  if (!hits.length) return;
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
  keys[e.key.toLowerCase()] = true;
  if (['arrowup','arrowdown','arrowleft','arrowright',' '].includes(e.key.toLowerCase()) && document.activeElement.tagName !== 'INPUT') e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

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

  // облака плывут
  for (const c of clouds) {
    c.position.x += dt * 1.6;
    if (c.position.x > 760) c.position.x = -760;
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
  const speed = 42 * dt;
  let mx = 0, mz = 0;
  const fwdX = -Math.sin(camYaw), fwdZ = -Math.cos(camYaw);
  const rightX = Math.cos(camYaw), rightZ = -Math.sin(camYaw);
  if (keys['w'] || keys['arrowup']) { mx += fwdX; mz += fwdZ; }
  if (keys['s'] || keys['arrowdown']) { mx -= fwdX; mz -= fwdZ; }
  if (keys['d'] || keys['arrowright']) { mx += rightX; mz += rightZ; }
  if (keys['a'] || keys['arrowleft']) { mx -= rightX; mz -= rightZ; }
  if (mx || mz) {
    const len = Math.hypot(mx, mz) || 1;
    camTarget.x += (mx / len) * speed;
    camTarget.z += (mz / len) * speed;
    camTarget.x = Math.max(-470, Math.min(470, camTarget.x));
    camTarget.z = Math.max(-470, Math.min(470, camTarget.z));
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
