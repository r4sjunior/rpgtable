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
    initiative: { list: [], turn: 0, round: 1 },
    chat: [],
  };
}

export function newChar(owner = null) {
  return {
    id: uid('ch'), name: 'Novo personagem', owner, img: null, concept: '', level: 1,
    hp: 10, hpMax: 10, ac: 10, speed: 9, npc: false,
    attrs: { FOR: 10, DES: 10, CON: 10, INT: 10, SAB: 10, CAR: 10 },
    rolls: [{ name: 'Ataque', formula: '1d20+3' }, { name: 'Dano', formula: '1d8+1' }],
    skills: '', inventory: '', notes: '',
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

    case 'char.add': S.chars[op.char.id] = op.char; break;
    case 'char.update': if (S.chars[op.id]) deepAssign(S.chars[op.id], op.patch); break;
    case 'char.remove': delete S.chars[op.id]; break;

    case 'journal.add': S.journal[op.entry.id] = op.entry; break;
    case 'journal.update': if (S.journal[op.id]) Object.assign(S.journal[op.id], op.patch); break;
    case 'journal.remove': delete S.journal[op.id]; break;

    case 'init.set': S.initiative = op.init; break;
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
      return ownsToken(t, cid) && onlyKeys(op.patch, ['x', 'y', 'hp', 'hpMax', 'conds']);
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
    case 'chat.add': return op.msg && op.msg.from === cid;
    case 'char.add': return op.char && op.char.owner === cid && !op.char.npc;
    case 'char.update': return S.chars[op.id] && S.chars[op.id].owner === cid && !('owner' in op.patch) && !('npc' in op.patch);
    case 'char.remove': return S.chars[op.id] && S.chars[op.id].owner === cid;
    case 'asset.add': return typeof op.data === 'string' && op.data.length < 6_000_000;
    case 'player.update': return op.cid === cid && onlyKeys(op.patch, ['name', 'color']);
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
  v.chars = {};
  for (const k in S.chars) if (!S.chars[k].npc || S.chars[k].owner === cid) v.chars[k] = S.chars[k];
  return v;
}
