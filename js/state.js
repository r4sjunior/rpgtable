// Estado da campanha, operações (ops) e regras de permissão.
// O Mestre é a autoridade: toda op passa por applyOp no navegador dele e é repassada aos jogadores.

export const uid = (p = '') => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);

export const CONDITIONS = [
  ['caido', '🛌', 'Caído'], ['envenenado', '🤢', 'Envenenado'], ['atordoado', '💫', 'Atordoado'],
  ['cego', '🙈', 'Cego'], ['amedrontado', '😱', 'Amedrontado'], ['agarrado', '🤼', 'Agarrado'],
  ['paralisado', '🧊', 'Paralisado'], ['invisivel', '👻', 'Invisível'], ['concentrando', '🧠', 'Concentrando'],
  ['sangrando', '🩸', 'Sangrando'], ['queimando', '🔥', 'Queimando'], ['abencoado', '✨', 'Abençoado'],
  ['inconsciente', '💤', 'Inconsciente'], ['morto', '💀', 'Morto'],
];

export function newScene(name = 'Nova cena') {
  return {
    id: uid('sc'), name, bg: null, bgW: 0, bgH: 0, w: 2800, h: 2100,
    grid: { size: 70, show: true, color: '#000000', alpha: 0.28, ox: 0, oy: 0, unit: 1.5, unitName: 'm', diag: 'simple' },
    fog: { enabled: false, base: 'hidden', ops: [] },
    vision: false, globalLight: true, darkness: 0.85,
    walls: {}, lights: {}, drawings: {}, templates: {}, tokens: {},
  };
}

export function newCampaign() {
  const sc = newScene('Cena 1');
  return {
    v: 2, name: 'Minha campanha', activeScene: sc.id,
    scenes: { [sc.id]: sc },
    chars: {}, journal: {}, assets: {}, players: {},
    initiative: { list: [], turn: 0, round: 1, active: false },
    chat: [],
    channels: [{ id: 'mesa', name: 'mesa' }, { id: 'off', name: 'fora-do-jogo' }],
    voiceChannels: [{ id: 'v1', name: 'Mesa' }, { id: 'v2', name: 'Conversa paralela' }],
    music: { queue: [], cur: null, playing: false, pos: 0, at: 0, loop: true, djAll: true },
  };
}

// completa campanhas salvas em versões antigas
export function normalize(S) {
  const d = newCampaign();
  for (const k of ['channels', 'voiceChannels', 'music', 'chars', 'journal', 'assets', 'players']) if (!S[k]) S[k] = d[k];
  S.initiative = { ...d.initiative, ...(S.initiative || {}) };
  S.music = { ...d.music, ...S.music, queue: S.music.queue || [] };
  return S;
}

export function newChar(owner = null) {
  return {
    id: uid('ch'), name: 'Novo personagem', owner, img: null, concept: '', level: 1,
    hp: 10, hpMax: 10, ac: 10, speed: 9, npc: false,
    attrs: { FOR: 10, DES: 10, CON: 10, INT: 10, SAB: 10, CAR: 10 },
    rolls: [{ name: 'Espada', formula: '1d20+3', dmg: '1d8+1' }, { name: 'Percepção', formula: '1d20+1' }],
    skills: '', inventory: '', notes: '', bio: '', color: null,
  };
}

export const MAX_CHAT = 300;

