// Mesa Livre: ponto de entrada. Liga lobby, rede, estado, tabuleiro e interface.
import { Host, Client, WsHost, WsClient, randomCode, setRealtime, wakeServer } from './net.js';
import { applyOp, canDo, newCampaign, normalize, viewFor, chatVisible, journalVisible, uid } from './state.js';
import { initCombat, resolveAttack, damageOps } from './combat.js';
import { initMusic } from './music.js';
import { initVoice } from './voice.js';
import { throwDice, diceWanted } from './dice3d.js';
import { describeRoll } from './dice.js';
import { idbGet, idbSet, lsGet, lsSet } from './store.js';
import { createBoard } from './board.js';
import { initUI, $, $$ } from './ui.js';
import { initAuth, authEnabled, currentUser, displayName, sessionToken, onAuthChange, mountSignIn, unmountSignIn, mountUserButton, verifyPlayer } from './auth.js';

const params = new URLSearchParams(location.search);
const me = {
  cid: lsGet('ml.cid', null) || uid('c'),
  name: lsGet('ml.name', ''),
  color: lsGet('ml.color', '#e0a43a'),
  gm: false,
};
lsSet('ml.cid', me.cid);

let S = null, host = null, client = null, board = null, ui = null, music = null, voice = null, combat = null;
let viewSid = null;
let onlineList = [];

const app = {
  me, tool: 'select', gmPreview: false,
  S: () => S,
  sid: () => (me.gm && viewSid && S.scenes[viewSid] ? viewSid : S.activeScene),
  online: () => onlineList,
  toast: m => ui ? ui.toast(m) : alert(m),
  onSel: () => { ui && ui.renderTokenPanel(); board && board.markDirty(); },
  openToken: id => app.openToken && app.openToken(id),
  speaker() {
    if (!board || board.sel.size !== 1) return null;
    const t = S.scenes[app.sid()].tokens[[...board.sel][0]];
    if (!t) return null;
    if (!me.gm && !(t.owners === 'all' || (Array.isArray(t.owners) && t.owners.includes(me.cid)))) return null;
    const ch = t.charId && S.chars[t.charId];
    return t.name || (ch && ch.name) || null;
  },
  viewScene(sid) {
    if (!me.gm) return;
    viewSid = sid;
    board.clearSel(); board.resetCaches(); board.centerView();
    ui.refresh('scenes');
  },
  dispatch, fx,
  peer: () => (host ? host.peer : client ? client.peer : null),
  clockOffset: 0,
  discordSend: (p, now) => discordSend(p, now),
  netMode: () => (host || client) && (host || client).mode,
};
window.mesa = app; // útil para depurar pelo console

// ---------------- SERVIDOR DE TEMPO REAL (Render) ----------------
// Começa a acordar o servidor assim que a página abre (no plano grátis ele dorme).
const RT_DEFAULT = 'https://mesa-livre-realtime.onrender.com';
let rtUrl = lsGet('ml.server', '') || '';
const rtWake = (async () => {
  if (!rtUrl) {
    try { const c = await (await fetch('api/config', { cache: 'no-store' })).json(); rtUrl = c.realtimeUrl || ''; } catch {}
  }
  if (!rtUrl && location.protocol === 'https:') rtUrl = RT_DEFAULT;
  if (!rtUrl || rtUrl === 'off') return false;
  const ok = await wakeServer(rtUrl, 150000);
  if (ok) setRealtime(rtUrl);
  return ok;
})();
async function useServer() {
  let done = false;
  const t0 = Date.now();
  const tick = setInterval(() => { if (!done && Date.now() - t0 > 2000) lobbyStatus(`Acordando o servidor… ${Math.round((Date.now() - t0) / 1000)} s (no plano grátis pode levar até 2 minutos)`); }, 1000);
  let ok = await rtWake;
  // se a página ficou aberta e o servidor dormiu (ou falhou ao abrir), tenta acordar de novo agora
  if (!ok && rtUrl && rtUrl !== 'off') {
    ok = await wakeServer(rtUrl, 150000);
    if (ok) setRealtime(rtUrl);
  }
  done = true; clearInterval(tick);
  if (!ok && rtUrl && rtUrl !== 'off') lobbyStatus('O servidor não respondeu a tempo: abrindo por conexão direta (P2P).');
  return ok;
}

