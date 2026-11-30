// Sistema de combate: iniciar combate, ordem de turnos na tela de todos, alvos, ataques
// contra a defesa do alvo, dano aplicado no token e dados 3D para todo mundo ver.
import { parseAndRoll, describeRoll } from './dice.js';
import { uid, ownsToken, initSorted, currentTurn } from './state.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mod = v => Math.floor((Number(v) - 10) / 2);

// dados dobrados no crítico: 1d8+3 -> 2d8+3
export const critFormula = f => String(f).replace(/(\d*)d(\d+)/gi, (_, n, s) => `${(Number(n) || 1) * 2}d${s}`);

function tokenInfo(S, sid, id) {
  const sc = S.scenes[sid], t = sc && sc.tokens[id];
  if (!t) return null;
  const ch = t.charId ? S.chars[t.charId] : null;
  return { t, ch, name: t.name || (ch && ch.name) || 'Token', hp: ch ? ch.hp : t.hp, hpMax: ch ? ch.hpMax : t.hpMax, def: ch ? Number(ch.ac) || 10 : Number(t.ac) || 10 };
}

// Mestre: decide acerto/erro com os dados completos (os jogadores não veem a defesa dos PdMs)
export function resolveAttack(S, msg) {
  const a = msg.attack;
  if (!a || !a.atk) return msg;
  a.results = (a.targets || []).slice(0, 10).map(id => {
    const ti = tokenInfo(S, a.sid, id);
    if (!ti) return null;
    const hit = a.atk.fumble ? false : a.atk.crit ? true : a.atk.total >= ti.def;
    return { id, name: ti.name, hit, crit: !!a.atk.crit && hit };
  }).filter(Boolean);
  a.hits = a.results.filter(r => r.hit).length;
  a.applied = false;
  return msg;
}

// ops de dano para os alvos atingidos
export function damageOps(S, msg) {
  const a = msg.attack, ops = [];
  if (!a || !a.dmg || !a.results) return ops;
  for (const r of a.results) {
    if (!r.hit) continue;
    const ti = tokenInfo(S, a.sid, r.id); if (!ti) continue;
    const hp = Math.max(0, (Number(ti.hp) || 0) - Math.max(0, a.dmg.total));
    if (ti.ch) ops.push({ type: 'char.update', id: ti.ch.id, patch: { hp } });
    else ops.push({ type: 'token.update', sid: a.sid, id: r.id, patch: { hp } });
    if (hp <= 0 && ti.hpMax > 0) {
      const cond = ti.ch && ti.ch.owner ? 'inconsciente' : 'morto';
      const conds = [...new Set([...(ti.t.conds || []), cond])];
      ops.push({ type: 'token.update', sid: a.sid, id: r.id, patch: { conds } });
    }
  }
  ops.push({ type: 'chat.patch', id: msg.id, patch: { attack: { applied: true } } });
  return ops;
}

export function attackCardHTML(m, S, me) {
  const a = m.attack, rr = r => `<span class="formula">${esc(r.formula)} · ${esc(describeRoll(r)).replace(/~(\d+)~/g, '<s>$1</s>')}</span>`;
  const res = a.results || [];
  const targets = res.length ? `<div class="atk-targets">${res.map(r => {
    const def = me.gm ? tokenInfo(S, a.sid, r.id)?.def : null;
    return `<span class="atk-t ${r.hit ? 'hit' : 'miss'}">🎯 ${esc(r.name)}${def != null ? ` <small>(def ${def})</small>` : ''} · ${r.hit ? (r.crit ? 'CRÍTICO!' : 'acertou') : 'errou'}</span>`;
  }).join('')}</div>` : '';
  const canDmg = !a.dmg && Array.isArray(a.results) && (!res.length || a.hits);
  const mine = m.from === me.cid;
  const dmgLine = a.dmg ? `<div class="atk-line">💥 Dano <b class="total dmg">${a.dmg.total}</b> ${rr(a.dmg)}${a.applied ? ' <span class="tag">aplicado</span>' : res.length ? ' <span class="tag">aplicando…</span>' : ''}</div>`
    : canDmg ? (mine || me.gm ? `<button class="primary small atk-dmg" data-dmg="${m.id}">🎲 Rolar dano${a.dmgFormula ? ' (' + esc(a.atk.crit ? critFormula(a.dmgFormula) : a.dmgFormula) + ')' : ''}</button>`
      : '<div class="hint">Aguardando a rolagem de dano…</div>') : '';
  return `<div class="atk-card">
    <div class="atk-head">⚔️ <b>${esc(a.name)}</b> ataca${a.weapon ? ` com <b>${esc(a.weapon)}</b>` : ''}${a.mode ? ` <small>(${a.mode === 'adv' ? 'vantagem' : 'desvantagem'})</small>` : ''}</div>
    <div class="atk-line">🎲 Ataque <b class="total ${a.atk.crit ? 'crit' : ''} ${a.atk.fumble ? 'fumble' : ''}">${a.atk.total}</b> ${rr(a.atk)}</div>
    ${targets}
    ${dmgLine}
  </div>`;
}