// ---------- aplicação das ops ----------
export function applyOp(S, op) {
  const sc = op.sid ? S.scenes[op.sid] : null;
  switch (op.type) {
    case 'state.replace': return op.state;
    case 'campaign.update': Object.assign(S, pick(op.patch, ['name'])); break;
    case 'scene.add': S.scenes[op.scene.id] = op.scene; break;
    case 'scene.update': if (sc) mergeScene(sc, op.patch); break;
    case 'scene.remove':
      if (Object.keys(S.scenes).length > 1) {
        delete S.scenes[op.sid];
        if (S.activeScene === op.sid) S.activeScene = Object.keys(S.scenes)[0];
      }
      break;
    case 'scene.activate': if (S.scenes[op.sid]) S.activeScene = op.sid; break;

    case 'token.add': if (sc) sc.tokens[op.token.id] = op.token; break;
    case 'token.update': if (sc && sc.tokens[op.id]) Object.assign(sc.tokens[op.id], op.patch); break;
    case 'token.remove': if (sc) { delete sc.tokens[op.id]; S.initiative.list = S.initiative.list.filter(e => e.tokenId !== op.id); } break;

    case 'wall.add': if (sc) sc.walls[op.wall.id] = op.wall; break;
    case 'wall.update': if (sc && sc.walls[op.id]) Object.assign(sc.walls[op.id], op.patch); break;
    case 'wall.remove': if (sc) delete sc.walls[op.id]; break;
    case 'walls.clear': if (sc) sc.walls = {}; break;

    case 'light.add': if (sc) sc.lights[op.light.id] = op.light; break;
    case 'light.remove': if (sc) delete sc.lights[op.id]; break;

    case 'draw.add': if (sc) sc.drawings[op.d.id] = op.d; break;
    case 'draw.remove': if (sc) delete sc.drawings[op.id]; break;
    case 'draw.clear': if (sc) {
      if (op.author) for (const k in sc.drawings) { if (sc.drawings[k].author === op.author) delete sc.drawings[k]; }
      else sc.drawings = {};
    } break;

    case 'tpl.add': if (sc) sc.templates[op.t.id] = op.t; break;
    case 'tpl.remove': if (sc) delete sc.templates[op.id]; break;

    case 'fog.op': if (sc) sc.fog.ops.push(op.op); break;
    case 'fog.reset': if (sc) { sc.fog.ops = []; sc.fog.base = op.base; } break;

    case 'chat.add': S.chat.push(op.msg); if (S.chat.length > MAX_CHAT) S.chat.splice(0, S.chat.length - MAX_CHAT); break;
    case 'chat.clear': S.chat = []; break;
    case 'chat.edit': { const m = findMsg(S, op.id); if (m) { m.text = String(op.text).slice(0, 2000); m.edited = true; } break; }
    case 'chat.delete': S.chat = S.chat.filter(m => m.id !== op.id); break;
    case 'chat.react': {
      const m = findMsg(S, op.id); if (!m) break;
      const r = m.reacts || (m.reacts = {}), L = r[op.emoji] || [];
      r[op.emoji] = op.on ? [...new Set([...L, op.cid])] : L.filter(c => c !== op.cid);
      if (!r[op.emoji].length) delete r[op.emoji];
      break;
    }
    case 'attack.dmg': { const m = findMsg(S, op.id); if (m && m.attack && !m.attack.dmg) m.attack.dmg = op.dmg; break; }
    case 'chat.patch': { const m = findMsg(S, op.id); if (m) deepAssign(m, op.patch); break; }
    case 'channel.add': if (!S.channels.find(c => c.id === op.ch.id)) S.channels.push(op.ch); break;
    case 'channel.remove': if (op.id !== 'mesa') { S.channels = S.channels.filter(c => c.id !== op.id); S.chat = S.chat.filter(m => m.ch !== op.id); } break;
    case 'vchan.add': if (!S.voiceChannels.find(c => c.id === op.ch.id)) S.voiceChannels.push(op.ch); break;
    case 'vchan.remove': S.voiceChannels = S.voiceChannels.filter(c => c.id !== op.id); break;

    case 'music.add': if (S.music.queue.length < 300) { S.music.queue.push(...[].concat(op.track)); if (!S.music.cur) S.music.cur = S.music.queue[0].id; } break;
    case 'music.remove': {
      const Q = S.music.queue, i = Q.findIndex(t => t.id === op.id); if (i < 0) break;
      Q.splice(i, 1);
      if (S.music.cur === op.id) { const n = Q[i] || Q[0]; Object.assign(S.music, { cur: n ? n.id : null, pos: 0, at: op.at || 0, playing: !!n && S.music.playing }); }
      break;
    }
    case 'music.clear': Object.assign(S.music, { queue: [], cur: null, playing: false, pos: 0 }); break;
    case 'music.set': Object.assign(S.music, pick(op.patch, ['cur', 'playing', 'pos', 'at', 'loop', 'djAll'])); break;

    case 'char.add': S.chars[op.char.id] = op.char; break;
    case 'char.update': if (S.chars[op.id]) deepAssign(S.chars[op.id], op.patch); break;
    case 'char.remove': delete S.chars[op.id]; break;

    case 'journal.add': S.journal[op.entry.id] = op.entry; break;
    case 'journal.update': if (S.journal[op.id]) Object.assign(S.journal[op.id], op.patch); break;
    case 'journal.remove': delete S.journal[op.id]; break;

    case 'init.set': S.initiative = op.init; break;
    case 'init.next': {
      const I = S.initiative, n = I.list.length; if (!n) break;
      I.turn = (I.turn || 0) + 1;
      if (I.turn >= n) { I.turn = 0; I.round = (I.round || 1) + 1; }
      break;
    }
    case 'init.upsert': {
      const L = S.initiative.list, i = L.findIndex(e => e.tokenId === op.entry.tokenId);
      if (i >= 0) L[i] = { ...L[i], ...op.entry }; else L.push(op.entry);
      break;
    }

    case 'asset.add': S.assets[op.id] = op.data; break;
    case 'player.update': S.players[op.cid] = { ...(S.players[op.cid] || {}), ...op.patch }; break;
  }
  return S;
}

function findMsg(S, id) { return S.chat.find(m => m.id === id); }
export const initSorted = I => [...I.list].sort((a, b) => (b.value ?? -99) - (a.value ?? -99));
export const currentTurn = S => { const I = S.initiative; return I && I.list.length ? initSorted(I)[I.turn] || null : null; };

function mergeScene(sc, patch) {
  for (const k in patch) {
    if ((k === 'grid' || k === 'fog') && typeof patch[k] === 'object') Object.assign(sc[k], patch[k]);
    else sc[k] = patch[k];
  }
}
function deepAssign(t, p) {
  for (const k in p) {
    if (p[k] && typeof p[k] === 'object' && !Array.isArray(p[k]) && t[k] && typeof t[k] === 'object') deepAssign(t[k], p[k]);
    else t[k] = p[k];
  }
}
function pick(o, keys) { const r = {}; keys.forEach(k => { if (k in o) r[k] = o[k]; }); return r; }
const onlyKeys = (o, keys) => o && Object.keys(o).every(k => keys.includes(k));

