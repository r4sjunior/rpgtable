// Mesa Livre: ponto de entrada. Liga lobby, rede, estado, tabuleiro e interface.
import { Host, Client, randomCode } from './net.js';
import { applyOp, canDo, newCampaign, viewFor, chatVisible, journalVisible, uid } from './state.js';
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

let S = null, host = null, client = null, board = null, ui = null;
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
};
window.mesa = app; // útil para depurar pelo console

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
  S = saved && saved.scenes ? saved : newCampaign();
  S.gmCid = me.cid;
  S.players[me.cid] = { name: me.name, color: me.color, gm: true, image: me.image || null };
  S.authRequired = authEnabled();
  let code = $('#lb-resume').checked && lsGet('ml.hostCode', null);
  if (!code) code = randomCode();
  lsSet('ml.hostCode', code);
  lobbyStatus('Abrindo a sala…');
  startHost(code);
};

$('#lb-join').onclick = () => {
  if (!readIdentity()) return;
  const code = $('#lb-code').value.trim().toUpperCase();
  if (code.length !== 6) return lobbyStatus('O código tem 6 caracteres.');
  lobbyStatus('Procurando a sala…');
  $('#lb-join').disabled = true;
  startClient(code);
};

// ---------------- MESTRE ----------------
function startHost(code) {
  host = new Host({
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
      if (lvl === 'bad' && $('#app').hidden) { lobbyStatus(txt); lsSet('ml.hostCode', null); }
      if (lvl !== 'ok' && $('#app').hidden) lobbyStatus(txt);
    },
    onJoin: (cid, hello) => {
      const isNew = !S.players[cid];
      const name = String(hello.name || 'Jogador').slice(0, 24), color = /^#[0-9a-f]{6}$/i.test(hello.color) ? hello.color : '#3fa7a0';
      applyLocal({ type: 'player.update', cid, patch: { name, color, gm: false, image: hello.image || null } });
      host.send(cid, { t: 'welcome', state: viewFor(S, cid), you: cid });
      // imagens em mensagens separadas (a biblioteca fatia as grandes)
      for (const [id, data] of Object.entries(S.assets)) host.send(cid, { t: 'op', op: { type: 'asset.add', id, data } });
      broadcastOp({ type: 'player.update', cid, patch: { name, color, gm: false, image: hello.image || null } }, cid);
      updateOnline();
      postSystem(`${name} ${isNew ? 'chegou à mesa' : 'voltou'} 👋`);
    },
    onLeave: cid => {
      updateOnline();
      const p = S.players[cid];
      if (p) postSystem(`${p.name} saiu.`);
    },
    onMessage: (cid, d) => {
      if (d.t === 'op' && d.op) {
        if (canDo(S, d.op, cid)) {
          applyLocal(d.op);
          broadcastOp(d.op, cid);
        } else {
          host.send(cid, { t: 'resync', state: viewFor(S, cid) });
        }
      } else if (d.t === 'fx' && d.fx) {
        const fx = { ...d.fx, cid };
        if (fx.kind === 'handout' || (fx.pull && cid !== me.cid)) return; // só o Mestre faz isso
        board.handleFx(fx);
        host.broadcast({ t: 'fx', fx }, cid);
      }
    },
  });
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
function startClient(code) {
  client = new Client({
    code,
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
          S = d.state;
          if ($('#app').hidden) enterApp(code);
          else { board.resetCaches(); ui.refresh(); board.centerView(); }
          break;
        case 'resync': {
          const assets = S ? S.assets : {};
          S = { ...d.state, assets: { ...assets, ...d.state.assets } };
          board && board.resetCaches(); ui && ui.refresh();
          break;
        }
        case 'op': applyLocal(d.op); break;
        case 'journal': S.journal = d.journal; ui.refresh('journal'); break;
        case 'chars': S.chars = d.chars; ui.refresh('chars'); board.markDirty(); break;
        case 'online': onlineList = d.list; ui && ui.refresh('players'); break;
        case 'fx':
          if (d.fx.kind === 'handout') ui.showHandout(d.fx.id);
          else board && board.handleFx(d.fx);
          break;
      }
    },
  });
}

// ---------------- núcleo ----------------
function applyLocal(op) {
  const prevActive = S.activeScene;
  S = applyOp(S, op);
  afterOp(op, prevActive);
}

function dispatch(op, opts = {}) {
  if (!S) return;
  if (me.gm) {
    applyLocal(op);
    if (!opts.local) broadcastOp(op, me.cid);
  } else {
    applyLocal(op);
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
  if (t === 'chat.add') { if (chatVisible(op.msg, me.cid, me.gm)) ui.appendChat(op.msg); }
  if (t === 'chat.clear') ui.refresh('chat');
  if (t.startsWith('char.')) ui.refresh('chars');
  if (t.startsWith('journal.')) ui.refresh('journal');
  if (t.startsWith('init.')) ui.refresh('init');
  if (t.startsWith('token.')) { if (t !== 'token.update' || !op.patch || !onlyMove(op.patch)) ui.refresh('tokens'); }
  if (t === 'player.update') ui.refresh('players');
  board.markDirty();
  if (me.gm) scheduleSave();
}
const onlyMove = p => Object.keys(p).every(k => k === 'x' || k === 'y');

function setNet(lvl, txt) {
  const el = $('#net-status');
  el.textContent = lvl === 'ok' ? (me.gm ? '● online' : '● conectado') : txt;
  el.className = 'pill ' + (lvl === 'ok' ? 'ok' : 'bad');
  el.title = txt;
}

// ---------------- entrada na mesa ----------------
function enterApp(code) {
  $('#lobby').hidden = true;
  $('#app').hidden = false;
  document.body.classList.toggle('gm', me.gm);
  $('#room-label').textContent = (me.gm ? '🧙 Sala ' : '🗡️ Sala ') + code;
  history.replaceState(null, '', '?sala=' + code);

  if (authEnabled()) mountUserButton($('#user-btn'));
  ui = initUI(app);
  board = createBoard($('#board'), app);
  app.board = board;
  if (me.gm) onlineList = [me.cid];
  ui.refresh();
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
