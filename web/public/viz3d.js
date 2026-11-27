// Mô hình 3D của trạm đo lũ (three.js, tải sẵn trong web/vendor/ nên chạy được khi mất Internet).
// Hộp kính mô phỏng đúng hộp thí nghiệm: nước dâng / rút theo mực nước, ống dẫn + đồng hồ YF-S201 với hạt nước chảy
// theo lưu lượng, khối đất đổi màu theo độ ẩm, cảm biến HC-SR04 phát sóng siêu âm, vạch ngưỡng vàng / đỏ.
// Ba chế độ: Trực tiếp (theo bản tin mới nhất), Tua lại (dữ liệu đã lưu), 5 ngày tới (mô phỏng theo dự báo mưa).
// Nạp sau script gốc dạng module; dùng lại các biến toàn cục: render, last, YELLOW_CM, RED_CM, *_PCT, *_LPM, LEVEL.
import * as THREE from '/vendor/three.module.min.js';

const $ = id => document.getElementById(id);
const host = $('v3View');
const LV = { normal: '#2f80ed', yellow: '#e0a730', red: '#ef4444' };   // màu nước theo mức
const LV_UI = { normal: 'var(--normal)', yellow: 'var(--yellow)', red: 'var(--red)' };
const LV_TEXT = { normal: 'Bình thường', yellow: 'Cảnh báo vàng', red: 'Cảnh báo đỏ' };
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const glob = (name, def) => { try { return Function(`return typeof ${name} === 'undefined' ? undefined : ${name}`)() ?? def; } catch { return def; } };
const th = () => ({
  y: glob('YELLOW_CM', 4), r: glob('RED_CM', 7),
  qy: glob('FLOW_YELLOW_LPM', 10), qr: glob('FLOW_RED_LPM', 20),
  wy: glob('SOIL_YELLOW_PCT', 70), wr: glob('SOIL_RED_PCT', 90),
});
const lvOf = (v, y, r) => (v >= r ? 'red' : v >= y ? 'yellow' : 'normal');
const fmtT = t => new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

// ---------- Trạng thái: target = giá trị cần hiển thị, shown = giá trị đang vẽ (đuổi theo target cho mượt) ----------
const target = { h: 0, q: 0, w: 0, rain: 0, hTram: 10, level: 'normal', water: 'normal', flow: 'normal', soil: 'normal', flash: 'normal', online: true, time: null, has: false };
const shown = { h: 0, q: 0, w: 0, rain: 0 };

function setFromRecord(r, extra = {}) {
  if (!r) return;
  const t = th();
  target.h = Math.max(0, r.h_nuoc_cm || 0); target.q = Math.max(0, r.flow_lpm || 0); target.w = Math.min(100, Math.max(0, r.soil_pct || 0));
  target.hTram = r.h_tram_cm > 0 ? r.h_tram_cm : target.hTram;
  target.water = r.water_level || lvOf(target.h, t.y, t.r);
  target.flow = r.flow_level || lvOf(target.q, t.qy, t.qr);
  target.soil = r.soil_level || lvOf(target.w, t.wy, t.wr);
  target.flash = r.flash_level || 'normal';
  target.level = r.level || 'normal';
  target.time = r.received_at ? Date.parse(r.received_at) : r.time || null;
  target.rain = extra.rain || 0;
  target.online = extra.online !== false;
  target.has = true;
  paintPanel();
}