// ---------- permissões (verificadas no navegador do Mestre) ----------
export function ownsToken(t, cid) { return !!t && (t.owners === 'all' || (Array.isArray(t.owners) && t.owners.includes(cid))); }

export function canDo(S, op, cid) {
  const sc = op.sid ? S.scenes[op.sid] : null;
  switch (op.type) {
    case 'token.update': {
      const t = sc && sc.tokens[op.id];
      return ownsToken(t, cid) && onlyKeys(op.patch, ['x', 'y', 'hp', 'hpMax', 'conds', 'img', 'color']);
    }
    case 'wall.update': {
      const w = sc && sc.walls[op.id];
      return !!w && w.door && !w.locked && onlyKeys(op.patch, ['open']);
    }
    case 'draw.add': return op.d && op.d.author === cid;
    case 'draw.remove': return sc && sc.drawings[op.id] && sc.drawings[op.id].author === cid;
    case 'draw.clear': return op.author === cid;
    case 'tpl.add': return op.t && op.t.author === cid;
    case 'tpl.remove': return sc && sc.templates[op.id] && sc.templates[op.id].author === cid;
    case 'chat.add': return op.msg && op.msg.from === cid && String(op.msg.text || '').length <= 2000 && op.msg.kind !== 'system-gm'
      && (!op.msg.ch || S.channels.some(c => c.id === op.msg.ch));
    case 'chat.edit': { const m = findMsg(S, op.id); return !!m && m.from === cid && (m.kind === 'text' || m.kind === 'emote'); }
    case 'chat.delete': { const m = findMsg(S, op.id); return !!m && m.from === cid; }
    case 'chat.react': { const m = findMsg(S, op.id); return !!m && op.cid === cid && typeof op.emoji === 'string' && op.emoji.length <= 8 && chatVisible(m, cid, false); }
    case 'music.add': return [].concat(op.track).every(t => t && t.by === cid && typeof t.src === 'string' && t.src.length < 2000);
    case 'music.remove': { const t = S.music.queue.find(x => x.id === op.id); return !!t && (t.by === cid || S.music.djAll); }
    case 'music.set': return S.music.djAll && onlyKeys(op.patch, ['cur', 'playing', 'pos', 'at']);
    case 'init.next': { const e = currentTurn(S); const t = e && S.scenes[e.sid] && S.scenes[e.sid].tokens[e.tokenId]; return !!t && ownsToken(t, cid); }
    case 'char.add': return false; // só o Mestre cria fichas
    case 'char.update': return S.chars[op.id] && S.chars[op.id].owner === cid && !('owner' in op.patch) && !('npc' in op.patch);
    case 'char.remove': return false;
    case 'attack.dmg': {
      const m = findMsg(S, op.id), a = m && m.attack;
      return !!a && m.from === cid && !a.dmg && Array.isArray(a.results) && (a.hits > 0 || !a.results.length)
        && !!op.dmg && typeof op.dmg.total === 'number' && Array.isArray(op.dmg.parts);
    }
    case 'asset.add': return typeof op.data === 'string' && op.data.length < 12_000_000;
    case 'player.update': return op.cid === cid && onlyKeys(op.patch, ['name', 'color', 'targets', 'voice'])
      && (!op.patch.targets || (Array.isArray(op.patch.targets) && op.patch.targets.length <= 20));
    case 'init.upsert': {
      for (const s of Object.values(S.scenes)) if (s.tokens[op.entry.tokenId]) return ownsToken(s.tokens[op.entry.tokenId], cid);
      return false;
    }
    default: return false;
  }
}

// ---------- visibilidade (o que cada jogador recebe) ----------
export function chatVisible(msg, cid, isGM) {
  if (!msg.to) return true;
  if (isGM) return true;
  return msg.from === cid || msg.to.includes(cid);
}
export function journalVisible(e, cid, isGM) {
  return isGM || e.shared === 'all' || (Array.isArray(e.shared) && e.shared.includes(cid));
}

// Cópia do estado filtrada para um jogador (sem assets: eles vão em mensagens separadas)
export function viewFor(S, cid) {
  const v = { ...S, assets: {} };
  v.chat = S.chat.filter(m => chatVisible(m, cid, false));
  v.journal = {};
  for (const k in S.journal) if (journalVisible(S.journal[k], cid, false)) v.journal[k] = S.journal[k];
  // o jogador recebe só a ficha completa que o Mestre liberou para ele; das outras, o básico para os tokens
  v.chars = {};
  for (const k in S.chars) {
    const c = S.chars[k];
    v.chars[k] = c.owner === cid ? c : { id: c.id, name: c.name, img: c.img, color: c.color || null, hp: c.hp, hpMax: c.hpMax, owner: c.owner, npc: !!c.npc, stub: true, attrs: { DES: c.attrs && c.attrs.DES }, rolls: [] };
  }
  return v;
}