// ---------------- LOGIN (Clerk) ----------------
try { await initAuth(); } catch (e) { console.warn('login indisponível', e); }
$('#lb-loading').hidden = true;

function applyUser(u) {
  if (!authEnabled()) { $('#lb-main').hidden = false; return; }
  if (!u) {
    $('#lb-main').hidden = true; $('#lb-auth').hidden = false;
    mountSignIn($('#lb-signin'));
    return;
  }
  unmountSignIn($('#lb-signin'));
  $('#lb-auth').hidden = true; $('#lb-main').hidden = false;
  me.cid = 'u_' + u.id;              // identidade estável: a mesma conta em qualquer aparelho
  me.image = u.imageUrl || null;
  if (!me.name || lsGet('ml.nameFromAccount', true)) { me.name = displayName(u).slice(0, 24); $('#lb-name').value = me.name; }
  if (!$('#lb-user').childElementCount) mountUserButton($('#lb-user'));
}
applyUser(currentUser());
onAuthChange(u => { if ($('#app').hidden) applyUser(u); else if (!u) location.href = location.pathname; });

// ---------------- LOBBY ----------------
$('#lb-name').value = me.name;
$('#lb-name').addEventListener('input', () => lsSet('ml.nameFromAccount', false));
$('#lb-color').value = me.color;
if (params.get('sala')) $('#lb-code').value = params.get('sala').toUpperCase();
$('#lb-code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#lb-code').addEventListener('keydown', e => { if (e.key === 'Enter') $('#lb-join').click(); });

function lobbyStatus(t) { $('#lb-status').textContent = t; }
function readIdentity() {
  if (authEnabled() && !currentUser()) { lobbyStatus('Entre com sua conta primeiro.'); return false; }
  const name = $('#lb-name').value.trim();
  if (!name) { lobbyStatus('Digite seu nome primeiro.'); $('#lb-name').focus(); return false; }
  me.name = name; me.color = $('#lb-color').value;
  lsSet('ml.name', me.name); lsSet('ml.color', me.color);
  return true;
}

$('#lb-host').onclick = async () => {
  if (!readIdentity()) return;
  me.gm = true;
  let saved = $('#lb-resume').checked ? await idbGet('campaign') : null;
  S = normalize(saved && saved.scenes ? saved : newCampaign());
  for (const p of Object.values(S.players)) { p.voice = null; p.targets = []; p.peer = null; }
  S.gmCid = me.cid;
  S.players[me.cid] = { name: me.name, color: me.color, gm: true, image: me.image || null };
  S.authRequired = authEnabled();
  let code = $('#lb-resume').checked && lsGet('ml.hostCode', null);
  if (!code) code = randomCode();
  lsSet('ml.hostCode', code);
  $('#lb-host').disabled = true;
  lobbyStatus('Abrindo a sala…');
  startHost(code, await useServer());
};

$('#lb-join').onclick = async () => {
  if (!readIdentity()) return;
  const code = $('#lb-code').value.trim().toUpperCase();
  if (code.length !== 6) return lobbyStatus('O código tem 6 caracteres.');
  lobbyStatus('Procurando a sala…');
  $('#lb-join').disabled = true;
  startClient(code, await useServer());
};