// ---------- Bảng số bên cạnh ----------
function paintPanel() {
  $('v3Level').textContent = !target.has ? 'Chưa có dữ liệu' : mode === 'live' && !target.online ? 'Mất kết nối · số đo cuối' : LV_TEXT[target.level];
  $('v3Level').style.setProperty('--lv', target.has && !(mode === 'live' && !target.online) ? LV_UI[target.level] : 'var(--muted)');
  $('v3Time').textContent = target.time ? (mode === 'outlook' ? 'Mô phỏng lúc ' : mode === 'replay' ? 'Lúc ' : 'Đo lúc ') + fmtT(target.time) : '';
  for (const [k, lv] of [['H', target.water], ['Q', target.flow], ['W', target.soil]]) $('v3' + k).closest('.v3-tile').style.setProperty('--lv', LV_UI[lv]);
  const t = th();
  $('v3HBar').style.width = Math.min(100, target.h / target.hTram * 100) + '%';
  $('v3QBar').style.width = Math.min(100, target.q / (t.qr * 1.25) * 100) + '%';
  $('v3WBar').style.width = target.w + '%';
  $('v3Flash').hidden = target.flash === 'normal';
  $('v3Flash').style.setProperty('--lv', LV_UI[target.flash]);
  $('v3Rain').hidden = mode !== 'outlook';
  $('v3Rain').textContent = `Mưa ${target.rain.toFixed(1)} mm / 3 giờ`;
}
function paintNumbers() {
  if (!target.has) { $('v3H').textContent = $('v3Q').textContent = $('v3W').textContent = '—'; return; }
  $('v3H').textContent = shown.h.toFixed(1);
  $('v3Q').textContent = shown.q.toFixed(shown.q < 10 ? 2 : 1);
  $('v3W').textContent = shown.w.toFixed(0);
}

// ---------- Chế độ: trực tiếp / tua lại / 5 ngày tới ----------
let mode = 'live', series = [], idx = 0, playing = false, playAcc = 0, span = 60;
async function loadSeries() {
  try {
    if (mode === 'replay') {
      const d = await (await fetch('/api/series?minutes=' + span)).json();
      series = d.map(r => ({ rec: r, extra: {} }));
    } else {
      const o = await (await fetch('/api/outlook')).json();
      series = (o.steps || []).map(s => ({ rec: s, extra: { rain: s.rain_mm } }));
    }
  } catch { series = []; }
  $('v3Range').max = Math.max(0, series.length - 1);
  idx = mode === 'replay' ? 0 : 0;
  $('v3Range').value = idx;
  $('v3Empty').hidden = series.length > 0;
  if (series.length) { setFromRecord(series[idx].rec, series[idx].extra); playing = true; }
  paintPlay();
}
function paintPlay() { $('v3Play').textContent = playing ? '❚❚' : '▶'; $('v3Play').setAttribute('aria-label', playing ? 'Tạm dừng' : 'Phát'); }
$('v3Mode').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  for (const o of $('v3Mode').querySelectorAll('button')) o.classList.toggle('on', o === b);
  mode = b.dataset.mode;
  $('v3Bar').hidden = mode === 'live';
  $('v3Span').hidden = mode !== 'replay';
  playing = false;
  if (mode === 'live') { const l = glob('last', null); if (l && l.data && l.data.length) setFromLive(l.data); else paintPanel(); }
  else loadSeries();
};
$('v3Span').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  for (const o of $('v3Span').querySelectorAll('button')) o.classList.toggle('on', o === b);
  span = Number(b.dataset.min); loadSeries();
};
$('v3Range').oninput = () => { idx = Number($('v3Range').value); playing = false; paintPlay(); if (series[idx]) setFromRecord(series[idx].rec, series[idx].extra); };
$('v3Play').onclick = () => {
  if (!series.length) return;
  if (!playing && idx >= series.length - 1) idx = 0;
  playing = !playing; paintPlay();
};
function stepPlayback(dt) {
  if (!playing || !series.length) return;
  const perStep = mode === 'outlook' ? 0.45 : Math.max(0.04, 18 / series.length);   // tua lại cả khoảng trong ~18 giây
  playAcc += dt;
  while (playAcc >= perStep) {
    playAcc -= perStep;
    if (idx >= series.length - 1) { playing = false; paintPlay(); return; }
    idx++;
    $('v3Range').value = idx;
    setFromRecord(series[idx].rec, series[idx].extra);
  }
}

