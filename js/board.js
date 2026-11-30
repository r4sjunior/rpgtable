// Tabuleiro: câmera, renderização em canvas, visão dinâmica (paredes/luzes), névoa e ferramentas.
import { ownsToken, uid, CONDITIONS, currentTurn } from './state.js';

const COND_ICON = Object.fromEntries(CONDITIONS.map(c => [c[0], c[1]]));

export function createBoard(canvas, app) {
  const ctx = canvas.getContext('2d');
  const mask = document.createElement('canvas');
  const mctx = mask.getContext('2d');
  const fogCanvas = document.createElement('canvas');
  const fctx = fogCanvas.getContext('2d');
  let fogSig = '', fogScale = 1;

  const cam = { x: 1400, y: 1050, z: 0.5 };
  let W = 0, H = 0, dpr = 1, dirty = true;
  const sel = new Set();
  let hover = null;
  let action = null;          // ação em curso do ponteiro
  const pointers = new Map(); // toques ativos
  let pinch = null;
  let spaceDown = false;
  const fxMeasures = new Map(); // cid -> {pts,color,name,t}
  const pings = [];             // {x,y,color,t}
  const floats = [];            // textos flutuantes de dano {id,text,color,t}
  const imgCache = new Map();
  const polyCache = new Map();

  // ---------- utilidades ----------
  const S = () => app.S();
  const scene = () => S().scenes[app.sid()];
  const g = () => scene().grid.size;
  const toWorld = (sx, sy) => ({ x: (sx - W / 2) / cam.z + cam.x, y: (sy - H / 2) / cam.z + cam.y });
  const unitsToPx = u => (u / (scene().grid.unit || 1)) * g();
  const markDirty = () => { dirty = true; };

  function img(id) {
    if (!id) return null;
    const data = S().assets[id];
    if (!data) return null;
    let im = imgCache.get(id);
    if (!im) {
      im = new Image();
      im.onload = markDirty;
      im.src = data;
      imgCache.set(id, im);
    }
    return im.complete && im.naturalWidth ? im : null;
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = mask.width = Math.round(W * dpr);
    canvas.height = mask.height = Math.round(H * dpr);
    dirty = true;
  }
  window.addEventListener('resize', resize);
  resize();

  function worldTransform(c) {
    c.setTransform(dpr * cam.z, 0, 0, dpr * cam.z, dpr * (W / 2 - cam.x * cam.z), dpr * (H / 2 - cam.y * cam.z));
  }

  function centerView() {
    const sc = scene();
    if (!sc) return;
    cam.x = sc.w / 2; cam.y = sc.h / 2;
    cam.z = Math.min((W - 80) / sc.w, (H - 80) / sc.h, 1.5);
    dirty = true;
  }

  function snap(v, off) { const s = g(); return Math.round((v - off) / s) * s + off; }
  function snapPoint(x, y, half = true) {
    const sc = scene(), s = half ? g() / 2 : g();
    return { x: Math.round((x - sc.grid.ox) / s) * s + sc.grid.ox, y: Math.round((y - sc.grid.oy) / s) * s + sc.grid.oy };
  }

  // ---------- tokens ----------
  function tv(t) { // visão resolvida do token (com ficha vinculada)
    const ch = t.charId ? S().chars[t.charId] : null;
    return {
      ...t,
      name: t.name || (ch && ch.name) || '',
      img: t.img || (ch && ch.img) || null,
      color: (ch && ch.color) || t.color,
      hp: ch ? ch.hp : t.hp, hpMax: ch ? ch.hpMax : t.hpMax,
    };
  }
  const tokenRect = t => { const s = (t.size || 1) * g(); return { x: t.x, y: t.y, w: s, h: s, cx: t.x + s / 2, cy: t.y + s / 2 }; };
  const canControl = t => app.me.gm || ownsToken(t, app.me.cid);

  function tokenList() { return Object.values(scene().tokens).sort((a, b) => (a.z || 0) - (b.z || 0)); }

  function tokenAt(wx, wy) {
    const list = tokenList().filter(t => visibleToMe(t));
    for (let i = list.length - 1; i >= 0; i--) {
      const r = tokenRect(list[i]);
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) return list[i];
    }
    return null;
  }

  // ---------- visão dinâmica ----------
  function blockingSegs(sc) {
    const segs = [];
    for (const w of Object.values(sc.walls)) {
      if (w.door && w.open) continue;
      segs.push([w.x1, w.y1, w.x2, w.y2]);
    }
    segs.push([0, 0, sc.w, 0], [sc.w, 0, sc.w, sc.h], [sc.w, sc.h, 0, sc.h], [0, sc.h, 0, 0]);
    return segs;
  }
  function wallsSig(sc) {
    let s = sc.w + ',' + sc.h;
    for (const w of Object.values(sc.walls)) s += `|${w.x1},${w.y1},${w.x2},${w.y2},${w.door && w.open ? 1 : 0}`;
    return s;
  }
  function visPoly(px, py, segs, sig) {
    const key = sig + '@' + Math.round(px) + ',' + Math.round(py);
    const c = polyCache.get(key);
    if (c) return c;
    const angles = [];
    for (const s of segs) {
      for (const [x, y] of [[s[0], s[1]], [s[2], s[3]]]) {
        const a = Math.atan2(y - py, x - px);
        angles.push(a - 0.00005, a, a + 0.00005);
      }
    }
    const pts = [];
    for (const a of angles) {
      const dx = Math.cos(a), dy = Math.sin(a);
      let best = Infinity;
      for (const s of segs) {
        const ex = s[2] - s[0], ey = s[3] - s[1];
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const qx = s[0] - px, qy = s[1] - py;
        const t = (qx * ey - qy * ex) / den;
        const u = (qx * dy - qy * dx) / den;
        if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
      }
      if (best < Infinity) pts.push([a, px + dx * best, py + dy * best]);
    }
    pts.sort((p, q) => p[0] - q[0]);
    const poly = pts.map(p => [p[1], p[2]]);
    if (polyCache.size > 400) polyCache.clear();
    polyCache.set(key, poly);
    return poly;
  }
  function inPoly(x, y, poly) {
    let ins = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  }
  function pathPoly(c, poly) {
    c.beginPath();
    poly.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  }
  function segIntersect(a, b, c, d) {
    const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
    const den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-9) return false;
    const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
    const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
    return t > 0.001 && t < 0.999 && u >= 0 && u <= 1;
  }
  function blockedPath(x1, y1, x2, y2) {
    for (const w of Object.values(scene().walls)) {
      if (w.door && w.open) continue;
      if (segIntersect([x1, y1], [x2, y2], [w.x1, w.y1], [w.x2, w.y2])) return true;
    }
    return false;
  }

  // fontes de luz: luzes do cenário + tokens com luz
  function lightSources(sc) {
    const L = Object.values(sc.lights).map(l => ({ x: l.x, y: l.y, dim: unitsToPx(l.dim), bright: unitsToPx(l.bright), color: l.color }));
    for (const t of Object.values(sc.tokens)) {
      if (t.light && t.light > 0 && !(t.hidden && !app.me.gm)) {
        const r = tokenRect(t);
        L.push({ x: r.cx, y: r.cy, dim: unitsToPx(t.light), bright: unitsToPx(t.light / 2), color: t.lightColor || '#ffc874' });
      }
    }
    return L;
  }

  // quem enxerga para mim (tokens que dão visão)
  function seers() {
    const sc = scene();
    if (app.me.gm) {
      if (!app.gmPreview) return null;
      const chosen = [...sel].map(id => sc.tokens[id]).filter(Boolean);
      return chosen.length ? chosen : Object.values(sc.tokens).filter(t => t.owners && t.owners.length);
    }
    return Object.values(sc.tokens).filter(t => ownsToken(t, app.me.cid) && t.vision !== false);
  }

  let visCtx = null; // calculado a cada frame
  function computeVision() {
    const sc = scene();
    visCtx = null;
    if (!sc.vision) return;
    const who = seers();
    if (!who) return; // Mestre sem prévia: vê tudo
    const segs = blockingSegs(sc), sig = wallsSig(sc);
    const eyes = who.map(t => {
      const r = tokenRect(t);
      const cx = Math.min(Math.max(r.cx, 1), sc.w - 1), cy = Math.min(Math.max(r.cy, 1), sc.h - 1);
      return { x: cx, y: cy, sight: unitsToPx(t.sight || 0), poly: visPoly(cx, cy, segs, sig) };
    });
    const lights = sc.globalLight ? [] : lightSources(sc).map(l => ({ ...l, poly: visPoly(l.x, l.y, segs, sig) }));
    visCtx = { eyes, lights, global: sc.globalLight };
  }
  function pointVisible(x, y) {
    if (!visCtx) return true;
    for (const e of visCtx.eyes) {
      if (!inPoly(x, y, e.poly)) continue;
      if (visCtx.global) return true;
      if (Math.hypot(x - e.x, y - e.y) <= e.sight) return true;
      for (const l of visCtx.lights) if (Math.hypot(x - l.x, y - l.y) <= l.dim && inPoly(x, y, l.poly)) return true;
    }
    return false;
  }
  function fogHidden(x, y) {
    const sc = scene();
    if (!sc.fog.enabled || app.me.gm) return false;
    // lê da textura de névoa
    const px = Math.floor(x * fogScale), py = Math.floor(y * fogScale);
    if (px < 0 || py < 0 || px >= fogCanvas.width || py >= fogCanvas.height) return true;
    try { return fctx.getImageData(px, py, 1, 1).data[3] > 128; } catch { return false; }
  }
  function visibleToMe(t) {
    if (app.me.gm) return true;
    if (t.hidden) return false;
    if (ownsToken(t, app.me.cid)) return true;
    const r = tokenRect(t);
    if (!pointVisible(r.cx, r.cy)) return false;
    if (fogHidden(r.cx, r.cy)) return false;
    return true;
  }

  // ---------- névoa manual ----------
  function rebuildFog(sc) {
    const sig = sc.id + sc.fog.base + sc.fog.ops.length + sc.w + 'x' + sc.h;
    if (sig === fogSig) return;
    fogSig = sig;
    fogScale = Math.min(1, 2048 / Math.max(sc.w, sc.h));
    fogCanvas.width = Math.ceil(sc.w * fogScale); fogCanvas.height = Math.ceil(sc.h * fogScale);
    fctx.setTransform(fogScale, 0, 0, fogScale, 0, 0);
    fctx.globalCompositeOperation = 'source-over';
    fctx.clearRect(0, 0, sc.w, sc.h);
    if (sc.fog.base === 'hidden') { fctx.fillStyle = '#07080b'; fctx.fillRect(0, 0, sc.w, sc.h); }
    for (const o of sc.fog.ops) {
      fctx.globalCompositeOperation = o.mode === 'reveal' ? 'destination-out' : 'source-over';
      fctx.fillStyle = '#07080b';
      if (o.shape === 'poly') { pathPoly(fctx, o.pts); fctx.fill(); }
      else fctx.fillRect(o.x, o.y, o.w, o.h);
    }
    fctx.globalCompositeOperation = 'source-over';
  }

  let floorPat = null;
  function floorPattern() {
    if (floorPat) return floorPat;
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d'), d = g.createImageData(256, 256);
    for (let i = 0; i < d.data.length; i += 4) {
      const n = Math.random() * 14;
      d.data[i] = 34 + n; d.data[i + 1] = 33 + n; d.data[i + 2] = 38 + n; d.data[i + 3] = 255;
    }
    g.putImageData(d, 0, 0);
    // manchas suaves para parecer pedra
    for (let k = 0; k < 26; k++) {
      const x = Math.random() * 256, y = Math.random() * 256, r = 20 + Math.random() * 60;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, Math.random() < 0.5 ? 'rgba(0,0,0,.10)' : 'rgba(255,240,210,.035)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) { g.save(); g.translate(ox, oy); g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.restore(); }
    }
    floorPat = ctx.createPattern(c, 'repeat');
    return floorPat;
  }

  // ---------- render ----------
  function render() {
    const sc = scene();
    if (!sc) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#08090c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    worldTransform(ctx);

    // fundo
    const bg = img(sc.bg);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = 40 * cam.z * dpr; ctx.fillStyle = '#1b1c22'; ctx.fillRect(0, 0, sc.w, sc.h); ctx.restore();
    if (bg) ctx.drawImage(bg, 0, 0, sc.w, sc.h);
    else {
      // chão de pedra escura, sem imagem de mapa
      ctx.fillStyle = floorPattern(); ctx.fillRect(0, 0, sc.w, sc.h);
      const v = ctx.createRadialGradient(sc.w / 2, sc.h / 2, Math.min(sc.w, sc.h) * 0.2, sc.w / 2, sc.h / 2, Math.max(sc.w, sc.h) * 0.75);
      v.addColorStop(0, 'rgba(217,164,65,.05)'); v.addColorStop(1, 'rgba(0,0,0,.45)');
      ctx.fillStyle = v; ctx.fillRect(0, 0, sc.w, sc.h);
    }

    // grade
    if (sc.grid.show) drawGrid(sc);

    // desenhos
    for (const d of Object.values(sc.drawings)) drawPath(d.pts, d.color, d.w);
    if (action && action.kind === 'draw') drawPath(action.pts, app.me.color, 4 / Math.max(cam.z, 0.3));

    // templates
    for (const t of Object.values(sc.templates)) drawTemplate(t, sc);
    if (action && action.kind === 'tpl' && action.t) drawTemplate(action.t, sc, true);

    // paredes (Mestre)
    const wallTool = ['wall', 'door', 'light'].includes(app.tool);
    if (app.me.gm) {
      for (const w of Object.values(sc.walls)) {
        ctx.lineWidth = (wallTool ? 5 : 3) / cam.z;
        ctx.strokeStyle = w.door ? (w.open ? '#5bbf6a' : (w.locked ? '#d0524a' : '#e0a43a')) : (wallTool ? '#7fd4ff' : 'rgba(127,212,255,.45)');
        ctx.beginPath(); ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); ctx.stroke();
        if (wallTool) {
          ctx.fillStyle = '#fff';
          for (const [x, y] of [[w.x1, w.y1], [w.x2, w.y2]]) { ctx.beginPath(); ctx.arc(x, y, 4 / cam.z, 0, 7); ctx.fill(); }
        }
      }
      if (action && action.kind === 'wall') {
        ctx.lineWidth = 5 / cam.z; ctx.strokeStyle = action.door ? '#e0a43a' : '#7fd4ff';
        ctx.setLineDash([10 / cam.z, 6 / cam.z]);
        ctx.beginPath(); ctx.moveTo(action.a.x, action.a.y); ctx.lineTo(action.b.x, action.b.y); ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    computeVision();
    if (sc.fog.enabled) rebuildFog(sc);

    // tokens
    for (const t of tokenList()) if (visibleToMe(t)) drawToken(t);

    // máscara de visão
    drawVisionMask(sc);

    // portas (ícones clicáveis)
    for (const w of Object.values(sc.walls)) {
      if (!w.door) continue;
      const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
      if (!app.me.gm && (!pointVisible(mx, my) || fogHidden(mx, my))) continue;
      const r = 11 / cam.z;
      ctx.fillStyle = 'rgba(20,22,28,.85)'; ctx.beginPath(); ctx.arc(mx, my, r, 0, 7); ctx.fill();
      ctx.font = `${13 / cam.z}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(w.locked ? '🔒' : w.open ? '🚪' : '🚪', mx, my + 1 / cam.z);
      if (w.open) { ctx.strokeStyle = '#5bbf6a'; ctx.lineWidth = 2 / cam.z; ctx.stroke(); }
    }

    // luzes (Mestre)
    if (app.me.gm) {
      for (const l of Object.values(sc.lights)) {
        ctx.font = `${(wallTool ? 22 : 14) / cam.z}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.globalAlpha = wallTool ? 1 : 0.6; ctx.fillText('💡', l.x, l.y); ctx.globalAlpha = 1;
        if (wallTool) {
          ctx.strokeStyle = l.color || '#ffc874'; ctx.lineWidth = 1.5 / cam.z; ctx.setLineDash([6 / cam.z, 6 / cam.z]);
          ctx.beginPath(); ctx.arc(l.x, l.y, unitsToPx(l.dim), 0, 7); ctx.stroke(); ctx.setLineDash([]);
        }
      }
    }

    // névoa manual
    if (sc.fog.enabled) {
      rebuildFog(sc);
      ctx.globalAlpha = app.me.gm ? 0.5 : 1;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(fogCanvas, 0, 0, sc.w, sc.h);
      ctx.globalAlpha = 1;
    }
    if (action && action.kind === 'fog') {
      const r = normRect(action.a, action.b);
      ctx.fillStyle = action.mode === 'reveal' ? 'rgba(255,230,140,.2)' : 'rgba(0,0,0,.5)';
      ctx.strokeStyle = '#e0a43a'; ctx.lineWidth = 2 / cam.z;
      ctx.fillRect(r.x, r.y, r.w, r.h); ctx.strokeRect(r.x, r.y, r.w, r.h);
    }

    // seleção por caixa
    if (action && action.kind === 'marquee') {
      const r = normRect(action.a, action.b);
      ctx.fillStyle = 'rgba(63,167,160,.12)'; ctx.strokeStyle = '#3fa7a0'; ctx.lineWidth = 1.5 / cam.z;
      ctx.fillRect(r.x, r.y, r.w, r.h); ctx.strokeRect(r.x, r.y, r.w, r.h);
    }

    // réguas
    const now = performance.now();
    if (action && action.kind === 'measure') drawRuler(action.a, action.b, app.me.color, app.me.name);
    for (const [k, m] of fxMeasures) {
      if (now - m.t > 15000) { fxMeasures.delete(k); continue; }
      drawRuler({ x: m.pts[0], y: m.pts[1] }, { x: m.pts[2], y: m.pts[3] }, m.color, m.name);
    }

    // dano flutuante
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i], age = (now - f.t) / 1800, tk = sc.tokens[f.id];
      if (age > 1 || !tk) { floats.splice(i, 1); continue; }
      const tr = tokenRect(tk), fs = Math.max(tr.w * 0.42, 18 / cam.z);
      ctx.save(); ctx.globalAlpha = Math.min(1, (1 - age) * 2.2); ctx.font = `800 ${fs}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = fs * 0.16; ctx.strokeStyle = 'rgba(0,0,0,.85)';
      const y = tr.y - age * tr.w * 0.7;
      ctx.strokeText(f.text, tr.cx, y); ctx.fillStyle = f.color; ctx.fillText(f.text, tr.cx, y); ctx.restore();
      dirty = true;
    }

    // pings
    for (let i = pings.length - 1; i >= 0; i--) {
      const p = pings[i], age = (now - p.t) / 1600;
      if (age > 1) { pings.splice(i, 1); continue; }
      for (let k = 0; k < 2; k++) {
        const a = (age + k * 0.25) % 1;
        ctx.strokeStyle = p.color; ctx.globalAlpha = 1 - a; ctx.lineWidth = 4 / cam.z;
        ctx.beginPath(); ctx.arc(p.x, p.y, (10 + a * 70) / cam.z, 0, 7); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      dirty = true;
    }
  }

  function drawGrid(sc) {
    const s = sc.grid.size; if (s < 4) return;
    ctx.strokeStyle = sc.grid.color; ctx.globalAlpha = sc.grid.alpha ?? 0.28; ctx.lineWidth = 1 / cam.z;
    ctx.beginPath();
    const ox = ((sc.grid.ox % s) + s) % s, oy = ((sc.grid.oy % s) + s) % s;
    for (let x = ox; x <= sc.w; x += s) { ctx.moveTo(x, 0); ctx.lineTo(x, sc.h); }
    for (let y = oy; y <= sc.h; y += s) { ctx.moveTo(0, y); ctx.lineTo(sc.w, y); }
    ctx.stroke(); ctx.globalAlpha = 1;
  }

  function drawPath(pts, color, w) {
    if (!pts || pts.length < 4) return;
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.stroke();
  }

  function drawTemplate(t, sc, preview) {
    ctx.fillStyle = hexA(t.color, 0.22); ctx.strokeStyle = t.color; ctx.lineWidth = 2 / cam.z;
    ctx.beginPath();
    if (t.shape === 'circle') ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2);
    else if (t.shape === 'cone') {
      const half = (t.spread || 53) * Math.PI / 360;
      ctx.moveTo(t.x, t.y); ctx.arc(t.x, t.y, t.r, t.dir - half, t.dir + half); ctx.closePath();
    } else if (t.shape === 'line') {
      const w = (t.width || g()) / 2, nx = -Math.sin(t.dir) * w, ny = Math.cos(t.dir) * w;
      const ex = t.x + Math.cos(t.dir) * t.r, ey = t.y + Math.sin(t.dir) * t.r;
      ctx.moveTo(t.x + nx, t.y + ny); ctx.lineTo(ex + nx, ey + ny); ctx.lineTo(ex - nx, ey - ny); ctx.lineTo(t.x - nx, t.y - ny); ctx.closePath();
    }
    ctx.fill(); ctx.stroke();
    if (preview) {
      const d = distanceLabel(t.r / g(), 0);
      label(t.x, t.y - 14 / cam.z, d, t.color);
    }
  }

  function drawToken(t0) {
    const t = tv(t0), r = tokenRect(t), im = img(t.img);
    const isSel = sel.has(t.id);
    ctx.save();
    if (t.hidden) ctx.globalAlpha = 0.45;
    const rad = r.w / 2;
    // sombra
    ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 10 / cam.z * cam.z; ctx.shadowOffsetY = 3;
    ctx.beginPath(); ctx.arc(r.cx, r.cy, rad * 0.94, 0, 7);
    ctx.fillStyle = t.color || '#666'; ctx.fill();
    ctx.shadowColor = 'transparent';
    if (im) {
      ctx.save(); ctx.beginPath(); ctx.arc(r.cx, r.cy, rad * 0.88, 0, 7); ctx.clip();
      const k = Math.max(r.w / im.width, r.h / im.height);
      const iw = im.width * k, ih = im.height * k;
      ctx.drawImage(im, r.cx - iw / 2, r.cy - ih / 2, iw, ih);
      ctx.restore();
    } else {
      ctx.fillStyle = '#fff'; ctx.font = `600 ${r.w * 0.36}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(initials(t.name), r.cx, r.cy + r.w * 0.02);
    }
    ctx.lineWidth = Math.max(2 / cam.z, r.w * 0.05);
    ctx.strokeStyle = isSel ? '#ffd36a' : (hover === t.id ? '#ffffffaa' : 'rgba(0,0,0,.5)');
    ctx.beginPath(); ctx.arc(r.cx, r.cy, rad * 0.94, 0, 7); ctx.stroke();
    // vez no combate
    const I = S().initiative;
    if (I && I.active) {
      const cur = currentTurn(S());
      if (cur && cur.tokenId === t.id) {
        ctx.save(); ctx.strokeStyle = '#ffcf4a'; ctx.lineWidth = Math.max(3 / cam.z, r.w * 0.06); ctx.setLineDash([r.w * 0.12, r.w * 0.07]);
        ctx.shadowColor = '#ffcf4a'; ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(r.cx, r.cy, rad * 1.12, 0, 7); ctx.stroke(); ctx.restore();
      }
    }
    // quem está falando no canal de voz
    if (app.speaking && app.speaking.size && Array.isArray(t0.owners) && t0.owners.some(c => app.speaking.has(c))) {
      ctx.save(); ctx.strokeStyle = '#43d17a'; ctx.lineWidth = Math.max(3 / cam.z, r.w * 0.05); ctx.shadowColor = '#43d17a'; ctx.shadowBlur = 16;
      ctx.beginPath(); ctx.arc(r.cx, r.cy, rad * 1.02, 0, 7); ctx.stroke(); ctx.restore();
    }
    // alvos (cantoneiras na cor de quem marcou)
    let k = 0;
    for (const p of Object.values(S().players)) {
      if (!p.targets || !p.targets.includes(t.id)) continue;
      const o = rad * (1.18 + k * 0.14), L = rad * 0.38;
      ctx.save(); ctx.strokeStyle = p.color || '#fff'; ctx.lineWidth = Math.max(3 / cam.z, r.w * 0.045); ctx.lineCap = 'round';
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        ctx.beginPath(); ctx.moveTo(r.cx + sx * o, r.cy + sy * (o - L)); ctx.lineTo(r.cx + sx * o, r.cy + sy * o); ctx.lineTo(r.cx + sx * (o - L), r.cy + sy * o); ctx.stroke();
      }
      ctx.restore(); k++;
    }

    // condições
    const conds = t.conds || [];
    if (conds.length) {
      const fs = Math.max(r.w * 0.22, 10 / cam.z);
      ctx.font = `${fs}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      conds.slice(0, 6).forEach((c, i) => {
        const ang = -Math.PI / 4 + i * 0.55;
        ctx.fillText(COND_ICON[c] || '•', r.cx + Math.cos(ang - Math.PI / 2) * rad, r.cy + Math.sin(ang - Math.PI / 2) * rad);
      });
    }
    // barra de PV
    const showHp = t.hpMax > 0 && (app.me.gm || ownsToken(t0, app.me.cid) || t.showHp);
    if (showHp) {
      const bw = r.w * 0.8, bh = Math.max(r.w * 0.08, 4 / cam.z), bx = r.cx - bw / 2, by = r.y + r.h - bh * 0.5;
      const p = Math.max(0, Math.min(1, t.hp / t.hpMax));
      ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = p > 0.5 ? '#5bbf6a' : p > 0.25 ? '#e0a43a' : '#d0524a';
      ctx.fillRect(bx, by, bw * p, bh);
    }
    // nome
    if (isSel || hover === t.id || t.showName) label(r.cx, r.y + r.h + 12 / cam.z, t.name, '#fff');
    ctx.restore();
  }

  function drawVisionMask(sc) {
    const gmView = app.me.gm && !visCtx;
    if (!sc.vision) return;
    if (gmView && sc.globalLight) return;
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.globalCompositeOperation = 'source-over';
    mctx.clearRect(0, 0, mask.width, mask.height);
    worldTransform(mctx);
    const segs = blockingSegs(sc), sig = wallsSig(sc);
    if (gmView) {
      // Mestre vê a escuridão do cenário em transparência, com as luzes recortadas
      mctx.fillStyle = `rgba(4,5,10,${(sc.darkness ?? 0.85) * 0.55})`;
      mctx.fillRect(0, 0, sc.w, sc.h);
      mctx.globalCompositeOperation = 'destination-out';
      for (const l of lightSources(sc)) {
        mctx.save(); pathPoly(mctx, visPoly(l.x, l.y, segs, sig)); mctx.clip();
        fillLight(mctx, l.x, l.y, l.bright, l.dim, 1, 0.7);
        mctx.restore();
      }
    } else {
      // jogador: tudo escuro, exceto o que os olhos do token alcançam
      const dark = sc.globalLight ? 1 : 1;
      mctx.fillStyle = `rgba(6,7,11,${dark})`;
      mctx.fillRect(-sc.w, -sc.h, sc.w * 3, sc.h * 3);
      mctx.globalCompositeOperation = 'destination-out';
      for (const e of visCtx.eyes) {
        mctx.save(); pathPoly(mctx, e.poly); mctx.clip();
        if (visCtx.global) { mctx.fillStyle = '#000'; mctx.fillRect(0, 0, sc.w, sc.h); }
        else {
          // ambiente escuro: o que está em linha de visão mas sem luz fica bem apagado
          mctx.fillStyle = `rgba(0,0,0,${1 - (sc.darkness ?? 0.85)})`; mctx.fillRect(0, 0, sc.w, sc.h);
          if (e.sight > 0) fillLight(mctx, e.x, e.y, e.sight * 0.6, e.sight, 0.85, 0.6);
          for (const l of visCtx.lights) {
            mctx.save(); pathPoly(mctx, l.poly); mctx.clip();
            fillLight(mctx, l.x, l.y, l.bright, l.dim, 1, 0.75);
            mctx.restore();
          }
        }
        mctx.restore();
      }
    }
    // brilho colorido das luzes (antes da máscara, para não vazar fora da visão)
    if (!sc.globalLight) {
      ctx.save(); ctx.globalCompositeOperation = 'screen';
      for (const l of lightSources(sc)) {
        if (!l.color) continue;
        ctx.save(); pathPoly(ctx, visPoly(l.x, l.y, segs, sig)); ctx.clip();
        const gr = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.dim);
        gr.addColorStop(0, hexA(l.color, 0.28)); gr.addColorStop(1, hexA(l.color, 0));
        ctx.fillStyle = gr; ctx.fillRect(l.x - l.dim, l.y - l.dim, l.dim * 2, l.dim * 2);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(mask, 0, 0);
    if (!gmView && !visCtx.eyes.length) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '600 15px system-ui'; ctx.textAlign = 'center'; ctx.fillStyle = '#9a9cab';
      ctx.fillText('Você ainda não tem um token com visão nesta cena.', W / 2, H / 2 - 10);
      ctx.fillText('Peça ao Mestre para te dar um.', W / 2, H / 2 + 14);
    }
    worldTransform(ctx);
  }
  function fillLight(c, x, y, bright, dim, aBright, aDim) {
    if (dim <= 0) return;
    const gr = c.createRadialGradient(x, y, 0, x, y, dim);
    const b = Math.min(0.999, Math.max(0, bright / dim));
    gr.addColorStop(0, `rgba(0,0,0,${aBright})`);
    gr.addColorStop(b, `rgba(0,0,0,${aBright})`);
    gr.addColorStop(Math.min(1, b + 0.001), `rgba(0,0,0,${aDim})`);
    gr.addColorStop(0.97, `rgba(0,0,0,${aDim})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = gr;
    c.fillRect(x - dim, y - dim, dim * 2, dim * 2);
  }

  function distanceLabel(dxCells, dyCells) {
    const sc = scene(), gr = sc.grid;
    const ax = Math.abs(dxCells), ay = Math.abs(dyCells);
    let cells;
    if (gr.diag === 'euclid') cells = Math.hypot(ax, ay);
    else {
      const rx = Math.round(ax), ry = Math.round(ay);
      cells = gr.diag === 'alt' ? Math.max(rx, ry) + Math.floor(Math.min(rx, ry) / 2) : Math.max(rx, ry);
    }
    const v = cells * (gr.unit || 1);
    return `${Number.isInteger(v) ? v : v.toFixed(1)} ${gr.unitName || ''}`.trim();
  }
  function drawRuler(a, b, color, who) {
    ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 6 / cam.z; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = 3 / cam.z;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.fillStyle = color;
    for (const p of [a, b]) { ctx.beginPath(); ctx.arc(p.x, p.y, 5 / cam.z, 0, 7); ctx.fill(); }
    label(b.x, b.y - 18 / cam.z, distanceLabel((b.x - a.x) / g(), (b.y - a.y) / g()) + (who ? ` · ${who}` : ''), color);
  }
  function label(x, y, text, color) {
    if (!text) return;
    ctx.font = `600 ${13 / cam.z}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(text).width + 12 / cam.z, h = 20 / cam.z;
    ctx.fillStyle = 'rgba(15,16,22,.85)';
    roundRect(ctx, x - w / 2, y - h / 2, w, h, 5 / cam.z); ctx.fill();
    ctx.fillStyle = color; ctx.fillText(text, x, y + 0.5 / cam.z);
  }

  // ---------- interação ----------
  function screenPos(e) { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }

  function nearestWall(wx, wy, maxPx) {
    let best = null, bd = maxPx / cam.z;
    for (const w of Object.values(scene().walls)) {
      const d = distToSeg(wx, wy, w.x1, w.y1, w.x2, w.y2);
      if (d < bd) { bd = d; best = w; }
    }
    return best;
  }
  function doorAt(wx, wy) {
    let best = null, bd = 14 / cam.z;
    for (const w of Object.values(scene().walls)) {
      if (!w.door) continue;
      const d = Math.hypot(wx - (w.x1 + w.x2) / 2, wy - (w.y1 + w.y2) / 2);
      if (d < bd) { bd = d; best = w; }
    }
    return best;
  }
  function wallSnap(p, free) {
    // gruda em pontas de paredes existentes; senão na grade (meio quadrado)
    let best = null, bd = 12 / cam.z;
    for (const w of Object.values(scene().walls)) {
      for (const [x, y] of [[w.x1, w.y1], [w.x2, w.y2]]) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bd) { bd = d; best = { x, y }; }
      }
    }
    if (best) return best;
    return free ? p : snapPoint(p.x, p.y, true);
  }

  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const p = screenPos(e), before = toWorld(p.x, p.y);
    const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    cam.z = clamp(cam.z * k, 0.08, 6);
    const after = toWorld(p.x, p.y);
    cam.x += before.x - after.x; cam.y += before.y - after.y;
    dirty = true;
  }, { passive: false });

  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    const p = screenPos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) { // pinça
      const [a, b] = [...pointers.values()];
      cancelAction();
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.z, mid: toWorld((a.x + b.x) / 2, (a.y + b.y) / 2) };
      return;
    }
    if (pointers.size > 2) return;
    const w = toWorld(p.x, p.y);
    const touch = e.pointerType === 'touch';

    if (e.button === 1 || e.button === 2 || spaceDown) { action = { kind: 'pan', s: p, cam: { ...cam } }; return; }

    const tool = app.tool;
    const base = { s: p, a: w, b: w, moved: false, shift: e.shiftKey, alt: e.altKey };

    if (tool === 'select') {
      const door = doorAt(w.x, w.y);
      if (door) {
        if (app.me.gm && e.altKey) app.dispatch({ type: 'wall.update', sid: app.sid(), id: door.id, patch: { locked: !door.locked } });
        else if (!door.locked || app.me.gm) app.dispatch({ type: 'wall.update', sid: app.sid(), id: door.id, patch: { open: !door.open } });
        else app.toast('Porta trancada.');
        return;
      }
      const t = tokenAt(w.x, w.y);
      if (t) {
        if (e.shiftKey) { sel.has(t.id) ? sel.delete(t.id) : sel.add(t.id); }
        else if (!sel.has(t.id)) { sel.clear(); sel.add(t.id); }
        app.onSel();
        const movable = [...sel].map(id => scene().tokens[id]).filter(x => x && canControl(x));
        if (movable.length && canControl(t)) {
          action = { kind: 'drag', ...base, items: movable.map(x => ({ id: x.id, ox: x.x, oy: x.y })), last: 0 };
          if (e.detail >= 2) { action = null; app.openToken(t.id); }
        } else if (e.detail >= 2) app.openToken(t.id);
        dirty = true;
        return;
      }
      if (!e.shiftKey) { sel.clear(); app.onSel(); }
      action = touch ? { kind: 'pan', s: p, cam: { ...cam } } : { kind: 'marquee', ...base };
      dirty = true;
      return;
    }
    if (tool === 'target') {
      const t = tokenAt(w.x, w.y);
      if (t) app.combat.toggleTarget(t.id); else if (!e.shiftKey) app.combat.clearTargets();
      return;
    }
    if (tool === 'measure') { action = { kind: 'measure', ...base, a: e.shiftKey ? w : centerOfCell(w), b: w, lastSend: 0 }; return; }
    if (tool === 'ping') {
      const pull = app.me.gm && e.shiftKey;
      const fx = { kind: 'ping', x: w.x, y: w.y, color: app.me.color, pull, sid: app.sid() };
      handleFx(fx); app.fx(fx);
      return;
    }
    if (tool === 'draw') { action = { kind: 'draw', ...base, pts: [w.x, w.y] }; return; }
    if (tool.startsWith('tpl-')) { action = { kind: 'tpl', ...base, shape: tool.slice(4), a: snapPoint(w.x, w.y, true) }; return; }
    if (app.me.gm && (tool === 'wall' || tool === 'door')) {
      const a = wallSnap(w, e.shiftKey);
      action = { kind: 'wall', ...base, door: tool === 'door', a, b: a };
      return;
    }
    if (app.me.gm && tool === 'light') {
      const hit = Object.values(scene().lights).find(l => Math.hypot(l.x - w.x, l.y - w.y) < 16 / cam.z);
      if (hit) app.dispatch({ type: 'light.remove', sid: app.sid(), id: hit.id });
      else {
        const u = scene().grid.unit || 1;
        app.dispatch({ type: 'light.add', sid: app.sid(), light: { id: uid('l'), x: w.x, y: w.y, bright: 4 * u, dim: 8 * u, color: '#ffc874' } });
      }
      return;
    }
    if (app.me.gm && tool.startsWith('fog-')) { action = { kind: 'fog', ...base, mode: tool === 'fog-reveal' ? 'reveal' : 'hide' }; return; }
  });

  canvas.addEventListener('pointermove', e => {
    const p = screenPos(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      cam.z = clamp(pinch.z * d / pinch.d, 0.08, 6);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      cam.x = pinch.mid.x - (mx - W / 2) / cam.z; cam.y = pinch.mid.y - (my - H / 2) / cam.z;
      dirty = true; return;
    }
    const w = toWorld(p.x, p.y);
    if (!action) {
      const t = app.tool === 'select' ? tokenAt(w.x, w.y) : null;
      const id = t ? t.id : null;
      if (id !== hover) { hover = id; dirty = true; }
      canvas.style.cursor = t ? (canControl(t) ? 'grab' : 'pointer') : (app.tool === 'select' && doorAt(w.x, w.y) ? 'pointer' : '');
      return;
    }
    if (Math.hypot(p.x - action.s.x, p.y - action.s.y) > 4) action.moved = true;
    action.b = w;
    switch (action.kind) {
      case 'pan':
        cam.x = action.cam.x - (p.x - action.s.x) / cam.z; cam.y = action.cam.y - (p.y - action.s.y) / cam.z; break;
      case 'drag': {
        const dx = w.x - action.a.x, dy = w.y - action.a.y;
        const now = performance.now(), send = now - action.last > 70;
        if (send) action.last = now;
        for (const it of action.items) {
          app.dispatch({ type: 'token.update', sid: app.sid(), id: it.id, patch: { x: it.ox + dx, y: it.oy + dy } }, { local: !send });
        }
        break;
      }
      case 'measure': {
        const now = performance.now();
        if (now - action.lastSend > 80) {
          action.lastSend = now;
          app.fx({ kind: 'measure', pts: [action.a.x, action.a.y, w.x, w.y], color: app.me.color, name: app.me.name, sid: app.sid() });
        }
        break;
      }
      case 'draw': {
        const n = action.pts.length;
        if (Math.hypot(w.x - action.pts[n - 2], w.y - action.pts[n - 1]) > 3 / cam.z) action.pts.push(round1(w.x), round1(w.y));
        break;
      }
      case 'tpl': {
        const dx = w.x - action.a.x, dy = w.y - action.a.y;
        action.t = { shape: action.shape, x: action.a.x, y: action.a.y, r: Math.hypot(dx, dy), dir: Math.atan2(dy, dx), color: app.me.color, width: g() };
        break;
      }
      case 'wall': action.b = wallSnap(w, e.shiftKey); break;
    }
    dirty = true;
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    if (!action) return;
    const a = action; action = null;
    const sid = app.sid(), sc = scene();
    switch (a.kind) {
      case 'drag': {
        if (!a.moved) break;
        const dx = a.b.x - a.a.x, dy = a.b.y - a.a.y;
        for (const it of a.items) {
          const t = sc.tokens[it.id]; if (!t) continue;
          let nx = it.ox + dx, ny = it.oy + dy;
          if (!a.shift && !e.shiftKey) { nx = snap(nx, sc.grid.ox); ny = snap(ny, sc.grid.oy); }
          const half = (t.size || 1) * g() / 2;
          if (!app.me.gm && blockedPath(it.ox + half, it.oy + half, nx + half, ny + half)) {
            nx = it.ox; ny = it.oy; app.toast('Tem uma parede no caminho.');
          }
          app.dispatch({ type: 'token.update', sid, id: it.id, patch: { x: nx, y: ny } });
        }
        break;
      }
      case 'marquee': {
        if (!a.moved) break;
        const r = normRect(a.a, a.b);
        for (const t of tokenList()) {
          const tr = tokenRect(t);
          if (tr.cx >= r.x && tr.cx <= r.x + r.w && tr.cy >= r.y && tr.cy <= r.y + r.h && canControl(t) && visibleToMe(t)) sel.add(t.id);
        }
        app.onSel();
        break;
      }
      case 'measure':
        fxMeasures.set(app.me.cid, { pts: [a.a.x, a.a.y, a.b.x, a.b.y], color: app.me.color, name: app.me.name, t: performance.now() - 13500 });
        app.fx({ kind: 'measure', pts: null, sid });
        break;
      case 'draw':
        if (a.pts.length >= 4) app.dispatch({ type: 'draw.add', sid, d: { id: uid('d'), pts: a.pts, color: app.me.color, w: Math.max(2, 4 / Math.max(cam.z, 0.3)), author: app.me.cid } });
        else {
          const hit = Object.values(sc.drawings).find(d => (app.me.gm || d.author === app.me.cid) && nearPolyline(a.a.x, a.a.y, d.pts, 8 / cam.z));
          if (hit) app.dispatch({ type: 'draw.remove', sid, id: hit.id });
        }
        break;
      case 'tpl':
        if (a.moved && a.t && a.t.r > 5) app.dispatch({ type: 'tpl.add', sid, t: { ...a.t, id: uid('t'), author: app.me.cid } });
        else {
          const hit = Object.values(sc.templates).find(t => (app.me.gm || t.author === app.me.cid) && Math.hypot(t.x - a.a.x, t.y - a.a.y) < Math.max(14 / cam.z, t.shape === 'circle' ? t.r : 0));
          if (hit) app.dispatch({ type: 'tpl.remove', sid, id: hit.id });
        }
        break;
      case 'wall':
        if (a.moved && Math.hypot(a.b.x - a.a.x, a.b.y - a.a.y) > 4) {
          app.dispatch({ type: 'wall.add', sid, wall: { id: uid('w'), x1: a.a.x, y1: a.a.y, x2: a.b.x, y2: a.b.y, door: a.door, open: false, locked: false } });
        } else {
          const hit = nearestWall(a.s ? toWorld(a.s.x, a.s.y).x : a.a.x, a.s ? toWorld(a.s.x, a.s.y).y : a.a.y, 10);
          if (hit) app.dispatch({ type: 'wall.remove', sid, id: hit.id });
        }
        break;
      case 'fog':
        if (a.moved) {
          const r = normRect(a.a, a.b);
          app.dispatch({ type: 'fog.op', sid, op: { mode: a.mode, shape: 'rect', x: r.x, y: r.y, w: r.w, h: r.h } });
        }
        break;
    }
    dirty = true;
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  function cancelAction() {
    if (action && action.kind === 'drag') {
      for (const it of action.items) app.dispatch({ type: 'token.update', sid: app.sid(), id: it.id, patch: { x: it.ox, y: it.oy } });
    }
    action = null; dirty = true;
  }

  function centerOfCell(w) {
    const sc = scene(), s = g();
    return { x: Math.floor((w.x - sc.grid.ox) / s) * s + sc.grid.ox + s / 2, y: Math.floor((w.y - sc.grid.oy) / s) * s + sc.grid.oy + s / 2 };
  }

  window.addEventListener('keydown', e => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { spaceDown = true; return; }
    if (e.key === 'Escape') { cancelAction(); sel.clear(); app.onSel(); return; }
    if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (hover) app.combat.toggleTarget(hover); else if (sel.size === 1) app.combat.toggleTarget([...sel][0]);
      return;
    }
    const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (arrows[e.key] && sel.size) {
      e.preventDefault();
      const [dx, dy] = arrows[e.key], sc = scene();
      for (const id of sel) {
        const t = sc.tokens[id]; if (!t || !canControl(t)) continue;
        const nx = t.x + dx * g(), ny = t.y + dy * g(), half = (t.size || 1) * g() / 2;
        if (!app.me.gm && blockedPath(t.x + half, t.y + half, nx + half, ny + half)) { app.toast('Tem uma parede no caminho.'); continue; }
        app.dispatch({ type: 'token.update', sid: app.sid(), id, patch: { x: nx, y: ny } });
      }
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel.size && app.me.gm) {
      for (const id of sel) app.dispatch({ type: 'token.remove', sid: app.sid(), id });
      sel.clear(); app.onSel();
    }
  });
  window.addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });

  function handleFx(fx) {
    if (fx.sid && fx.sid !== app.sid()) return;
    if (fx.kind === 'ping') {
      pings.push({ x: fx.x, y: fx.y, color: fx.color || '#fff', t: performance.now() });
      if (fx.pull) { cam.x = fx.x; cam.y = fx.y; }
    } else if (fx.kind === 'measure') {
      if (!fx.pts) { const m = fxMeasures.get(fx.cid); if (m) m.t = performance.now() - 13500; }
      else fxMeasures.set(fx.cid, { pts: fx.pts, color: fx.color, name: fx.name, t: performance.now() });
    }
    dirty = true;
  }

  function loop() {
    if (dirty) { dirty = false; try { render(); } catch (err) { console.error(err); } }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  setInterval(() => { if (fxMeasures.size) dirty = true; }, 500);

  return {
    markDirty, centerView, handleFx, sel,
    clearSel() { sel.clear(); app.onSel(); dirty = true; },
    worldCenter() { return { x: cam.x, y: cam.y }; },
    panTo(x, y) { cam.x = x; cam.y = y; dirty = true; },
    resetCaches() { fogSig = ''; polyCache.clear(); imgCache.clear(); dirty = true; },
    invalidateFog() { fogSig = ''; dirty = true; },
    forgetImage(id) { imgCache.delete(id); },
    floatText(id, text, color) { floats.push({ id, text, color: color || '#ff5a4f', t: performance.now() }); dirty = true; },
  };
}

// ---------- helpers ----------
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function round1(v) { return Math.round(v * 10) / 10; }
function normRect(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }; }
function initials(n) { return (n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join(''); }
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function hexA(hex, a) {
  const h = (hex || '#ffffff').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(x => x + x).join('') : h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function distToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
  let t = L ? ((px - x1) * dx + (py - y1) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function nearPolyline(x, y, pts, d) {
  for (let i = 0; i + 3 < pts.length; i += 2) if (distToSeg(x, y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]) < d) return true;
  return false;
}