// ---------------- MESTRE ----------------
function startHost(code, viaServer) {
  const H = viaServer ? WsHost : Host;
  host = new H({
    code,
    // com login ativo, só entra quem tem sessão válida no Clerk (conferida no servidor)
    verify: async hello => {
      const base = { name: hello.name, color: hello.color };
      if (!authEnabled()) return { ...base, cid: String(hello.cid || '').slice(0, 40) };
      if (!hello.token) throw new Error('Esta sala exige login. Entre com sua conta e tente de novo.');
      const u = await verifyPlayer(hello.token);
      if ('u_' + u.userId === me.cid) throw new Error('Você já é o Mestre desta sala (em outra aba).');
      return { ...base, cid: 'u_' + u.userId, name: hello.name || u.name, image: u.image || null };
    },
    onStatus: (lvl, txt) => {
      setNet(lvl, txt);
      if (lvl === 'ok' && $('#app').hidden) enterApp(code);
      if (lvl === 'bad' && $('#app').hidden) { lobbyStatus(txt); lsSet('ml.hostCode', null); $('#lb-host').disabled = false; }
      if (lvl !== 'ok' && $('#app').hidden) lobbyStatus(txt);
    },
    onJoin: (cid, hello, conn) => {
      const isNew = !S.players[cid];
      const name = String(hello.name || 'Jogador').slice(0, 24), color = /^#[0-9a-f]{6}$/i.test(hello.color) ? hello.color : '#3fa7a0';
      const joinPatch = { name, color, gm: false, image: hello.image || null, peer: conn.peer, voice: null, targets: [] };
      applyLocal({ type: 'player.update', cid, patch: joinPatch });
      host.send(cid, { t: 'welcome', state: viewFor(S, cid), you: cid });
      // imagens em mensagens separadas (a biblioteca fatia as grandes)
      for (const [id, data] of Object.entries(S.assets)) host.send(cid, { t: 'op', op: { type: 'asset.add', id, data } });
      broadcastOp({ type: 'player.update', cid, patch: joinPatch }, cid);
      updateOnline();
      postSystem(`${name} ${isNew ? 'chegou à mesa' : 'voltou'} 👋`);
    },
    onLeave: cid => {
      if (S.players[cid] && S.players[cid].voice) dispatch({ type: 'player.update', cid, patch: { voice: null } });
      updateOnline();
      const p = S.players[cid];
      if (p) postSystem(`${p.name} saiu.`);
    },
    onMessage: (cid, d) => {
      if (d.t === 'ping') { host.send(cid, { t: 'pong', c: d.c, h: Date.now() }); return; }
      if (d.t === 'op' && d.op) {
        if (canDo(S, d.op, cid)) {
          hostApply(sanitize(d.op, cid), cid);
        } else {
          host.send(cid, { t: 'resync', state: viewFor(S, cid) });
        }
      } else if (d.t === 'fx' && d.fx) {
        const fx = { ...d.fx, cid };
        if (fx.kind === 'handout' || (fx.pull && cid !== me.cid)) return; // só o Mestre faz isso
        onFx(fx);
        host.broadcast({ t: 'fx', fx }, cid);
      }
    },
  });
}

// id do peer de voz do Mestre (muda se a conexão de voz reiniciar)
function hookHostPeer() {
  const set = id => { if (id && S.players[me.cid] && S.players[me.cid].peer !== id) dispatch({ type: 'player.update', cid: me.cid, patch: { peer: id } }); };
  host.peer.on('open', set);
  if (host.peer.id) set(host.peer.id);
}

// o Mestre confere e completa algumas ops antes de aplicar
function sanitize(op, cid) {
  if (op.type === 'player.update' && op.patch.voice !== undefined) {
    const prev = (S.players[op.cid] && S.players[op.cid].voice) || {};
    const v = op.patch.voice;
    const gmMuted = cid === me.cid && me.gm ? !!(v && v.gmMuted) : !!prev.gmMuted;
    op = { ...op, patch: { ...op.patch, voice: v ? { ch: v.ch || null, muted: !!v.muted, deaf: !!v.deaf, gmMuted } : null } };
  }
  if (op.type === 'music.set' && 'at' in op.patch) op = { ...op, patch: { ...op.patch, at: Date.now() } };
  if (op.type === 'music.remove') op = { ...op, at: Date.now() };
  return op;
}

// aplica no Mestre e repassa; ataques são resolvidos aqui (o Mestre conhece a defesa de todos)
function hostApply(op, from) {
  if (op.type === 'chat.add' && op.msg.attack) {
    op = { ...op, msg: resolveAttack(S, JSON.parse(JSON.stringify(op.msg))) };
    applyLocal(op);
    broadcastOp(op, null);
    return;
  }
  if (op.type === 'attack.dmg') {
    applyLocal(op);
    broadcastOp(op, from);
    // tira dos PV quando os dados param de rolar
    setTimeout(() => { const m = S.chat.find(x => x.id === op.id); if (m && m.attack && m.attack.dmg && !m.attack.applied) damageOps(S, m).forEach(o => dispatch(o)); }, diceWanted(S) ? 2600 : 200);
    return;
  }
  applyLocal(op);
  broadcastOp(op, from);
}

function postSystem(text) {
  dispatch({ type: 'chat.add', msg: { id: uid('m'), kind: 'system', text, ts: Date.now(), from: me.cid } });
}

