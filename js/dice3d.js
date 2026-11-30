// Dados 3D: os dados rolam na tela de todo mundo, com a cor de quem rolou.
// O resultado já vem decidido (dice.js, com crypto). Aqui a gente simula o arremesso,
// vê em que face cada dado parou e troca os números das faces para mostrar o valor sorteado.
import { lsGet } from './store.js';

const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';
const SUPPORTED = new Set([4, 6, 8, 10, 12, 20, 100, 'F']);
const MAX_DICE = 20;
const STEP = 1 / 120, FPS = 60;

let T = null, loading = null;
let renderer, scene, camera, canvas, labelsEl;
const bounds = { x0: -10, x1: 10, z0: -8, z1: 8 };
let hz = 11, hx = 15;
const groups = [];
let raf = 0;
const defs = {}, matCache = new Map();

export const diceMode = () => lsGet('ml.dice3d', 'all');
export function diceWanted(S) {
  const m = diceMode();
  return m === 'all' || (m === 'combat' && !!(S && S.initiative && S.initiative.active));
}

// dados que a rolagem gera (d% vira dezena + unidade)
export function diceOf(roll, color) {
  const out = [];
  for (const p of roll.parts || []) {
    if (!p.rolls || !SUPPORTED.has(p.sides)) continue;
    for (const r of p.rolls) {
      const c = r.drop ? '#7d828c' : color;
      if (p.sides === 100) {
        out.push({ type: 100, value: Math.floor((r.v % 100) / 10), color: c });
        out.push({ type: '10u', value: r.v % 10, color: c });
      } else out.push({ type: p.sides, value: r.v, color: c });
    }
  }
  return out.slice(0, MAX_DICE);
}

async function init() {
  if (T) return true;
  if (!loading) loading = import(THREE_URL).then(m => { T = m; setup(); }).catch(e => { console.warn('dados 3D indisponíveis', e); loading = null; });
  await loading;
  return !!T;
}