export function initCombat(app) {
  const S = () => app.S(), me = app.me;
  const bar = document.getElementById('combat-bar');
  let lastTurnKey = null, wasActive = null;

  const entryToken = e => e && S().scenes[e.sid] && S().scenes[e.sid].tokens[e.tokenId];
  const nameOf = e => { const t = entryToken(e); return t ? (tokenInfo(S(), e.sid, e.tokenId) || {}).name : e.name; };
  const isMine = e => { const t = entryToken(e); return !!t && ownsToken(t, me.cid); };

  // ---------- barra de combate ----------
  function renderBar() {
    const I = S().initiative;
    const on = I.active && I.list.length;
    bar.hidden = !on;
    document.body.classList.toggle('in-combat', !!on);
    if (!on) return;
    const L = initSorted(I), cur = L[I.turn];
    const visible = L.filter(e => { const t = entryToken(e); return me.gm || !(t && t.hidden); });
    const missing = L.filter(e => e.value == null && isMine(e));
    bar.innerHTML = `<span class="cb-round"><i data-lucide="swords"></i> Rodada ${I.round}</span>
      <div class="cb-order">${visible.map(e => {
        const t = entryToken(e), src = t && (t.img || (t.charId && S().chars[t.charId]?.img));
        const img = src && S().assets[src] ? `<img src="${S().assets[src]}" alt="">` : `<span>${esc((nameOf(e) || '?').slice(0, 2).toUpperCase())}</span>`;
        return `<div class="cb-chip ${e === cur ? 'cur' : ''} ${isMine(e) ? 'mine' : ''}" title="${esc(nameOf(e))} · ${e.value ?? '—'}" style="--c:${esc(t ? t.color : '#888')}" data-tk="${e.tokenId}">${img}<b>${e.value ?? '?'}</b></div>`;
      }).join('')}</div>
      <span class="cb-now">${cur ? `Vez de <b>${esc(nameOf(cur))}</b>` : ''}</span>
      ${missing.length ? `<button class="small primary" data-c="rollinit">🎲 Rolar iniciativa</button>` : ''}
      ${cur && (me.gm || isMine(cur)) ? '<button class="small primary" data-c="next">Encerrar turno ▶</button>' : ''}
      ${me.gm ? '<button class="small danger" data-c="end" title="Encerrar combate">✕</button>' : ''}`;
    const B = k => bar.querySelector(`[data-c=${k}]`);
    if (B('next')) B('next').onclick = nextTurn;
    if (B('end')) B('end').onclick = endCombat;
    if (B('rollinit')) B('rollinit').onclick = () => missing.forEach(e => { const t = entryToken(e); if (t) app.rollInit(t, e.sid); });
    bar.querySelectorAll('[data-tk]').forEach(el => el.onclick = () => focusToken(el.dataset.tk));
  }

  function focusToken(id) {
    const e = S().initiative.list.find(x => x.tokenId === id), t = entryToken(e);
    if (!t || e.sid !== app.sid()) return;
    const g = S().scenes[e.sid].grid.size * (t.size || 1) / 2;
    app.board.panTo(t.x + g, t.y + g);
  }

  function nextTurn() {
    const L = initSorted(S().initiative);
    const n = L.length; if (!n) return;
    const I = S().initiative;
    const willWrap = I.turn + 1 >= n;
    app.dispatch({ type: 'init.next' });
    if (willWrap) app.post({ kind: 'system', text: `⚔️ Rodada ${S().initiative.round}` });
    const e = initSorted(S().initiative)[S().initiative.turn];
    if (e) { const t = entryToken(e); if (!(t && t.hidden)) app.post({ kind: 'system', text: `▶ Vez de ${nameOf(e)}` }); }
  }

  function startCombat() {
    const sid = app.sid(), sc = S().scenes[sid];
    let list = S().initiative.list;
    if (!list.length) {
      const ids = app.board.sel.size ? [...app.board.sel] : Object.keys(sc.tokens);
      list = ids.map(id => sc.tokens[id]).filter(Boolean).map(t => ({ tokenId: t.id, sid, name: (tokenInfo(S(), sid, t.id) || {}).name, value: null }));
    }
    if (!list.length) return app.toast('Coloque tokens na cena (ou selecione os que vão lutar).');
    // PdMs (sem dono jogador) rolam sozinhos; jogadores rolam a própria iniciativa
    const rolled = [];
    list = list.map(e => {
      if (e.value != null) return e;
      const t = sc.tokens[e.tokenId] || entryToken(e);
      const hasPlayer = t && (t.owners === 'all' || (Array.isArray(t.owners) && t.owners.some(c => c !== S().gmCid)));
      if (hasPlayer) return e;
      const ch = t && t.charId && S().chars[t.charId], m = ch ? mod(ch.attrs.DES) : 0;
      const r = parseAndRoll(`1d20${m >= 0 ? '+' : ''}${m}`);
      rolled.push(`${e.name} ${r.total}`);
      return { ...e, value: r.total };
    });
    app.dispatch({ type: 'init.set', init: { ...S().initiative, list, turn: 0, round: 1, active: true } });
    app.post({ kind: 'system', text: '⚔️ Combate! Rolem a iniciativa.' + (rolled.length ? ' PdMs: ' + rolled.join(' · ') : '') });
  }

  function endCombat() {
    if (!confirm('Encerrar o combate?')) return;
    app.dispatch({ type: 'init.set', init: { ...S().initiative, list: [], turn: 0, round: 1, active: false } });
    app.post({ kind: 'system', text: '🏳️ Combate encerrado.' });
  }

  // ---------- avisos ----------
  function splash(html, cls) {
    const el = document.createElement('div');
    el.className = 'splash ' + (cls || '');
    el.innerHTML = html;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2300);
  }
  function chime() {
    try {
      const c = new (window.AudioContext || window.webkitAudioContext)(), t = c.currentTime;
      [660, 880, 1320].forEach((f, i) => {
        const o = c.createOscillator(), g = c.createGain();
        o.frequency.value = f; o.type = 'triangle';
        g.gain.setValueAtTime(0.0001, t + i * 0.09); g.gain.exponentialRampToValueAtTime(0.12, t + i * 0.09 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.4);
        o.connect(g).connect(c.destination); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.45);
      });
      setTimeout(() => c.close(), 1500);
    } catch {}
  }

  function checkTurn(silent) {
    const I = S().initiative;
    if (wasActive === false && I.active && I.list.length && !silent) { splash('⚔️ COMBATE!', 'big'); chime(); }
    wasActive = !!I.active;
    const e = I.active ? currentTurn(S()) : null;
    const key = e ? e.tokenId + ':' + I.round + ':' + I.turn : null;
    if (key === lastTurnKey) return;
    lastTurnKey = key;
    if (!e || silent) return;
    if (!me.gm && isMine(e)) { splash(`🗡️ Sua vez, ${esc(nameOf(e))}!`); chime(); focusToken(e.tokenId); }
    else if (me.gm) focusToken(e.tokenId);
    app.board.markDirty();
  }

  // ---------- ataque ----------
  function openAttack(tokenId) {
    const sid = app.sid(), ti = tokenInfo(S(), sid, tokenId);
    if (!ti) return;
    const atks = ti.ch ? ti.ch.rolls.filter(r => r.formula) : [];
    const tg = myTargets(sid);
    const body = app.openModal(`<h3>⚔️ Atacar com ${esc(ti.name)}</h3>
      <p class="hint">Alvos: ${tg.length ? tg.map(id => `<b>${esc(tokenInfo(S(), sid, id)?.name)}</b>`).join(', ') : 'nenhum. Use 🎯 na barra de ferramentas, ou passe o mouse no inimigo e aperte <b>T</b>.'}</p>
      <div class="row"><label>Rolagem <select data-k="mode"><option value="">Normal</option><option value="adv">Vantagem</option><option value="dis">Desvantagem</option></select></label>
      <label>Bônus extra <input data-k="bonus" placeholder="ex.: +2"></label></div>
      ${atks.map((r, i) => `<div class="item"><span class="grow"><b>${esc(r.name)}</b><br><span class="hint">acerto ${esc(r.formula)}${r.dmg ? ' · dano ' + esc(r.dmg) : ''}</span></span><button class="small primary" data-atk="${i}">Atacar</button></div>`).join('')}
      <h3>Ataque livre</h3>
      <div class="row"><label>Acerto <input data-k="f" value="1d20"></label><label>Dano <input data-k="d" placeholder="1d6"></label><label>Nome <input data-k="n" placeholder="Golpe"></label></div>
      <button class="primary" data-atk="free">Atacar</button>`);
    const V = k => body.querySelector(`[data-k=${k}]`).value.trim();
    body.querySelectorAll('[data-atk]').forEach(b => b.onclick = () => {
      const r = b.dataset.atk === 'free' ? { name: V('n') || 'Ataque', formula: V('f') || '1d20', dmg: V('d') } : atks[b.dataset.atk];
      let f = r.formula + (V('bonus') ? (/^[+-]/.test(V('bonus')) ? V('bonus') : '+' + V('bonus')) : '');
      attack(tokenId, { weapon: r.name, formula: f, dmg: r.dmg, mode: V('mode') });
      app.closeModal();
    });
  }

  function myTargets(sid) {
    const L = (S().players[me.cid] && S().players[me.cid].targets) || [];
    return L.filter(id => S().scenes[sid].tokens[id]);
  }

  function attack(tokenId, { weapon, formula, dmg, mode }) {
    const sid = app.sid(), ti = tokenInfo(S(), sid, tokenId);
    let atk;
    try { atk = parseAndRoll(formula + (mode ? ' ' + mode : '')); } catch (e) { return app.toast(e.message); }
    const secret = me.gm && ti.t.hidden;
    app.post({
      kind: 'attack', speaker: ti.name,
      attack: { tokenId, sid, name: ti.name, weapon, atk, dmg: null, dmgFormula: dmg || '', mode, targets: myTargets(sid) },
      ...(secret ? { to: [S().gmCid] } : {}),
    }, { remoteOnly: true });
  }

  // depois do acerto, quem atacou rola o dano; o Mestre tira dos PV dos alvos atingidos
  function rollDamage(msgId) {
    const m = S().chat.find(x => x.id === msgId), a = m && m.attack;
    if (!a || a.dmg) return;
    let f = a.dmgFormula;
    if (!f) { f = prompt('Fórmula do dano (ex.: 1d8+3):', '1d6'); if (!f) return; }
    let dr;
    try { dr = parseAndRoll(a.atk.crit ? critFormula(f) : f); } catch (e) { return app.toast('Dano: ' + e.message); }
    dr.label = 'Dano' + (a.weapon ? ' · ' + a.weapon : '');
    app.dispatch({ type: 'attack.dmg', id: msgId, dmg: dr });
  }

  // botão flutuante para quem atacou: aparece no acerto, some quando o dano é rolado
  function promptDamage(msgId) {
    const m = S().chat.find(x => x.id === msgId), a = m && m.attack;
    if (!a || m.from !== me.cid || a.dmg || !Array.isArray(a.results) || (a.results.length && !a.hits)) return;
    let el = document.getElementById('dmg-prompt');
    if (!el) { el = document.createElement('div'); el.id = 'dmg-prompt'; document.getElementById('app').appendChild(el); }
    const f = a.dmgFormula ? (a.atk.crit ? critFormula(a.dmgFormula) : a.dmgFormula) : '';
    el.dataset.id = msgId;
    el.innerHTML = `<b>${a.atk.crit ? 'CRÍTICO!' : 'Acertou!'}</b> ${a.results.length ? esc(a.results.filter(r => r.hit).map(r => r.name).join(', ')) : ''}
      <button class="primary" data-x="roll">🎲 Rolar dano${f ? ' (' + esc(f) + ')' : ''}</button><button class="small" data-x="close" title="Depois">✕</button>`;
    el.querySelector('[data-x=roll]').onclick = () => { hidePrompt(); rollDamage(msgId); };
    el.querySelector('[data-x=close]').onclick = hidePrompt;
  }
  function hidePrompt(id) { const el = document.getElementById('dmg-prompt'); if (el && (!id || el.dataset.id === id)) el.remove(); }

  function toggleTarget(id) {
    const L = (S().players[me.cid] && S().players[me.cid].targets) || [];
    const targets = L.includes(id) ? L.filter(x => x !== id) : [...L, id].slice(-10);
    app.dispatch({ type: 'player.update', cid: me.cid, patch: { targets } });
  }
  function clearTargets() { app.dispatch({ type: 'player.update', cid: me.cid, patch: { targets: [] } }); }

  // ---------- aba de combate (Mestre) ----------
  const st = document.getElementById('init-start');
  if (st) st.onclick = startCombat;

  return {
    refresh(silent) { renderBar(); checkTurn(silent); if (st) st.hidden = !!S().initiative.active; },
    openAttack, toggleTarget, clearTargets, nextTurn, rollDamage, promptDamage, hidePrompt,
  };
}