function updateOnline() {
  onlineList = [me.cid, ...host.online()];
  host.broadcast({ t: 'online', list: onlineList });
  ui && ui.refresh('players');
}

// decide o que cada jogador recebe de uma op
function broadcastOp(op, except) {
  if (!host) return;
  for (const cid of host.online()) {
    if (cid === except && !['state.replace'].includes(op.type)) continue;
    if (op.type === 'chat.add') { if (chatVisible(op.msg, cid, false)) host.send(cid, { t: 'op', op }); continue; }
    if (['chat.edit', 'chat.delete', 'chat.react', 'chat.patch', 'attack.dmg'].includes(op.type)) {
      const m = S.chat.find(x => x.id === op.id);
      if (!m || chatVisible(m, cid, false)) host.send(cid, { t: 'op', op });
      continue;
    }
    if (op.type.startsWith('journal.')) {
      const j = {};
      for (const k in S.journal) if (journalVisible(S.journal[k], cid, false)) j[k] = S.journal[k];
      host.send(cid, { t: 'journal', journal: j });
      continue;
    }
    if (op.type.startsWith('char.')) { host.send(cid, { t: 'chars', chars: viewFor(S, cid).chars }); continue; }
    if (op.type === 'state.replace') {
      host.send(cid, { t: 'resync', state: viewFor(S, cid) });
      for (const [id, data] of Object.entries(S.assets)) host.send(cid, { t: 'op', op: { type: 'asset.add', id, data } });
      continue;
    }
    host.send(cid, { t: 'op', op });
  }
}

let saveT = null;
function scheduleSave() {
  if (!me.gm) return;
  clearTimeout(saveT);
  saveT = setTimeout(() => idbSet('campaign', S), 1200);
}
window.addEventListener('beforeunload', () => { if (me.gm && S) idbSet('campaign', S); });

// ---------------- JOGADOR ----------------
function startClient(code, viaServer) {
  const C = viaServer ? WsClient : Client;
  client = new C({
    code,
    // sala aberta sem servidor (P2P): tenta pelo caminho antigo
    onNoRoom: () => startClient(code, false),
    hello: async () => ({ cid: me.cid, name: me.name, color: me.color, token: await sessionToken() }),
    onStatus: (lvl, txt) => setNet(lvl, txt),
    onFail: txt => {
      if (!$('#app').hidden) { alert(txt); location.href = location.pathname; return; }
      lobbyStatus(txt); $('#lb-join').disabled = false; client = null;
    },
    onMessage: d => {
      if (!d || typeof d !== 'object') return;
      switch (d.t) {
        case 'welcome':
          S = normalize(d.state);
          syncClock();
          if ($('#app').hidden) enterApp(code);
          else { board.resetCaches(); ui.refresh(); refreshModules(true); board.centerView(); }
          break;
        case 'resync': {
          const assets = S ? S.assets : {};
          S = normalize({ ...d.state, assets: { ...assets, ...d.state.assets } });
          board && board.resetCaches(); ui && ui.refresh(); refreshModules(true);
          break;
        }
        case 'op': applyLocal(d.op); break;
        case 'journal': S.journal = d.journal; ui.refresh('journal'); break;
        case 'chars': { const hb = hpSnapshot({ type: 'chars' }); S.chars = d.chars; ui.refresh('chars'); board.markDirty(); if (hb) showHpChange(hb); break; }
        case 'online': onlineList = d.list; ui && ui.refresh('players'); voice && voice.onPlayers(); break;
        case 'pong': { const now = Date.now(), rtt = now - d.c; if (rtt < 5000) app.clockOffset = d.h + rtt / 2 - now; break; }
        case 'fx':
          if (d.fx.kind === 'handout') ui.showHandout(d.fx.id);
          else onFx(d.fx);
          break;
      }
    },
  });
}

let clockTimer = null;
function syncClock() {
  const go = () => client && client.send({ t: 'ping', c: Date.now() });
  go(); setTimeout(go, 1500);
  clearInterval(clockTimer); clockTimer = setInterval(go, 20000);
}

function onFx(fx) {
  if (fx.kind === 'typing') { if (ui) ui.typing(fx); return; }
  if (board) board.handleFx(fx);
}