function setup() {
  canvas = document.createElement('canvas');
  canvas.id = 'dice3d';
  labelsEl = document.createElement('div');
  labelsEl.id = 'dice-labels';
  document.body.append(canvas, labelsEl);
  renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  scene = new T.Scene();
  camera = new T.PerspectiveCamera(32, 1, 1, 200);
  camera.position.set(0, 40, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  scene.add(new T.AmbientLight(0xffffff, 1.1));
  const sun = new T.DirectionalLight(0xffffff, 2.4);
  sun.position.set(9, 30, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 80 });
  scene.add(sun);
  const floor = new T.Mesh(new T.PlaneGeometry(300, 300), new T.ShadowMaterial({ opacity: 0.38 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  resize();
  window.addEventListener('resize', resize);
}

function resize() {
  const W = window.innerWidth, H = window.innerHeight;
  renderer.setSize(W, H, false);
  camera.aspect = W / H;
  camera.updateProjectionMatrix();
  hz = camera.position.y * Math.tan((camera.fov / 2) * Math.PI / 180);
  hx = hz * camera.aspect;
}

// área livre do tabuleiro (sem barra lateral, barra de ferramentas e topo)
function fitBounds() {
  const W = window.innerWidth, H = window.innerHeight, k = (2 * hz) / H;
  let left = W > 700 ? 70 : 50, right = 10, top = W > 700 ? 110 : 100, bottom = 16;
  const sb = document.getElementById('sidebar');
  if (sb) {
    const r = sb.getBoundingClientRect();
    if (r.width > W * 0.9) bottom = Math.max(bottom, H - r.top); else if (r.left < W) right = Math.max(right, W - r.left);
  }
  if (W - left - right < 240) { left = 10; right = 10; }
  if (H - top - bottom < 220) { top = 60; bottom = 10; }
  Object.assign(bounds, { x0: -hx + left * k + 0.4, x1: hx - right * k - 0.4, z0: -hz + top * k + 0.4, z1: hz - bottom * k - 0.4 });
}

// ---------- geometria ----------
function polysFromGeometry(geo) {
  const pos = geo.toNonIndexed().attributes.position, groupsByN = new Map();
  for (let i = 0; i < pos.count; i += 3) {
    const a = new T.Vector3().fromBufferAttribute(pos, i), b = new T.Vector3().fromBufferAttribute(pos, i + 1), c = new T.Vector3().fromBufferAttribute(pos, i + 2);
    const n = new T.Vector3().subVectors(b, a).cross(new T.Vector3().subVectors(c, a)).normalize();
    const key = n.toArray().map(v => v.toFixed(2)).join(',');
    if (!groupsByN.has(key)) groupsByN.set(key, []);
    const L = groupsByN.get(key);
    for (const p of [a, b, c]) if (!L.some(q => q.distanceTo(p) < 1e-4)) L.push(p);
  }
  return [...groupsByN.values()];
}

function d10Polys() {
  const e = 0.105, c36 = Math.cos(Math.PI / 5), h = e * (1 + c36) / (1 - c36);
  const top = new T.Vector3(0, h, 0), bot = new T.Vector3(0, -h, 0);
  const ring = Array.from({ length: 10 }, (_, k) => new T.Vector3(Math.cos(k * Math.PI / 5), k % 2 ? -e : e, Math.sin(k * Math.PI / 5)));
  const R = k => ring[(k + 10) % 10];
  const polys = [];
  for (let i = 0; i < 5; i++) {
    polys.push([top, R(2 * i), R(2 * i + 1), R(2 * i + 2)]);
    polys.push([bot, R(2 * i + 1), R(2 * i + 2), R(2 * i + 3)]);
  }
  return polys;
}

function getDef(type) {
  if (defs[type]) return defs[type];
  let polys;
  switch (type) {
    case 4: polys = polysFromGeometry(new T.TetrahedronGeometry(1)); break;
    case 6: case 'F': polys = polysFromGeometry(new T.BoxGeometry(1, 1, 1)); break;
    case 8: polys = polysFromGeometry(new T.OctahedronGeometry(1)); break;
    case 12: polys = polysFromGeometry(new T.DodecahedronGeometry(1)); break;
    case 20: polys = polysFromGeometry(new T.IcosahedronGeometry(1)); break;
    default: polys = d10Polys();
  }
  const R = { 4: 1.3, 6: 1.05, F: 1.05, 8: 1.12, 12: 1.12, 20: 1.18 }[type] || 1.08;
  let maxr = 0;
  polys.forEach(P => P.forEach(p => { maxr = Math.max(maxr, p.length()); }));
  const verts = [];
  const vid = p => { let i = verts.findIndex(q => q.distanceTo(p) < 1e-4); if (i < 0) { verts.push(p.clone()); i = verts.length - 1; } return i; };
  const faces = polys.map(P0 => {
    const P = P0.map(p => p.clone().multiplyScalar(R / maxr));
    const c = P.reduce((s, p) => s.add(p), new T.Vector3()).divideScalar(P.length);
    const n = c.clone().normalize();
    const u = P[0].clone().sub(c).normalize(), w = new T.Vector3().crossVectors(n, u);
    P.sort((a, b) => Math.atan2(a.clone().sub(c).dot(w), a.clone().sub(c).dot(u)) - Math.atan2(b.clone().sub(c).dot(w), b.clone().sub(c).dot(u)));
    return { pts: P, c, n, inr: c.dot(n), vi: P.map(vid) };
  });
  // geometria com um grupo (material) por face e UV plano centrado
  const positions = [], normals = [], uvs = [], geo = new T.BufferGeometry();
  faces.forEach((f, fi) => {
    const start = positions.length / 3;
    const u = f.pts[0].clone().sub(f.c).normalize(), w = new T.Vector3().crossVectors(f.n, u);
    const rmax = Math.max(...f.pts.map(p => p.distanceTo(f.c)));
    const uv = p => [0.5 + p.clone().sub(f.c).dot(u) * 0.5 / rmax, 0.5 + p.clone().sub(f.c).dot(w) * 0.5 / rmax];
    f.cornerUV = f.pts.map(uv);
    for (let k = 0; k < f.pts.length; k++) {
      for (const p of [f.c, f.pts[k], f.pts[(k + 1) % f.pts.length]]) {
        positions.push(p.x, p.y, p.z); normals.push(f.n.x, f.n.y, f.n.z); uvs.push(...uv(p));
      }
    }
    geo.addGroup(start, f.pts.length * 3, fi);
  });
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  const edges = new T.EdgesGeometry(geo, 10);
  const d = { type, faces, verts, R, geo, edges, rad: faces[0].inr * 0.5 + R * 0.5 };
  defs[type] = d;
  return d;
}

// rótulos e valores iniciais de cada face (ou de cada vértice, no d4)
function baseLabels(type, n) {
  if (type === 'F') return { labels: ['+', '+', '−', '−', '', ''], values: [1, 1, -1, -1, 0, 0] };
  if (type === 100) return { labels: Array.from({ length: 10 }, (_, i) => i ? String(i * 10) : '00'), values: [...Array(10).keys()] };
  if (type === '10u') return { labels: Array.from({ length: 10 }, (_, i) => String(i)), values: [...Array(10).keys()] };
  return { labels: Array.from({ length: n }, (_, i) => String(i + 1)), values: Array.from({ length: n }, (_, i) => i + 1) };
}

const lum = hex => { const n = parseInt((hex || '#888').slice(1, 7), 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255; };

function faceMaterial(type, color, label, corners) {
  const key = type + '|' + color + '|' + (corners ? corners.map(c => c.t).join(',') : label);
  if (matCache.has(key)) return matCache.get(key);
  const S = 128, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = color; g.fillRect(0, 0, S, S);
  const ink = lum(color) > 0.58 ? '#17191e' : '#fbf6ea';
  g.fillStyle = ink; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (corners) {
    g.font = 'bold 30px system-ui, sans-serif';
    for (const c of corners) {
      const px = c.uv[0] * S, py = (1 - c.uv[1]) * S;
      const x = S / 2 + (px - S / 2) * 0.6, y = S / 2 + (py - S / 2) * 0.6;
      g.save(); g.translate(x, y); g.rotate(Math.atan2(py - S / 2, px - S / 2) + Math.PI / 2); g.fillText(c.t, 0, 0); g.restore();
    }
  } else if (label) {
    const base = { 6: 58, F: 84, 8: 44, 12: 40, 20: 32, 100: 30, '10u': 38, 10: 36 }[type] || 36;
    g.font = `bold ${label.length > 1 ? base * 0.8 : base}px system-ui, sans-serif`;
    g.fillText(label, S / 2, S / 2 + 2);
    if ((label === '6' || label === '9') && type !== 'F') g.fillRect(S / 2 - 9, S / 2 + base * 0.42, 18, 3);
  }
  const tex = new T.CanvasTexture(cv);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  const m = new T.MeshStandardMaterial({ map: tex, roughness: 0.38, metalness: 0.08 });
  matCache.set(key, m);
  if (matCache.size > 400) { const k = matCache.keys().next().value; matCache.get(k).map.dispose(); matCache.get(k).dispose(); matCache.delete(k); }
  return m;
}

// ---------- simulação ----------
const rand = (a, b) => a + Math.random() * (b - a);

function simulate(list) {
  const up = new T.Vector3(0, 1, 0), down = new T.Vector3(0, -1, 0);
  const side = Math.floor(Math.random() * 3); // 0 esquerda, 1 direita, 2 baixo
  const B = bounds, cx = (B.x0 + B.x1) / 2, cz = (B.z0 + B.z1) / 2, wx = (B.x1 - B.x0) / 2, wz = (B.z1 - B.z0) / 2;
  const aim = new T.Vector3(cx + rand(-wx, wx) * 0.3, 0, cz + rand(-wz, wz) * 0.3);
  const bodies = list.map((d, i) => {
    const def = getDef(d.type);
    const off = new T.Vector3(rand(-1.5, 1.5), 0, rand(-1.5, 1.5)).add(new T.Vector3((i % 4) * 0.8, 0, Math.floor(i / 4) * 0.8));
    const pos = side === 2
      ? new T.Vector3(cx + rand(-wx, wx) * 0.5, rand(4, 7), B.z1 - 1.5).add(off)
      : new T.Vector3(side ? B.x1 - 1.5 : B.x0 + 1.5, rand(4, 7), cz + rand(-wz, wz) * 0.4).add(off);
    pos.x = Math.max(B.x0 + 1, Math.min(B.x1 - 1, pos.x));
    pos.z = Math.max(B.z0 + 1, Math.min(B.z1 - 1, pos.z));
    const vel = aim.clone().sub(pos).setY(0).normalize().multiplyScalar(rand(15, 22)).setY(rand(-2, 3));
    const w = new T.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar(rand(14, 24));
    const q = new T.Quaternion().setFromEuler(new T.Euler(rand(0, 6.3), rand(0, 6.3), rand(0, 6.3)));
    return { d, def, pos, vel, w, q, r: def.rad, frames: [], state: 'fly', impacts: [] };
  });
  const dq = new T.Quaternion(), tmp = new T.Vector3();
  let t = 0, steps = 0;
  while (t < 4.5) {
    let alive = 0;
    for (const b of bodies) {
      if (b.state === 'done') continue;
      alive++;
      if (b.state === 'snap') {
        b.k = Math.min(1, b.k + STEP / 0.28);
        const e = 1 - Math.pow(1 - b.k, 3);
        b.q.copy(b.q0).slerp(b.tq, e);
        b.pos.y = b.y0 + (b.ty - b.y0) * e;
        b.pos.addScaledVector(b.vel, STEP);
        b.vel.multiplyScalar(0.9);
        if (b.k >= 1) b.state = 'done';
        continue;
      }
      b.vel.y -= 34 * STEP;
      b.pos.addScaledVector(b.vel, STEP);
      let floor = false;
      if (b.pos.y < b.r) {
        b.pos.y = b.r; floor = true;
        if (b.vel.y < 0) {
          if (-b.vel.y > 2.5) b.impacts.push([t, Math.min(1, -b.vel.y / 14)]);
          b.vel.y = -b.vel.y * 0.38;
          if (b.vel.y < 0.6) b.vel.y = 0;
        }
        b.vel.x *= 0.986; b.vel.z *= 0.986;
        tmp.set(b.vel.z, 0, -b.vel.x).divideScalar(b.r);
        b.w.lerp(tmp, 0.06);
        b.w.multiplyScalar(0.985);
      }
      if (b.pos.x < B.x0 + b.r || b.pos.x > B.x1 - b.r) { b.pos.x = Math.max(B.x0 + b.r, Math.min(B.x1 - b.r, b.pos.x)); b.vel.x *= -0.6; b.impacts.push([t, 0.4]); }
      if (b.pos.z < B.z0 + b.r || b.pos.z > B.z1 - b.r) { b.pos.z = Math.max(B.z0 + b.r, Math.min(B.z1 - b.r, b.pos.z)); b.vel.z *= -0.6; b.impacts.push([t, 0.4]); }
      const ang = b.w.length();
      if (ang > 1e-5) { dq.setFromAxisAngle(tmp.copy(b.w).divideScalar(ang), ang * STEP); b.q.premultiply(dq).normalize(); }
      const speed = Math.hypot(b.vel.x, b.vel.z);
      if ((floor && speed < 0.9 && b.vel.y === 0 && ang < 2.5) || t > 3.3) {
        // escolhe a face que ficou mais virada para cima (no d4, a de baixo) e acomoda o dado
        const want = b.def.type === 4 ? down : up;
        let best = 0, bd = -2;
        b.def.faces.forEach((f, fi) => { const dd = f.n.clone().applyQuaternion(b.q).dot(want); if (dd > bd) { bd = dd; best = fi; } });
        const fn = b.def.faces[best].n.clone().applyQuaternion(b.q);
        b.rest = best;
        b.q0 = b.q.clone();
        b.tq = new T.Quaternion().setFromUnitVectors(fn, want).multiply(b.q);
        b.y0 = b.pos.y;
        b.ty = b.def.faces[best].inr;
        b.k = 0; b.state = 'snap';
      }
    }
    // colisão simples entre dados
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i], c = bodies[j];
      if (a.state !== 'fly' && c.state !== 'fly') continue;
      tmp.subVectors(c.pos, a.pos);
      const dist = tmp.length(), min = (a.r + c.r) * 0.95;
      if (dist > 0 && dist < min) {
        tmp.divideScalar(dist);
        const push = (min - dist) / 2;
        a.pos.addScaledVector(tmp, -push); c.pos.addScaledVector(tmp, push);
        const va = a.vel.dot(tmp), vc = c.vel.dot(tmp);
        if (va - vc > 0) {
          a.vel.addScaledVector(tmp, (vc - va) * 0.8); c.vel.addScaledVector(tmp, (va - vc) * 0.8);
          if (va - vc > 3) a.impacts.push([t, Math.min(1, (va - vc) / 16)]);
        }
      }
    }
    if (steps % 2 === 0) for (const b of bodies) b.frames.push([b.pos.x, b.pos.y, b.pos.z, b.q.x, b.q.y, b.q.z, b.q.w]);
    t += STEP; steps++;
    if (!alive) break;
  }
  return bodies;
}

// troca os números para que a face que ficou em cima mostre o valor sorteado
function buildMesh(b) {
  const { def, d } = b;
  const mats = [];
  if (def.type === 4) {
    const vals = [1, 2, 3, 4];
    const top = [0, 1, 2, 3].find(v => !def.faces[b.rest].vi.includes(v));
    const want = vals.indexOf(d.value);
    if (want >= 0) [vals[top], vals[want]] = [vals[want], vals[top]];
    def.faces.forEach(f => mats.push(faceMaterial(4, d.color, null, f.vi.map((v, k) => ({ t: String(vals[v]), uv: f.cornerUV[k] })))));
  } else {
    const { labels, values } = baseLabels(d.type, def.faces.length);
    const k = values.indexOf(d.value);
    if (values[b.rest] !== d.value && k >= 0) {
      [labels[b.rest], labels[k]] = [labels[k], labels[b.rest]];
      [values[b.rest], values[k]] = [values[k], values[b.rest]];
    }
    def.faces.forEach((f, fi) => mats.push(faceMaterial(d.type, d.color, labels[fi])));
  }
  const mesh = new T.Mesh(def.geo, mats);
  mesh.castShadow = true;
  const ec = lum(d.color) > 0.58 ? 0x000000 : 0xffffff;
  mesh.add(new T.LineSegments(def.edges, new T.LineBasicMaterial({ color: ec, transparent: true, opacity: 0.25 })));
  return mesh;
}

// ---------- som ----------
let actx = null;
function clack(when, vol) {
  if (!lsGet('ml.sfx', true)) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const len = Math.floor(actx.sampleRate * 0.05), buf = actx.createBuffer(1, len, actx.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
    const src = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain();
    src.buffer = buf; f.type = 'bandpass'; f.frequency.value = 1800 + Math.random() * 1800; f.Q.value = 1.2;
    g.gain.value = 0.35 * vol;
    src.connect(f).connect(g).connect(actx.destination);
    src.start(actx.currentTime + Math.max(0, when));
  } catch {}
}

// ---------- reprodução ----------
function loop(now) {
  raf = 0;
  for (let gi = groups.length - 1; gi >= 0; gi--) {
    const g = groups[gi];
    if (now < g.start) continue;
    if (!g.added) { g.added = true; g.bodies.forEach(b => scene.add(b.mesh)); g.bodies.forEach(b => b.impacts.forEach(([t, v]) => clack(t, v))); }
    const i = Math.floor((now - g.start) / 1000 * FPS);
    let done = true;
    for (const b of g.bodies) {
      const f = b.frames[Math.min(i, b.frames.length - 1)];
      b.mesh.position.set(f[0], f[1], f[2]);
      b.mesh.quaternion.set(f[3], f[4], f[5], f[6]);
      if (i < b.frames.length - 1) done = false;
    }
    if (done && !g.settled) { g.settled = now; showLabel(g); g.resolve(); }
    if (g.settled) {
      const age = now - g.settled - g.hold;
      if (age > 0) {
        const s = Math.max(0.001, 1 - age / 350);
        g.bodies.forEach(b => b.mesh.scale.setScalar(s));
        if (age > 350) { g.bodies.forEach(b => scene.remove(b.mesh)); g.label && g.label.remove(); groups.splice(gi, 1); }
      }
    }
  }
  renderer.render(scene, camera);
  if (groups.length) raf = requestAnimationFrame(loop);
  else canvas.classList.remove('on');
}

function showLabel(g) {
  if (!g.caption) return;
  const c = new T.Vector3();
  g.bodies.forEach(b => c.add(b.mesh.position));
  c.divideScalar(g.bodies.length).project(camera);
  const x = (c.x + 1) / 2 * window.innerWidth, y = (1 - c.y) / 2 * window.innerHeight;
  const el = document.createElement('div');
  el.className = 'dice-label ' + (g.caption.cls || '');
  el.style.left = Math.max(90, Math.min(window.innerWidth - 90, x)) + 'px';
  el.style.top = Math.max(70, y - 70) + 'px';
  el.style.setProperty('--c', g.color);
  el.innerHTML = g.caption.html;
  labelsEl.appendChild(el);
  g.label = el;
}

// rolls: lista de rolagens jogadas em sequência; captions: [{html, cls}] para cada uma
export async function throwDice(rolls, { color = '#e0a43a', captions = [], hold = 1700 } = {}) {
  const sets = rolls.map(r => diceOf(r, color));
  if (!sets.some(s => s.length)) return;
  if (!(await init())) return;
  canvas.classList.add('on');
  fitBounds();
  let start = performance.now() + 30;
  const done = [];
  sets.forEach((list, k) => {
    if (!list.length) return;
    const bodies = simulate(list);
    bodies.forEach(b => { b.mesh = buildMesh(b); });
    const dur = Math.max(...bodies.map(b => b.frames.length)) / FPS * 1000;
    const g = { bodies, start, hold: k < sets.length - 1 ? 600 : hold, color, caption: captions[k] };
    done.push(new Promise(res => { g.resolve = res; }));
    groups.push(g);
    // a próxima rolagem (ex.: dano) entra quando a anterior para
    start += dur + 450;
  });
  if (!raf) raf = requestAnimationFrame(loop);
  await Promise.all(done);
}

export function preload() { return init(); }