// Trực tiếp: lấy từ render() của dashboard (mỗi 5 giây)
function setFromLive(data) {
  const cur = data[data.length - 1];
  setFromRecord(cur, { online: Date.now() - Date.parse(cur.received_at) < glob('OFFLINE_MS', 20000) });
}
const prevRender = window.render;
window.render = function (data, fc) {
  prevRender(data, fc);
  try { if (mode === 'live' && data && data.length) setFromLive(data); } catch (e) { console.error('viz3d:', e); }
};

// ---------- Không có WebGL: chỉ giữ bảng số ----------
function webglOk() { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } }
if (!webglOk()) {
  host.classList.add('v3-nogl');
  host.innerHTML = '<div class="empty">Thiết bị này không hỗ trợ hiển thị 3D (WebGL). Các số đo vẫn hiện ở bên cạnh.</div>';
  const loop2 = () => { for (const k of ['h', 'q', 'w']) shown[k] = target[k]; paintNumbers(); setTimeout(loop2, 500); };
  loop2();
} else init3d();

function init3d() {
  // ---------- Renderer, camera ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, innerWidth < 700 ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  host.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.5, 400);
  const view = { theta: 0.62, phi: 1.08, radius: 38, tx: -1.5, ty: 3.6, tz: 0 };

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a94a6, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.9); sun.position.set(-14, 26, 18); scene.add(sun);
  const rim = new THREE.DirectionalLight(0x9cc3ff, 0.8); rim.position.set(18, 10, -16); scene.add(rim);
  const alarmLight = new THREE.PointLight(0xff3b3b, 0, 40); alarmLight.position.set(0, 12, 6); scene.add(alarmLight);

  const W = 16, D = 10;          // kích thước hộp (cm); chiều cao = h_tram_cm
  let H = 10;
  const tank = new THREE.Group(); scene.add(tank);

  // Đế
  const baseMat = new THREE.MeshStandardMaterial({ color: 0xe6eaf1, roughness: 0.85 });
  const base = new THREE.Mesh(new THREE.BoxGeometry(40, 0.8, 17), baseMat); base.position.set(0.5, -0.4, 0); scene.add(base);

  // Kính + viền (dựng lại khi đổi chiều cao hộp)
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0xdfefff, transparent: true, opacity: 0.16, roughness: 0.05, metalness: 0, side: THREE.DoubleSide, depthWrite: false });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x8fb3e8, transparent: true, opacity: 0.9 });
  const thrMat = { y: new THREE.LineDashedMaterial({ color: 0xe0a730, dashSize: 0.6, gapSize: 0.35 }), r: new THREE.LineDashedMaterial({ color: 0xef4444, dashSize: 0.6, gapSize: 0.35 }) };
  let glass, edges, thrY, thrR;
  const rectLine = (y, mat) => {
    const g = new THREE.BufferGeometry().setFromPoints([[-W / 2, D / 2], [W / 2, D / 2], [W / 2, -D / 2], [-W / 2, -D / 2], [-W / 2, D / 2]].map(([x, z]) => new THREE.Vector3(x * 1.004, y, z * 1.004)));
    const l = new THREE.Line(g, mat); l.computeLineDistances(); return l;
  };
  function buildTank() {
    for (const o of [glass, edges, thrY, thrR]) if (o) { tank.remove(o); o.geometry.dispose(); }
    const g = new THREE.BoxGeometry(W, H, D); g.translate(0, H / 2, 0);
    glass = new THREE.Mesh(g, glassMat); glass.renderOrder = 3; tank.add(glass);
    edges = new THREE.LineSegments(new THREE.EdgesGeometry(g), edgeMat); tank.add(edges);
    const t = th();
    thrY = rectLine(Math.min(t.y, H), thrMat.y); thrR = rectLine(Math.min(t.r, H), thrMat.r); tank.add(thrY, thrR);
    bar.position.y = H + 0.9; sensor.position.y = H + 1.25;
  }

  // Nước: khối + mặt nước gợn sóng
  const waterMat = new THREE.MeshStandardMaterial({ color: LV.normal, transparent: true, opacity: 0.62, roughness: 0.15, metalness: 0.05, depthWrite: false });
  const wg = new THREE.BoxGeometry(W - 0.3, 1, D - 0.3); wg.translate(0, 0.5, 0);
  const water = new THREE.Mesh(wg, waterMat); water.renderOrder = 1; tank.add(water);
  const surfGeo = new THREE.PlaneGeometry(W - 0.3, D - 0.3, 40, 24); surfGeo.rotateX(-Math.PI / 2);
  const surfMat = new THREE.MeshStandardMaterial({ color: 0x7fb6ff, transparent: true, opacity: 0.8, roughness: 0.08, metalness: 0.1, depthWrite: false });
  const surface = new THREE.Mesh(surfGeo, surfMat); surface.renderOrder = 2; tank.add(surface);
  const surfBase = surfGeo.attributes.position.array.slice();

  // Thanh ngang + cảm biến HC-SR04 phía trên
  const metal = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, roughness: 0.35, metalness: 0.7 });
  const bar = new THREE.Mesh(new THREE.BoxGeometry(W + 1.2, 0.35, 1), metal); tank.add(bar);
  const sensor = new THREE.Group(); tank.add(sensor);
  const pcb = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.18, 2), new THREE.MeshStandardMaterial({ color: 0x1f5fbf, roughness: 0.6 }));
  sensor.add(pcb);
  for (const x of [-1.15, 1.15]) {
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.7, 28), new THREE.MeshStandardMaterial({ color: 0xd4d8de, roughness: 0.3, metalness: 0.8 }));
    can.position.set(x, -0.44, 0); sensor.add(can);
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.62, 24), new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.9 }));
    mesh.rotation.x = Math.PI / 2; mesh.position.set(x, -0.8, 0); sensor.add(mesh);
  }
  // Sóng siêu âm: vòng tròn đi từ cảm biến xuống mặt nước
  const pingMat = new THREE.MeshBasicMaterial({ color: 0x6fb1ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  const pings = [0, 1, 2].map(i => { const m = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.7, 32), pingMat.clone()); m.rotation.x = -Math.PI / 2; m.userData.phase = i / 3; tank.add(m); return m; });

  // Ống dẫn + đồng hồ lưu lượng YF-S201 + hạt nước
  const pipeY = () => Math.min(H - 1.2, Math.max(H * 0.78, 3));
  let curve;
  const pipeMat = new THREE.MeshPhysicalMaterial({ color: 0xcfe3f7, transparent: true, opacity: 0.32, roughness: 0.1, depthWrite: false });
  let pipe;
  const meterBody = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 2.6, 28, 1, true), new THREE.MeshStandardMaterial({ color: 0x1d2229, transparent: true, opacity: 0.55, roughness: 0.5, side: THREE.DoubleSide }));
  meterBody.rotation.z = Math.PI / 2; scene.add(meterBody);
  const meterCaps = [-1.3, 1.3].map(dx => { const c = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.12, 0.25, 28), new THREE.MeshStandardMaterial({ color: 0x2a3038, roughness: 0.5 })); c.rotation.z = Math.PI / 2; c.userData.dx = dx; scene.add(c); return c; });
  const rotor = new THREE.Group(); scene.add(rotor);
  for (let i = 0; i < 6; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.08, 0.5), new THREE.MeshStandardMaterial({ color: 0xf2b134, roughness: 0.4 })); b.rotation.x = i * Math.PI / 3; rotor.add(b); }
  function buildPipe() {
    if (pipe) { scene.remove(pipe); pipe.geometry.dispose(); }
    const y = pipeY();
    curve = new THREE.CatmullRomCurve3([new THREE.Vector3(-19, y, 0), new THREE.Vector3(-12, y, 0), new THREE.Vector3(-8.6, y, 0), new THREE.Vector3(-7.1, y - 0.25, 0), new THREE.Vector3(-6.4, y - 1.1, 0)]);
    pipe = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.48, 14, false), pipeMat); pipe.renderOrder = 4; scene.add(pipe);
    meterBody.position.set(-13.5, y, 0); rotor.position.set(-13.5, y, 0);
    for (const c of meterCaps) c.position.set(-13.5 + c.userData.dx, y, 0);
  }
  const NP = 90;
  const drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.2, 8, 6), new THREE.MeshStandardMaterial({ color: 0x9ccaff, roughness: 0.2, emissive: 0x1b4f9a, emissiveIntensity: 0.3 }), NP);
  drops.renderOrder = 5; scene.add(drops);
  const P = Array.from({ length: NP }, () => ({ s: Math.random(), fall: -1, vy: 0, x: 0, z: 0 }));
  const splash = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.55, 28), new THREE.MeshBasicMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  splash.rotation.x = -Math.PI / 2; scene.add(splash);

  // Khối đất + đầu dò LM393 + giọt ẩm
  const SOIL_X = W / 2 + 1 + 3.6, SOIL_H = 4.2;
  const dry = new THREE.Color('#d2ad72'), wet = new THREE.Color('#4a2e1c');
  const soilMat = new THREE.MeshStandardMaterial({ color: dry.clone(), roughness: 1 });
  const soil = new THREE.Mesh(new THREE.BoxGeometry(7.2, SOIL_H, D), soilMat); soil.position.set(SOIL_X, SOIL_H / 2, 0); scene.add(soil);
  const pebbles = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.28, 0), new THREE.MeshStandardMaterial({ color: 0x8c7a66, roughness: 1 }), 26);
  for (let i = 0; i < 26; i++) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(SOIL_X - 3.3 + Math.random() * 6.6, SOIL_H + 0.05, -4.5 + Math.random() * 9),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 3, Math.random() * 3, 0)), new THREE.Vector3(1, 0.6 + Math.random() * 0.6, 1).multiplyScalar(0.6 + Math.random() * 0.8));
    pebbles.setMatrixAt(i, m);
  }
  scene.add(pebbles);
  const probe = new THREE.Group(); probe.position.set(SOIL_X - 0.6, SOIL_H, 2.2); scene.add(probe);
  for (const dx of [-0.35, 0.35]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.2, 0.08), new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.8, roughness: 0.3 })); p.position.set(dx, -0.4, 0); probe.add(p); }
  const probeBoard = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1, 0.12), new THREE.MeshStandardMaterial({ color: 0xb3262e, roughness: 0.6 })); probeBoard.position.y = 1.5; probe.add(probeBoard);
  const NM = 24;
  const moist = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 6), new THREE.MeshStandardMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0.85, roughness: 0.1 }), NM);
  const MP = Array.from({ length: NM }, () => ({ x: SOIL_X - 3.4 + Math.random() * 6.8, z: -4.6 + Math.random() * 9.2, y: Math.random() * SOIL_H, ph: Math.random() * 6.28 }));
  scene.add(moist);

  // Mưa (chế độ 5 ngày tới)
  const NR = 160;
  const rain = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 4), new THREE.MeshBasicMaterial({ color: 0x8fbfff, transparent: true, opacity: 0.55 }), NR);
  const RP = Array.from({ length: NR }, () => ({ x: -16 + Math.random() * 34, z: -7 + Math.random() * 14, y: Math.random() * 26 }));
  scene.add(rain);

  buildTank(); buildPipe();

  // Nhãn HTML gắn vào điểm 3D
  const labels = {};
  for (const k of ['sensor', 'water', 'flow', 'soil']) { const d = document.createElement('div'); d.className = 'v3-label'; $('v3Labels').appendChild(d); labels[k] = d; }
  const tmp = new THREE.Vector3();
  function placeLabel(el, x, y, z, text, color) {
    tmp.set(x, y, z).project(camera);
    const r = renderer.domElement.getBoundingClientRect();
    const hidden = tmp.z > 1 || Math.abs(tmp.x) > 1.1 || Math.abs(tmp.y) > 1.1;
    el.style.display = hidden ? 'none' : '';
    el.style.transform = `translate(${(tmp.x + 1) / 2 * r.width}px, ${(1 - tmp.y) / 2 * r.height}px) translate(-50%, -100%)`;
    if (el.textContent !== text) el.textContent = text;
    el.style.setProperty('--lv', color);
  }

  // ---------- Giao diện sáng / tối ----------
  function applyTheme() {
    const dark = document.documentElement.dataset.theme === 'dark';
    baseMat.color.set(dark ? 0x1c2633 : 0xe6eaf1);
    edgeMat.color.set(dark ? 0x5b86c9 : 0x8fb3e8);
    glassMat.opacity = dark ? 0.1 : 0.16;
  }
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  applyTheme();

  // ---------- Điều khiển: kéo để xoay; nút +/- (hoặc Ctrl + cuộn) để phóng to ----------
  const cv = renderer.domElement;
  let drag = null, idleAt = 0;
  cv.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, id: e.pointerId }; idleAt = performance.now(); cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    view.theta -= (e.clientX - drag.x) * 0.008;
    if (e.pointerType === 'mouse') view.phi = Math.min(1.45, Math.max(0.35, view.phi - (e.clientY - drag.y) * 0.006));
    drag.x = e.clientX; drag.y = e.clientY; idleAt = performance.now();
  });
  const endDrag = () => { drag = null; idleAt = performance.now(); };
  cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);
  cv.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoom(e.deltaY > 0 ? 1.1 : 0.9); }, { passive: false });
  const zoom = f => { view.radius = Math.min(80, Math.max(18, view.radius * f)); idleAt = performance.now(); };
  $('v3ZoomIn').onclick = () => zoom(0.85);
  $('v3ZoomOut').onclick = () => zoom(1.18);
  $('v3Reset').onclick = () => { Object.assign(view, { theta: 0.62, phi: 1.08 }); fitRadius(); idleAt = 0; };
  $('v3Full').onclick = () => {
    const card = $('v3Card');
    if (document.fullscreenElement) document.exitFullscreen(); else if (card.requestFullscreen) card.requestFullscreen().catch(() => {});
  };

  // ---------- Kích thước, chỉ vẽ khi đang thấy ----------
  let visible = true, baseRadius = 38;
  // Khoảng cách camera để cả cảnh (rộng ~40 cm từ đầu ống tới khối đất, cao ~16 cm) vừa khung ở mọi tỉ lệ màn hình
  function fitRadius() {
    const vfov = camera.fov * Math.PI / 180, hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    const halfW = camera.aspect < 1.3 ? 15.5 : 20;   // khung hẹp: cho phép cắt bớt đầu ống dẫn để hộp to hơn
    baseRadius = Math.min(95, Math.max(26, Math.max(halfW / Math.tan(hfov / 2), 9 / Math.tan(vfov / 2)) * 1.02));
    view.radius = baseRadius;
  }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    fitRadius();
  }
  new ResizeObserver(resize).observe(host);
  new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(host);
  resize();

  // ---------- Vòng vẽ ----------
  const clock = new THREE.Clock();
  const m4 = new THREE.Matrix4(), q0 = new THREE.Quaternion(), v3 = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), zero = new THREE.Vector3(0, 0, 0);
  const waterColor = new THREE.Color(LV.normal), tmpC = new THREE.Color();
  let lastTh = '', numAcc = 0;

  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.1);
    stepPlayback(dt);
    if (!visible || document.hidden) return;
    const t = clock.elapsedTime;

    // Đổi chiều cao hộp / ngưỡng thì dựng lại
    const T = th(), key = `${target.hTram}|${T.y}|${T.r}`;
    if (key !== lastTh) { lastTh = key; H = target.hTram; buildTank(); buildPipe(); }

    // Giá trị hiển thị đuổi theo giá trị thật
    const k = reduceMotion ? 1 : 1 - Math.exp(-dt * 3.2);
    for (const n of ['h', 'q', 'w', 'rain']) shown[n] += (target[n] - shown[n]) * k;
    numAcc += dt; if (numAcc > 0.08) { numAcc = 0; paintNumbers(); }

    // Nước
    const h = Math.max(0.05, Math.min(shown.h, H));
    water.scale.y = h;
    tmpC.set(LV[target.water]); waterColor.lerp(tmpC, k); waterMat.color.copy(waterColor);
    surfMat.color.copy(waterColor).lerp(new THREE.Color(0xffffff), 0.35);
    surface.position.y = h + 0.01;
    const pos = surfGeo.attributes.position.array;
    const amp = reduceMotion ? 0 : 0.05 + Math.min(shown.q / 20, 1) * 0.16;
    for (let i = 0; i < pos.length; i += 3) {
      const x = surfBase[i], z = surfBase[i + 2];
      pos[i + 1] = amp * (Math.sin(x * 0.75 + t * 1.9) * Math.cos(z * 0.9 + t * 1.4) + 0.5 * Math.sin((x + z) * 1.6 - t * 2.6));
    }
    surfGeo.attributes.position.needsUpdate = true; surfGeo.computeVertexNormals();

    // Cảnh báo: viền hộp đổi màu, nhấp nháy; đỏ thì có đèn đỏ
    const lvl = target.level, pulse = reduceMotion ? 1 : 0.55 + 0.45 * Math.abs(Math.sin(t * (lvl === 'red' ? 4 : 2.4)));
    edgeMat.color.set(lvl === 'normal' ? (document.documentElement.dataset.theme === 'dark' ? 0x5b86c9 : 0x8fb3e8) : LV[lvl]);
    edgeMat.opacity = lvl === 'normal' ? 0.9 : pulse;
    alarmLight.intensity = lvl === 'red' ? 60 * pulse : lvl === 'yellow' ? 0 : 0;

    // Sóng siêu âm từ cảm biến (y = H + 0.4) xuống mặt nước
    const top = H + 0.4;
    for (const p of pings) {
      const f = (t * 0.7 + p.userData.phase) % 1;
      p.position.set(0, top - f * (top - h), 0);
      p.scale.setScalar(1 + f * 2.2);
      p.material.opacity = reduceMotion ? 0 : (1 - f) * 0.55;
    }

    // Lưu lượng: cánh quạt quay, hạt nước chạy trong ống rồi rơi xuống mặt nước
    const flow = shown.q, active = flow > 0.05 ? Math.round(NP * Math.min(1, 0.15 + flow / 20)) : 0;
    rotor.rotation.x += dt * Math.min(flow, 60) * 0.9;
    const speed = 0.18 + Math.min(flow / 20, 2) * 0.55;
    const end = curve.getPoint(1);
    for (let i = 0; i < NP; i++) {
      const p = P[i];
      if (i >= active) { m4.compose(zero, q0, zero); drops.setMatrixAt(i, m4); continue; }
      if (p.fall < 0) {
        p.s += dt * speed;
        if (p.s >= 1) { p.fall = 0; p.vy = -2 - Math.random(); p.x = end.x + 0.3 + Math.random() * 0.4; p.z = (Math.random() - 0.5) * 0.5; p.y = end.y; }
        else { curve.getPoint(p.s, v3); v3.y += (Math.random() - 0.5) * 0.12; m4.compose(v3, q0, one); drops.setMatrixAt(i, m4); continue; }
      }
      p.vy -= 30 * dt; p.y += p.vy * dt;
      if (p.y <= h) { p.s = Math.random() * 0.15; p.fall = -1; }
      v3.set(p.x, p.y, p.z); m4.compose(v3, q0, one); drops.setMatrixAt(i, m4);
    }
    drops.instanceMatrix.needsUpdate = true;
    splash.position.set(end.x + 0.5, h + 0.03, 0);
    const sf = (t * 1.6) % 1;
    splash.scale.setScalar(1 + sf * 3); splash.material.opacity = active ? (1 - sf) * 0.6 : 0;

    // Độ ẩm đất: màu đất + giọt ẩm khi > 60 %
    const wN = shown.w / 100;
    soilMat.color.copy(dry).lerp(wet, Math.pow(wN, 0.8));
    const showMoist = Math.max(0, (shown.w - 60) / 40);
    for (let i = 0; i < NM; i++) {
      const m = MP[i], s = showMoist * (0.6 + 0.4 * Math.sin(t * 2 + m.ph)) * (i < NM * showMoist + 2 ? 1 : 0);
      v3.set(m.x, Math.min(m.y, SOIL_H) , m.z);
      // giọt nằm trên mặt và hai mặt bên trước / sau
      if (i % 3 === 0) v3.y = SOIL_H + 0.1; else v3.z = i % 2 ? D / 2 + 0.05 : -D / 2 - 0.05;
      m4.compose(v3, q0, one.clone().multiplyScalar(Math.max(0, s))); moist.setMatrixAt(i, m4);
    }
    moist.instanceMatrix.needsUpdate = true;

    // Mưa (chỉ chế độ 5 ngày tới)
    const rainN = mode === 'outlook' ? Math.round(NR * Math.min(1, shown.rain / 15)) : 0;
    for (let i = 0; i < NR; i++) {
      const r = RP[i];
      if (i >= rainN) { m4.compose(zero, q0, zero); rain.setMatrixAt(i, m4); continue; }
      r.y -= dt * 22; if (r.y < 0) { r.y = 26; r.x = -16 + Math.random() * 34; }
      v3.set(r.x, r.y, r.z); m4.compose(v3, q0, one); rain.setMatrixAt(i, m4);
    }
    rain.instanceMatrix.needsUpdate = true;

    // Camera: tự lắc nhẹ khi không chạm
    if (!drag && !reduceMotion && performance.now() - idleAt > 5000) view.theta = 0.62 + Math.sin(t * 0.12) * 0.45;
    camera.position.set(view.tx + view.radius * Math.sin(view.phi) * Math.sin(view.theta), view.ty + view.radius * Math.cos(view.phi), view.tz + view.radius * Math.sin(view.phi) * Math.cos(view.theta));
    camera.lookAt(view.tx, view.ty, view.tz);

    renderer.render(scene, camera);

    // Nhãn (khung hẹp: rút gọn, bỏ nhãn cảm biến siêu âm cho đỡ chồng nhau)
    const d = Math.max(0, H - shown.h), compact = host.clientWidth < 520;
    const f = (x, n) => target.has ? x.toFixed(n) : '—';   // chưa có số đo thì hiện gạch, không hiện 0
    const c = lv => target.has ? LV_UI[lv] : 'var(--muted)';
    labels.sensor.hidden = compact;
    if (!compact) placeLabel(labels.sensor, 0, H + 2.2, 0, `HC-SR04 · cách mặt nước ${f(d, 1)} cm`, 'var(--accent)');
    placeLabel(labels.water, compact ? 0 : W / 2 - 1, h + 0.6, D / 2, compact ? `${f(shown.h, 1)} cm` : `Mực nước ${f(shown.h, 1)} cm`, c(target.water));
    placeLabel(labels.flow, -13.5, pipeY() + 1.6, 0, compact ? `${f(shown.q, 1)} L/p` : `YF-S201 · ${f(shown.q, 1)} L/phút`, c(target.flow));
    placeLabel(labels.soil, SOIL_X, SOIL_H + 1.4, 0, compact ? `${f(shown.w, 0)} %` : `Độ ẩm đất ${f(shown.w, 0)} %`, c(target.soil));
  }
  frame();
}

// Lúc nạp: lấy ngay bản tin đã có (nếu script gốc đã vẽ xong)
{ const l = glob('last', null); if (l && l.data && l.data.length) setFromLive(l.data); else paintPanel(); }