// ---------------- núcleo ----------------
function applyLocal(op) {
  const prevActive = S.activeScene;
  const hpBefore = hpSnapshot(op);
  S = applyOp(S, op);
  afterOp(op, prevActive);
  if (hpBefore) showHpChange(hpBefore);
}

// PV dos tokens da cena antes de uma op que muda vida (para mostrar −dano / +cura no mapa)
function tokenHp(t) { const ch = t.charId && S.chars[t.charId]; return Number(ch ? ch.hp : t.hp) || 0; }
function hpSnapshot(op) {
  if (!board || !S) return null;
  const sc = S.scenes[app.sid()]; if (!sc) return null;
  let ids = [];
  if (op.type === 'token.update' && op.patch && 'hp' in op.patch && op.sid === app.sid()) ids = [op.id];
  else if (op.type === 'char.update' && op.patch && 'hp' in op.patch) ids = Object.values(sc.tokens).filter(t => t.charId === op.id).map(t => t.id);
  else if (op.type === 'chars') ids = Object.values(sc.tokens).filter(t => t.charId).map(t => t.id);
  if (!ids.length) return null;
  const m = new Map();
  ids.forEach(id => sc.tokens[id] && m.set(id, tokenHp(sc.tokens[id])));
  return m;
}
function showHpChange(before) {
  const sc = S.scenes[app.sid()]; if (!sc) return;
  for (const [id, old] of before) {
    const t = sc.tokens[id]; if (!t) continue;
    const d = tokenHp(t) - old;
    if (d) board.floatText(id, (d > 0 ? '+' : '−') + Math.abs(d), d > 0 ? '#5fca7d' : '#ff5a4f');
  }
}

function dispatch(op, opts = {}) {
  if (!S) return;
  if (me.gm) {
    if (opts.local) return applyLocal(op);
    hostApply(sanitize(op, me.cid), me.cid);
  } else {
    // remoteOnly: espera o Mestre devolver a op resolvida (ex.: ataques)
    if (!opts.remoteOnly) applyLocal(op);
    if (!opts.local) client && client.send({ t: 'op', op });
  }
}

function fx(f) {
  const msg = { ...f, cid: me.cid };
  if (me.gm) host && host.broadcast({ t: 'fx', fx: msg });
  else client && client.send({ t: 'fx', fx: f });
}

function afterOp(op, prevActive) {
  if (!board) return;
  const t = op.type;
  if (t === 'state.replace') {
    viewSid = null; board.resetCaches(); board.clearSel(); ui.refresh(); board.centerView();
    if (me.gm) scheduleSave();
    return;
  }
  if (t === 'asset.add') board.forgetImage(op.id);
  if (t.startsWith('fog.')) board.invalidateFog();
  if (t === 'scene.activate' || t === 'scene.remove' || prevActive !== S.activeScene) {
    if (!me.gm) { board.clearSel(); board.resetCaches(); board.centerView(); }
    ui.refresh('scenes');
  }
  if (t === 'scene.update' || t === 'scene.add') { ui.refresh('scenes'); if (op.patch && ('w' in op.patch || 'h' in op.patch)) board.invalidateFog(); }
  if (t === 'chat.add') { if (chatVisible(op.msg, me.cid, me.gm)) { ui.appendChat(op.msg); showDice(op.msg); } if (me.gm && !op.msg.to) toDiscord(op.msg); }
  if (t === 'chat.clear' || t.startsWith('channel.')) ui.refresh('chat');
  if (['chat.edit', 'chat.delete', 'chat.react', 'chat.patch'].includes(t)) ui.updateMsg(op.id);
  if (t === 'attack.dmg') { ui.updateMsg(op.id); combat.hidePrompt(op.id); showDmgDice(op); if (me.gm) toDiscordDmg(op); }
  if (t.startsWith('music.')) music && music.onOp();
  if (t === 'asset.add') music && music.assetArrived();
  if (t.startsWith('vchan.')) voice && voice.refresh();
  if (t === 'player.update') voice && voice.onPlayers();
  if (t.startsWith('init.') || (t === 'token.update' && op.patch && 'hidden' in op.patch)) combat && combat.refresh();
  if (t.startsWith('char.')) ui.refresh('chars');
  if (t.startsWith('journal.')) ui.refresh('journal');
  if (t.startsWith('init.')) ui.refresh('init');
  if (t.startsWith('token.')) { if (t !== 'token.update' || !op.patch || !onlyMove(op.patch)) ui.refresh('tokens'); }
  if (t === 'player.update') ui.refresh('players');
  board.markDirty();
  if (me.gm) scheduleSave();
}
const onlyMove = p => Object.keys(p).every(k => k === 'x' || k === 'y');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- dados 3D ----------------
function showDice(m) {
  const a = m.attack;
  const floatsNow = () => {
    if (!a || !a.results || !board) return;
    for (const r of a.results) board.floatText(r.id, r.hit ? (r.crit ? 'CRÍTICO!' : 'acertou!') : 'errou', r.hit ? '#ffd34d' : '#d7d7d7');
  };
  const after = () => { floatsNow(); if (a) combat.promptDamage(m.id); };
  if (!(m.roll || a) || !diceWanted(S)) { after(); return; }
  const color = (S.players[m.from] && S.players[m.from].color) || m.color || '#e0a43a';
  const who = esc(m.speaker || (S.players[m.from] && S.players[m.from].name) || '');
  let rolls, captions;
  if (m.roll) {
    const r = m.roll;
    rolls = [r];
    captions = [{ html: `<b>${r.total}</b><span>${esc(r.label || r.formula)} · ${who}</span>${r.crit ? '<em>CRÍTICO!</em>' : r.fumble ? '<em>FALHA!</em>' : ''}`, cls: r.crit ? 'crit' : r.fumble ? 'fumble' : '' }];
  } else {
    const res = a.results || [], hit = !res.length || a.hits;
    const verdict = res.length ? (a.hits ? (a.atk.crit ? 'CRÍTICO!' : 'ACERTOU!') : 'ERROU!') : '';
    rolls = [a.atk];
    captions = [{ html: `<b>${a.atk.total}</b><span>${esc(a.weapon || 'Ataque')} · ${who}</span>${verdict ? `<em>${verdict}</em>` : ''}`, cls: res.length ? (a.hits ? (a.atk.crit ? 'crit' : 'hit') : 'fumble') : '' }];
    void hit;
  }
  ui.markRolling(m.id, true);
  throwDice(rolls, { color, captions }).catch(e => console.warn(e)).finally(() => { ui.markRolling(m.id, false); after(); });
}

function showDmgDice(op) {
  const m = S.chat.find(x => x.id === op.id);
  if (!m || !op.dmg || !diceWanted(S)) return;
  const color = (S.players[m.from] && S.players[m.from].color) || m.color || '#e0a43a';
  ui.markRolling(m.id, true);
  throwDice([op.dmg], { color, captions: [{ html: `<b>${op.dmg.total}</b><span>de dano · ${esc(m.attack.weapon || m.attack.name)}</span>`, cls: 'dmg' }] })
    .catch(e => console.warn(e)).finally(() => ui.markRolling(m.id, false));
}

// ---------------- Discord (webhook, pelo navegador do Mestre) ----------------
const dcQueue = [];
let dcBusy = false;
async function discordSend(payload, now) {
  const cfg = lsGet('ml.discord', {});
  if (!cfg.url) return false;
  const send = async () => {
    try {
      const r = await fetch('api/discord', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: cfg.url, payload: { username: 'Mesa Livre · ' + ((S && S.name) || 'Campanha'), ...payload } }) });
      return r.ok;
    } catch { return false; }
  };
  if (now) return send();
  dcQueue.push(send);
  if (!dcBusy) {
    dcBusy = true;
    while (dcQueue.length) { await dcQueue.shift()(); await new Promise(r => setTimeout(r, 700)); }
    dcBusy = false;
  }
  return true;
}
const hexInt = h => parseInt(String(h || '#e0a43a').slice(1, 7), 16) || 0xe0a43a;
function toDiscord(m) {
  const cfg = lsGet('ml.discord', {});
  if (!cfg.url) return;
  const who = m.speaker || (S.players[m.from] && S.players[m.from].name) || 'Alguém';
  if (m.roll && cfg.rolls !== false) {
    const r = m.roll;
    discordSend({ embeds: [{ color: hexInt(m.color), title: `🎲 ${who}${r.label ? ' · ' + r.label : ''}`, description: `**${r.total}**${r.crit ? ' ✨ crítico' : r.fumble ? ' 💀 falha' : ''}\n\`${r.formula}\` ${describeRoll(r).replace(/~(\d+)~/g, '~~$1~~')}` }] });
  } else if (m.attack && cfg.combat !== false) {
    const a = m.attack, res = a.results || [];
    const lines = [`Ataque **${a.atk.total}** \`${a.atk.formula}\``];
    res.forEach(r => lines.push(`🎯 ${r.name}: ${r.hit ? (r.crit ? '**CRÍTICO**' : '**acertou**') : 'errou'}`));
    discordSend({ embeds: [{ color: hexInt(m.color), title: `⚔️ ${a.name} ataca${a.weapon ? ' com ' + a.weapon : ''}`, description: lines.join('\n') }] });
  } else if (m.kind === 'system' && cfg.combat !== false && /^(⚔️|▶|🏳️)/u.test(m.text || '')) {
    discordSend({ content: m.text });
  } else if (cfg.chat && (m.kind === 'text' || m.kind === 'emote') && m.text && (m.ch || 'mesa') === 'mesa') {
    discordSend({ content: m.kind === 'emote' ? `*${who} ${m.text}*` : `**${who}:** ${m.text}` });
  }
}

function toDiscordDmg(op) {
  const cfg = lsGet('ml.discord', {}), m = S.chat.find(x => x.id === op.id);
  if (!cfg.url || cfg.combat === false || !m || m.to) return;
  const hits = (m.attack.results || []).filter(r => r.hit).map(r => r.name).join(', ');
  discordSend({ embeds: [{ color: hexInt(m.color), title: `💥 ${m.attack.name} causa ${op.dmg.total} de dano${hits ? ' em ' + hits : ''}`, description: `\`${op.dmg.formula}\` ${describeRoll(op.dmg).replace(/~(\d+)~/g, '~~$1~~')}` }] });
}

function refreshModules(silent) {
  if (combat) combat.refresh(silent);
  if (music) music.refresh();
  if (voice) voice.refresh();
}

function setNet(lvl, txt) {
  const el = $('#net-status');
  const mode = (host || client) && (host || client).mode;
  el.textContent = lvl === 'ok' ? (me.gm ? 'online' : 'conectado') : txt;
  el.className = 'pill net ' + (lvl === 'ok' ? 'ok' : lvl === 'warn' ? 'warn' : 'bad');
  el.title = txt + (mode ? ' · via ' + (mode === 'servidor' ? 'servidor próprio' : 'P2P direto') : '');
}

// ---------------- entrada na mesa ----------------
function enterApp(code) {
  $('#lobby').hidden = true;
  $('#app').hidden = false;
  document.body.classList.toggle('gm', me.gm);
  $('#room-label').textContent = 'Sala ' + code;
  $('#room-label').title = me.gm ? 'Você é o Mestre' : 'Você é jogador';
  history.replaceState(null, '', '?sala=' + code);

  if (authEnabled()) mountUserButton($('#user-btn'));
  ui = initUI(app);
  board = createBoard($('#board'), app);
  app.board = board;
  combat = initCombat(app); app.combat = combat;
  music = initMusic(app); app.music = music;
  voice = initVoice(app); app.voice = voice;
  if (me.gm) { onlineList = [me.cid]; hookHostPeer(); }
  ui.refresh();
  refreshModules(true);
  board.centerView();

  $('#btn-copy-link').onclick = async () => {
    const link = location.origin + location.pathname + '?sala=' + code;
    try { await navigator.clipboard.writeText(link); ui.toast('Convite copiado: ' + link); }
    catch { prompt('Copie o convite:', link); }
  };

  // ferramentas
  const setTool = tool => {
    app.tool = tool;
    $$('#toolbar [data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
    board.markDirty();
  };
  app.setTool = setTool;
  $$('#toolbar [data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  $('#tb-center').onclick = () => board.centerView();
  $('#gm-preview').onchange = e => { app.gmPreview = e.target.checked; board.markDirty(); };
  window.addEventListener('keydown', e => {
    if (e.target.matches('input,textarea,select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const map = { v: 'select', r: 'measure', p: 'ping', d: 'draw' };
    if (me.gm) Object.assign(map, { w: 'wall', l: 'light' });
    const k = e.key.toLowerCase();
    if (map[k]) setTool(map[k]);
    if (k === 'c') board.centerView();
  });
  if (window.innerWidth <= 700) $('#sidebar').classList.add('closed');
}
