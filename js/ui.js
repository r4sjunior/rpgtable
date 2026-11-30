// Interface: painel lateral, chat, fichas, diário, iniciativa, cenas e modais.
import { parseAndRoll, describeRoll } from './dice.js';
import { uid, newChar, newScene, newCampaign, ownsToken, CONDITIONS } from './state.js';
import { fileToDataURL, lsSet } from './store.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mod = v => Math.floor((Number(v) - 10) / 2);
const fmtMod = m => (m >= 0 ? '+' : '') + m;

export function initUI(app) {
  const S = () => app.S();
  const me = app.me;
  const canEditChar = c => me.gm || c.owner === me.cid;
  const playerName = cid => (S().players[cid] && S().players[cid].name) || 'Alguém';

  // ---------------- abas ----------------
  $$('#tabs button').forEach(b => b.onclick = () => {
    $$('#tabs button').forEach(x => x.classList.toggle('active', x === b));
    $$('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
    $('#sidebar').classList.remove('closed');
    if (b.dataset.tab === 'chat') scrollChat(true);
  });
  $('#sb-toggle').onclick = () => $('#sidebar').classList.toggle('closed');
  $('#tabs').addEventListener('dblclick', () => window.innerWidth <= 700 && $('#sidebar').classList.toggle('closed'));

  // ---------------- toast / modal ----------------
  let toastT;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600);
  }
  let modalCtx = null;
  function openModal(html, ctx = null) {
    $('#modal-body').innerHTML = html; $('#modal').hidden = false; modalCtx = ctx;
    return $('#modal-body');
  }
  function closeModal() { $('#modal').hidden = true; modalCtx = null; }
  $('#modal').addEventListener('pointerdown', e => { if (e.target.id === 'modal') closeModal(); });
  $('.modal-x').onclick = closeModal;
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

  async function pickImage(file, maxDim) {
    const { data } = await fileToDataURL(file, maxDim);
    const id = uid('a');
    app.dispatch({ type: 'asset.add', id, data });
    return id;
  }
  const assetSrc = id => (id && S().assets[id]) || '';

  // ---------------- CHAT ----------------
  const log = $('#chat-log');
  function scrollChat(force) {
    if (force || log.scrollHeight - log.scrollTop - log.clientHeight < 120) log.scrollTop = log.scrollHeight;
  }
  function msgHTML(m) {
    const time = new Date(m.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    if (m.kind === 'system') return `<div class="msg system">${esc(m.text)}</div>`;
    const secret = m.to ? ' secret' : '';
    const toTxt = m.to ? `<span class="speaker"> → ${m.to.map(c => c === S().gmCid ? 'Mestre' : esc(playerName(c))).join(', ')}</span>` : '';
    const who = m.speaker ? `${esc(m.speaker)} <span class="speaker">(${esc(m.name)})</span>` : esc(m.name);
    if (m.kind === 'emote') return `<div class="msg emote${secret}" style="--c:${esc(m.color)}"><span class="time">${time}</span>${who} ${esc(m.text)}</div>`;
    let body = '';
    if (m.roll) {
      const r = m.roll;
      body = `<div class="roll">${r.label ? `<div><b>${esc(r.label)}</b></div>` : ''}
        <div class="total ${r.crit ? 'crit' : ''} ${r.fumble ? 'fumble' : ''}">${r.total}${r.crit ? ' ✨' : ''}${r.fumble ? ' 💀' : ''}</div>
        <div class="formula">${esc(r.formula)}</div>
        <div class="dice">${esc(describeRoll(r)).replace(/~(\d+)~/g, '<s>$1</s>')}</div></div>`;
    }
    const text = m.text ? `<div>${esc(m.text)}</div>` : '';
    return `<div class="msg${secret}" style="--c:${esc(m.color)}"><span class="time">${time}</span><div class="who">${who}${toTxt}</div>${text}${body}</div>`;
  }
  function renderChat() { log.innerHTML = S().chat.map(msgHTML).join(''); scrollChat(true); }
  function appendChat(m) {
    log.insertAdjacentHTML('beforeend', msgHTML(m));
    while (log.children.length > 300) log.firstChild.remove();
    scrollChat(m.from === me.cid);
    if (m.from !== me.cid && !$('#tab-chat').classList.contains('active')) $('#tabs [data-tab=chat]').classList.add('notify');
  }
  $('#tabs [data-tab=chat]').addEventListener('click', e => e.currentTarget.classList.remove('notify'));

  function post(msg) {
    app.dispatch({ type: 'chat.add', msg: { id: uid('m'), from: me.cid, name: me.gm ? `${me.name} (Mestre)` : me.name, color: me.color, ts: Date.now(), speaker: app.speaker(), ...msg } });
  }
  function roll(formula, { secret = false, label = '', speaker } = {}) {
    try {
      const r = parseAndRoll(formula);
      if (label && !r.label) r.label = label;
      const m = { kind: 'roll', roll: r };
      if (speaker !== undefined) m.speaker = speaker;
      if (secret) m.to = [S().gmCid];
      post(m);
      return r;
    } catch (e) { toast(e.message); return null; }
  }
  app.roll = roll;

  function sendChat(text) {
    text = text.trim();
    if (!text) return;
    let m;
    if ((m = text.match(/^\/(r|roll|rolar)\s+(.+)$/i))) return roll(m[2]);
    if ((m = text.match(/^\/(gr|gmroll|secreto)\s+(.+)$/i))) return roll(m[2], { secret: true });
    if ((m = text.match(/^\/me\s+(.+)$/i))) return post({ kind: 'emote', text: m[1] });
    if ((m = text.match(/^\/(w|sussurro)\s+(\S+)\s+(.+)$/i))) {
      const target = m[2].toLowerCase();
      let cid = null;
      if (['mestre', 'gm'].includes(target)) cid = S().gmCid;
      else for (const [k, p] of Object.entries(S().players)) if ((p.name || '').toLowerCase().startsWith(target)) { cid = k; break; }
      if (!cid) return toast('Jogador não encontrado: ' + m[2]);
      return post({ kind: 'text', text: m[3], to: [cid] });
    }
    if (text.startsWith('/')) return toast('Comando desconhecido. Use /r, /gr, /me ou /w.');
    post({ kind: 'text', text });
  }
  $('#chat-form').onsubmit = e => { e.preventDefault(); sendChat($('#chat-input').value); $('#chat-input').value = ''; };
  $$('.dice-row button').forEach(b => b.onclick = e => roll(b.dataset.dice, { secret: e.shiftKey }));

  // ---------------- FICHAS ----------------
  function renderSheets() {
    const list = Object.values(S().chars).sort((a, b) => a.name.localeCompare(b.name));
    $('#sheet-list').innerHTML = list.length ? list.map(c => `
      <div class="item" data-id="${c.id}">
        ${c.img && assetSrc(c.img) ? `<img src="${assetSrc(c.img)}" class="sheet-portrait" style="width:34px;height:34px">` : '<span class="dot" style="--c:var(--accent2)"></span>'}
        <span class="grow"><b>${esc(c.name)}</b><br><span class="hint">${esc(c.concept || '')} ${c.npc ? '· PdM' : c.owner ? '· ' + esc(playerName(c.owner)) : ''}</span></span>
        <span class="tag">PV ${c.hp}/${c.hpMax}</span>
      </div>`).join('') : '<p class="hint">Nenhuma ficha ainda.</p>';
    $$('#sheet-list .item').forEach(el => el.onclick = () => openSheet(el.dataset.id));
  }
  $('#btn-new-sheet').onclick = () => {
    const c = newChar(me.gm ? null : me.cid);
    if (!me.gm) c.name = me.name;
    app.dispatch({ type: 'char.add', char: c });
    openSheet(c.id);
  };

  function openSheet(id) {
    const c = S().chars[id]; if (!c) return;
    const ed = canEditChar(c), dis = ed ? '' : 'disabled';
    const players = Object.entries(S().players).filter(([k]) => k !== S().gmCid);
    const body = openModal(`
      <div class="row" style="align-items:center">
        <label class="file-btn" style="flex:0;padding:0;border:0;background:none" title="Trocar retrato">
          <img class="sheet-portrait" src="${assetSrc(c.img)}" alt="">${ed ? '<input type="file" accept="image/*" data-f="img">' : ''}
        </label>
        <div style="flex:1">
          <input data-f="name" value="${esc(c.name)}" ${dis} style="font-size:20px;font-weight:700">
          <div class="row"><input data-f="concept" value="${esc(c.concept)}" placeholder="Raça / classe / conceito" ${dis}>
          <label style="flex:0;min-width:70px">Nível <input type="number" data-f="level" value="${c.level}" ${dis}></label></div>
        </div>
      </div>
      <div class="row">
        <label>PV atual <input type="number" data-f="hp" value="${c.hp}" ${dis}></label>
        <label>PV máx. <input type="number" data-f="hpMax" value="${c.hpMax}" ${dis}></label>
        <label>Defesa / CA <input type="number" data-f="ac" value="${c.ac}" ${dis}></label>
        <label>Desloc. <input type="number" data-f="speed" value="${c.speed}" ${dis}></label>
      </div>
      <h3>Atributos <span class="hint">(clique no modificador para rolar)</span></h3>
      <div class="sheet-grid">${Object.entries(c.attrs).map(([k, v]) => `
        <div class="attr"><b>${k}</b><input type="number" data-attr="${k}" value="${v}" ${dis}>
        <button class="mod" data-rollattr="${k}">${fmtMod(mod(v))}</button></div>`).join('')}</div>
      <h3>Ataques e rolagens</h3>
      <div class="rolls-list">${c.rolls.map((r, i) => `
        <div class="row"><input data-rname="${i}" value="${esc(r.name)}" ${dis}><input data-rform="${i}" value="${esc(r.formula)}" ${dis}>
        <button class="small" data-rroll="${i}" style="flex:0">🎲</button>${ed ? `<button class="small danger" data-rdel="${i}" style="flex:0">✕</button>` : ''}</div>`).join('')}
      </div>
      ${ed ? '<button class="small" id="sh-addroll">+ Rolagem</button>' : ''}
      <h3>Perícias e habilidades</h3><textarea data-f="skills" ${dis}>${esc(c.skills)}</textarea>
      <h3>Inventário</h3><textarea data-f="inventory" ${dis}>${esc(c.inventory)}</textarea>
      <h3>Anotações</h3><textarea data-f="notes" ${dis}>${esc(c.notes)}</textarea>
      ${me.gm ? `<h3>Mestre</h3><div class="row">
        <label>Dono <select data-f="owner"><option value="">— ninguém —</option>${players.map(([k, p]) => `<option value="${k}" ${c.owner === k ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label class="inline" style="flex:0"><input type="checkbox" data-f="npc" ${c.npc ? 'checked' : ''}> PdM secreto</label></div>` : ''}
      <div class="row" style="margin-top:14px">
        ${me.gm ? '<button id="sh-token" class="primary">Colocar token na cena</button>' : ''}
        ${ed ? '<button id="sh-del" class="danger">Excluir ficha</button>' : ''}
      </div>`, { kind: 'sheet', id });

    const upd = patch => app.dispatch({ type: 'char.update', id, patch });
    body.querySelectorAll('[data-f]').forEach(inp => inp.addEventListener('change', async () => {
      const f = inp.dataset.f;
      if (f === 'img') { const a = await pickImage(inp.files[0], 400); upd({ img: a }); openSheet(id); return; }
      let v = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? Number(inp.value) : inp.value;
      if (f === 'owner') v = v || null;
      upd({ [f]: v });
    }));
    body.querySelectorAll('[data-attr]').forEach(inp => inp.addEventListener('change', () => {
      upd({ attrs: { [inp.dataset.attr]: Number(inp.value) } });
      inp.parentElement.querySelector('.mod').textContent = fmtMod(mod(inp.value));
    }));
    body.querySelectorAll('[data-rollattr]').forEach(b => b.onclick = e => {
      const k = b.dataset.rollattr, m = mod(S().chars[id].attrs[k]);
      roll(`1d20${m >= 0 ? '+' : ''}${m}`, { label: `Teste de ${k}`, speaker: S().chars[id].name, secret: e.shiftKey });
    });
    const saveRolls = () => {
      const rolls = S().chars[id].rolls.map((r, i) => ({
        name: body.querySelector(`[data-rname="${i}"]`)?.value ?? r.name,
        formula: body.querySelector(`[data-rform="${i}"]`)?.value ?? r.formula,
      }));
      upd({ rolls });
    };
    body.querySelectorAll('[data-rname],[data-rform]').forEach(i => i.addEventListener('change', saveRolls));
    body.querySelectorAll('[data-rroll]').forEach(b => b.onclick = e => {
      const r = S().chars[id].rolls[b.dataset.rroll];
      roll(r.formula, { label: r.name, speaker: S().chars[id].name, secret: e.shiftKey });
    });
    body.querySelectorAll('[data-rdel]').forEach(b => b.onclick = () => {
      const rolls = S().chars[id].rolls.filter((_, i) => i !== +b.dataset.rdel); upd({ rolls }); openSheet(id);
    });
    const add = $('#sh-addroll', body);
    if (add) add.onclick = () => { upd({ rolls: [...S().chars[id].rolls, { name: 'Nova', formula: '1d20' }] }); openSheet(id); };
    const del = $('#sh-del', body);
    if (del) del.onclick = () => { if (confirm('Excluir esta ficha?')) { app.dispatch({ type: 'char.remove', id }); closeModal(); } };
    const tk = $('#sh-token', body);
    if (tk) tk.onclick = () => {
      const ch = S().chars[id];
      addToken({ name: ch.name, charId: id, owners: ch.owner ? [ch.owner] : [], color: ch.owner ? (S().players[ch.owner]?.color || '#3fa7a0') : '#b33a3a', vision: !!ch.owner });
      closeModal();
    };
  }

  // ---------------- TOKENS ----------------
  function addToken(extra = {}) {
    const sc = S().scenes[app.sid()], g = sc.grid.size;
    const c = app.board.worldCenter();
    const size = extra.size || 1;
    const x = Math.round((c.x - size * g / 2 - sc.grid.ox) / g) * g + sc.grid.ox;
    const y = Math.round((c.y - size * g / 2 - sc.grid.oy) / g) * g + sc.grid.oy;
    const t = { id: uid('tk'), name: 'Token', x, y, size, color: '#b33a3a', img: null, hp: 10, hpMax: 10, owners: [], hidden: false, vision: false, sight: 0, light: 0, conds: [], z: Date.now(), ...extra };
    app.dispatch({ type: 'token.add', sid: app.sid(), token: t });
    app.board.sel.clear(); app.board.sel.add(t.id); app.onSel();
    return t;
  }
  app.addToken = addToken;

  function tokenView(t) {
    const ch = t.charId ? S().chars[t.charId] : null;
    return { name: t.name || ch?.name || '', hp: ch ? ch.hp : t.hp, hpMax: ch ? ch.hpMax : t.hpMax, ch };
  }

  function setTokenHp(t, hp) {
    const v = tokenView(t);
    if (v.ch && (me.gm || v.ch.owner === me.cid)) app.dispatch({ type: 'char.update', id: v.ch.id, patch: { hp } });
    else app.dispatch({ type: 'token.update', sid: app.sid(), id: t.id, patch: { hp } });
  }

  function renderTokenPanel() {
    const panel = $('#token-panel');
    const sc = S().scenes[app.sid()];
    const ids = [...app.board.sel].filter(id => sc.tokens[id]);
    if (!ids.length) { panel.hidden = true; return; }
    panel.hidden = false;
    if (ids.length > 1) {
      panel.innerHTML = `<span class="tp-name">${ids.length} tokens selecionados</span>
        ${me.gm ? '<button class="small" data-a="hideall">👁️ Ocultar/mostrar</button><button class="small" data-a="initall">⚔️ Iniciativa</button><button class="small danger" data-a="delall">🗑️</button>' : ''}`;
    } else {
      const t = sc.tokens[ids[0]], v = tokenView(t), ctl = me.gm || ownsToken(t, me.cid);
      panel.innerHTML = `
        <span class="tp-name">${esc(v.name)}</span>
        ${ctl && v.hpMax > 0 ? `<button class="small" data-a="hp-">−</button><input class="num" type="number" data-a="hp" value="${v.hp}"><span class="hint">/ ${v.hpMax}</span><button class="small" data-a="hp+">+</button>` : ''}
        ${ctl ? '<button class="small" data-a="conds" title="Condições">🏷️</button>' : ''}
        ${v.ch && (me.gm || !v.ch.npc) ? '<button class="small" data-a="sheet" title="Ficha">📜</button>' : ''}
        ${ctl ? '<button class="small" data-a="init" title="Rolar iniciativa">⚔️</button>' : ''}
        ${me.gm ? `<button class="small" data-a="hide" title="Ocultar dos jogadores">${t.hidden ? '🙈' : '👁️'}</button>
          <button class="small" data-a="front" title="Trazer para frente">⬆️</button>
          <button class="small" data-a="edit" title="Editar">✏️</button>
          <button class="small danger" data-a="del" title="Apagar">🗑️</button>` : ''}`;
      const hpIn = $('[data-a=hp]', panel);
      if (hpIn) hpIn.onchange = () => {
        // aceita "-5" ou "+3" como dano/cura relativos
        const raw = hpIn.value.trim();
        setTokenHp(t, Number(raw));
      };
    }
    panel.querySelectorAll('button[data-a]').forEach(b => b.onclick = () => tokenAction(b.dataset.a, ids));
  }

  function tokenAction(a, ids) {
    const sid = app.sid(), sc = S().scenes[sid], t = sc.tokens[ids[0]];
    switch (a) {
      case 'hp-': case 'hp+': { const v = tokenView(t); setTokenHp(t, v.hp + (a === 'hp+' ? 1 : -1)); break; }
      case 'conds': openConds(t.id); break;
      case 'sheet': openSheet(t.charId); break;
      case 'init': rollInit(t); break;
      case 'hide': app.dispatch({ type: 'token.update', sid, id: t.id, patch: { hidden: !t.hidden } }); break;
      case 'front': app.dispatch({ type: 'token.update', sid, id: t.id, patch: { z: Date.now() } }); break;
      case 'edit': openTokenEdit(t.id); break;
      case 'del': app.dispatch({ type: 'token.remove', sid, id: t.id }); app.board.clearSel(); break;
      case 'hideall': { const h = !sc.tokens[ids[0]].hidden; ids.forEach(id => app.dispatch({ type: 'token.update', sid, id, patch: { hidden: h } })); break; }
      case 'initall': ids.forEach(id => addInitEntry(sc.tokens[id])); break;
      case 'delall': ids.forEach(id => app.dispatch({ type: 'token.remove', sid, id })); app.board.clearSel(); break;
    }
    renderTokenPanel();
  }

  function openConds(id) {
    const sid = app.sid(), t = S().scenes[sid].tokens[id];
    const body = openModal(`<h3>Condições — ${esc(tokenView(t).name)}</h3><div class="cond-grid">${CONDITIONS.map(([k, ic, n]) =>
      `<label><input type="checkbox" value="${k}" ${(t.conds || []).includes(k) ? 'checked' : ''}> ${ic} ${n}</label>`).join('')}</div>`);
    body.querySelectorAll('input').forEach(i => i.onchange = () => {
      const conds = $$('input:checked', body).map(x => x.value);
      app.dispatch({ type: 'token.update', sid, id, patch: { conds } });
    });
  }

  function openTokenEdit(id) {
    const sid = app.sid(), t = S().scenes[sid].tokens[id];
    const players = Object.entries(S().players).filter(([k]) => k !== S().gmCid);
    const chars = Object.values(S().chars);
    const u = S().scenes[sid].grid.unitName || '';
    const body = openModal(`
      <h3>Editar token</h3>
      <div class="row"><label>Nome <input data-k="name" value="${esc(t.name)}"></label><label style="flex:0">Cor <input type="color" data-k="color" value="${esc(t.color)}"></label></div>
      <div class="row">
        <label>Tamanho (quadrados) <input type="number" step="0.5" min="0.5" data-k="size" value="${t.size}"></label>
        <label>PV <input type="number" data-k="hp" value="${t.hp}"></label><label>PV máx. <input type="number" data-k="hpMax" value="${t.hpMax}"></label>
      </div>
      <div class="row">
        <label class="file-btn">🖼️ Imagem<input type="file" accept="image/*" data-k="img"></label>
        ${t.img ? '<button class="small" data-x="noimg">Remover imagem</button>' : ''}
      </div>
      <label>Ficha vinculada (PV, nome e imagem vêm da ficha)
        <select data-k="charId"><option value="">— nenhuma —</option>${chars.map(c => `<option value="${c.id}" ${t.charId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <h3>Donos (quem pode mover)</h3>
      <div class="cond-grid">
        <label><input type="checkbox" data-owner="all" ${t.owners === 'all' ? 'checked' : ''}> Todos</label>
        ${players.map(([k, p]) => `<label><input type="checkbox" data-owner="${k}" ${Array.isArray(t.owners) && t.owners.includes(k) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('')}
      </div>
      <h3>Visão e luz</h3>
      <label class="inline"><input type="checkbox" data-k="vision" ${t.vision !== false ? 'checked' : ''}> Este token dá visão ao dono</label>
      <div class="row">
        <label>Visão no escuro (${esc(u)}) <input type="number" min="0" step="0.5" data-k="sight" value="${t.sight || 0}"></label>
        <label>Emite luz (${esc(u)}) <input type="number" min="0" step="0.5" data-k="light" value="${t.light || 0}"></label>
        <label style="flex:0">Cor <input type="color" data-k="lightColor" value="${esc(t.lightColor || '#ffc874')}"></label>
      </div>
      <h3>Exibição</h3>
      <label class="inline"><input type="checkbox" data-k="showName" ${t.showName ? 'checked' : ''}> Nome sempre visível</label>
      <label class="inline"><input type="checkbox" data-k="showHp" ${t.showHp ? 'checked' : ''}> Barra de PV visível para todos</label>`);
    const upd = patch => app.dispatch({ type: 'token.update', sid, id, patch });
    body.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('change', async () => {
      const k = inp.dataset.k;
      if (k === 'img') { upd({ img: await pickImage(inp.files[0], 512) }); openTokenEdit(id); return; }
      let v = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? Number(inp.value) : inp.value;
      if (k === 'charId') v = v || null;
      upd({ [k]: v });
    }));
    body.querySelectorAll('[data-owner]').forEach(inp => inp.onchange = () => {
      if (inp.dataset.owner === 'all') return upd({ owners: inp.checked ? 'all' : [] });
      const owners = $$('[data-owner]:checked', body).map(x => x.dataset.owner).filter(x => x !== 'all');
      $('[data-owner=all]', body).checked = false;
      upd({ owners });
    });
    const ni = $('[data-x=noimg]', body);
    if (ni) ni.onclick = () => { upd({ img: null }); openTokenEdit(id); };
  }
  app.openToken = id => {
    const t = S().scenes[app.sid()].tokens[id]; if (!t) return;
    if (me.gm) return openTokenEdit(id);
    if (t.charId && S().chars[t.charId]) return openSheet(t.charId);
  };

  // ---------------- INICIATIVA ----------------
  const initSorted = () => [...S().initiative.list].sort((a, b) => (b.value ?? -99) - (a.value ?? -99));
  function initDexMod(t) { const ch = t.charId && S().chars[t.charId]; return ch ? mod(ch.attrs.DES) : 0; }
  function addInitEntry(t, value = null) {
    const v = tokenView(t);
    app.dispatch({ type: 'init.upsert', entry: { tokenId: t.id, sid: app.sid(), name: v.name, value } });
  }
  function rollInit(t) {
    const m = initDexMod(t);
    const r = roll(`1d20${m >= 0 ? '+' : ''}${m}`, { label: 'Iniciativa', speaker: tokenView(t).name, secret: me.gm && t.hidden });
    if (r) addInitEntry(t, r.total);
    $('#tabs [data-tab=init]').click();
  }
  function setInit(patch) { app.dispatch({ type: 'init.set', init: { ...S().initiative, ...patch } }); }
  function renderInit() {
    const I = S().initiative, L = initSorted();
    $('#init-round').textContent = L.length ? `Rodada ${I.round}` : '';
    const cur = L[I.turn] && L[I.turn].tokenId;
    $('#init-list').innerHTML = L.length ? L.map(e => {
      const sc = S().scenes[e.sid], t = sc && sc.tokens[e.tokenId];
      if (t && t.hidden && !me.gm) return '';
      const editable = me.gm || (t && ownsToken(t, me.cid));
      return `<div class="item ${e.tokenId === cur ? 'current' : ''}" data-id="${e.tokenId}">
        <span class="dot" style="--c:${esc(t ? t.color : '#888')}"></span>
        <span class="grow">${esc(t ? tokenView(t).name : e.name)}</span>
        <input class="num" type="number" value="${e.value ?? ''}" ${editable ? '' : 'disabled'} placeholder="—">
        ${me.gm ? '<button class="small danger" data-del>✕</button>' : ''}</div>`;
    }).join('') : '<p class="hint">Sem combate em andamento.</p>';
    $$('#init-list .item').forEach(el => {
      const id = el.dataset.id;
      el.querySelector('input').onchange = ev => {
        const e = S().initiative.list.find(x => x.tokenId === id);
        app.dispatch({ type: 'init.upsert', entry: { ...e, value: ev.target.value === '' ? null : Number(ev.target.value) } });
      };
      const d = el.querySelector('[data-del]');
      if (d) d.onclick = () => setInit({ list: S().initiative.list.filter(x => x.tokenId !== id) });
      el.querySelector('.grow').onclick = () => {
        const e = S().initiative.list.find(x => x.tokenId === id);
        const t = e && S().scenes[e.sid]?.tokens[id];
        if (t && e.sid === app.sid()) { const g = S().scenes[e.sid].grid.size * (t.size || 1) / 2; app.board.panTo(t.x + g, t.y + g); app.board.sel.clear(); app.board.sel.add(id); app.onSel(); }
      };
    });
  }
  $('#init-next').onclick = () => {
    const I = S().initiative, n = I.list.length; if (!n) return;
    let turn = I.turn + 1, round = I.round;
    if (turn >= n) { turn = 0; round++; post({ kind: 'system', text: `⚔️ Rodada ${round}` }); }
    setInit({ turn, round });
    const e = initSorted()[turn];
    if (e) post({ kind: 'system', text: `▶ Vez de ${e.name}` });
  };
  $('#init-prev').onclick = () => {
    const I = S().initiative, n = I.list.length; if (!n) return;
    let turn = I.turn - 1, round = I.round;
    if (turn < 0) { turn = n - 1; round = Math.max(1, round - 1); }
    setInit({ turn, round });
  };
  $('#init-add-sel').onclick = () => {
    const sc = S().scenes[app.sid()];
    [...app.board.sel].forEach(id => sc.tokens[id] && addInitEntry(sc.tokens[id]));
  };
  $('#init-roll-all').onclick = () => {
    const list = S().initiative.list.map(e => {
      if (e.value !== null && e.value !== undefined) return e;
      const t = S().scenes[e.sid]?.tokens[e.tokenId];
      const m = t ? initDexMod(t) : 0;
      const r = parseAndRoll(`1d20${m >= 0 ? '+' : ''}${m}`);
      return { ...e, value: r.total };
    });
    setInit({ list });
    post({ kind: 'system', text: '🎲 Iniciativa rolada: ' + [...list].sort((a, b) => b.value - a.value).map(e => `${e.name} ${e.value}`).join(' · ') });
  };
  $('#init-clear').onclick = () => { if (confirm('Encerrar o combate e limpar a iniciativa?')) setInit({ list: [], turn: 0, round: 1 }); };

  // ---------------- DIÁRIO ----------------
  function renderJournal() {
    const list = Object.values(S().journal).sort((a, b) => a.title.localeCompare(b.title));
    $('#journal-list').innerHTML = list.length ? list.map(e => `
      <div class="item" data-id="${e.id}"><span class="grow">📄 ${esc(e.title)}</span>
      ${me.gm ? `<span class="tag">${e.shared === 'all' ? 'visível' : 'só Mestre'}</span>` : ''}</div>`).join('') : '<p class="hint">Nenhuma página no diário.</p>';
    $$('#journal-list .item').forEach(el => el.onclick = () => openJournal(el.dataset.id));
  }
  $('#btn-new-journal').onclick = () => {
    const e = { id: uid('j'), title: 'Nova página', text: '', img: null, shared: null };
    app.dispatch({ type: 'journal.add', entry: e });
    openJournal(e.id);
  };
  function openJournal(id) {
    const e = S().journal[id]; if (!e) return;
    if (!me.gm) {
      openModal(`<h2>${esc(e.title)}</h2>${e.img ? `<img src="${assetSrc(e.img)}" style="max-width:100%;border-radius:8px">` : ''}<div class="journal-body">${esc(e.text)}</div>`, { kind: 'journal', id });
      return;
    }
    const body = openModal(`
      <input data-k="title" value="${esc(e.title)}" style="font-size:20px;font-weight:700">
      <div class="row">
        <label class="file-btn">🖼️ Imagem<input type="file" accept="image/*" data-k="img"></label>
        ${e.img ? '<button class="small" data-x="noimg">Remover imagem</button>' : ''}
        <label class="inline"><input type="checkbox" data-k="shared" ${e.shared === 'all' ? 'checked' : ''}> Visível para os jogadores</label>
      </div>
      ${e.img ? `<img src="${assetSrc(e.img)}" style="max-width:100%;border-radius:8px">` : ''}
      <textarea data-k="text" style="min-height:220px" placeholder="Texto da página…">${esc(e.text)}</textarea>
      <div class="row"><button class="primary" data-x="show">📢 Mostrar para todos agora</button><button class="danger" data-x="del">Excluir</button></div>`, { kind: 'journal', id });
    const upd = patch => app.dispatch({ type: 'journal.update', id, patch });
    body.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('change', async () => {
      const k = inp.dataset.k;
      if (k === 'img') { upd({ img: await pickImage(inp.files[0], 1600) }); openJournal(id); return; }
      if (k === 'shared') return upd({ shared: inp.checked ? 'all' : null });
      upd({ [k]: inp.value });
    }));
    body.querySelector('[data-x=show]').onclick = () => {
      upd({ shared: 'all', text: $('[data-k=text]', body).value, title: $('[data-k=title]', body).value });
      const fx = { kind: 'handout', id };
      app.fx(fx); showHandout(id); closeModal();
    };
    body.querySelector('[data-x=del]').onclick = () => { if (confirm('Excluir página?')) { app.dispatch({ type: 'journal.remove', id }); closeModal(); } };
    const ni = $('[data-x=noimg]', body);
    if (ni) ni.onclick = () => { upd({ img: null }); openJournal(id); };
  }
  function showHandout(id) {
    const e = S().journal[id]; if (!e) return;
    const h = $('#handout');
    h.innerHTML = `<div class="ho"><h2>${esc(e.title)}</h2>${e.img ? `<img src="${assetSrc(e.img)}">` : ''}<div class="journal-body">${esc(e.text)}</div></div>`;
    h.hidden = false;
    h.onclick = () => { h.hidden = true; };
  }

  // ---------------- CENAS (Mestre) ----------------
  function renderScenes() {
    if (!me.gm) return;
    const list = Object.values(S().scenes);
    $('#scene-list').innerHTML = list.map(sc => `
      <div class="item ${sc.id === S().activeScene ? 'active-scene' : ''} ${sc.id === app.sid() ? 'current' : ''}" data-id="${sc.id}">
        <span class="grow">${sc.id === S().activeScene ? '▶ ' : ''}${esc(sc.name)}</span>
        <span class="acts">
          <button data-a="view" title="Editar/ver só para mim">👁️</button>
          <button data-a="act" title="Levar os jogadores para esta cena">📢</button>
          <button data-a="dup" title="Duplicar">⧉</button>
          <button data-a="del" class="danger" title="Excluir">🗑️</button>
        </span></div>`).join('');
    $$('#scene-list .item').forEach(el => el.querySelectorAll('button').forEach(b => b.onclick = () => {
      const sid = el.dataset.id;
      if (b.dataset.a === 'view') app.viewScene(sid);
      if (b.dataset.a === 'act') { app.dispatch({ type: 'scene.activate', sid }); app.viewScene(sid); }
      if (b.dataset.a === 'dup') {
        const copy = JSON.parse(JSON.stringify(S().scenes[sid])); copy.id = uid('sc'); copy.name += ' (cópia)';
        app.dispatch({ type: 'scene.add', scene: copy });
      }
      if (b.dataset.a === 'del') {
        if (Object.keys(S().scenes).length < 2) return toast('A campanha precisa de pelo menos uma cena.');
        if (confirm('Excluir a cena "' + S().scenes[sid].name + '"?')) { app.dispatch({ type: 'scene.remove', sid }); app.viewScene(S().activeScene); }
      }
    }));
    renderSceneConfig();
  }
  $('#sc-new').onclick = () => {
    const sc = newScene('Cena ' + (Object.keys(S().scenes).length + 1));
    app.dispatch({ type: 'scene.add', scene: sc });
    app.viewScene(sc.id);
  };

  function renderSceneConfig() {
    const sid = app.sid(), sc = S().scenes[sid]; if (!sc) return;
    const gr = sc.grid;
    const box = $('#scene-config');
    // não redesenhar enquanto o usuário digita
    if (box.contains(document.activeElement) && box.dataset.sid === sid) return;
    box.dataset.sid = sid;
    box.innerHTML = `<div class="scene-cfg">
      <h3>Cena: ${esc(sc.name)}</h3>
      <label>Nome <input data-s="name" value="${esc(sc.name)}"></label>
      <div class="row">
        <label class="file-btn">🖼️ Imagem do mapa<input type="file" accept="image/*" data-s="bg"></label>
        ${sc.bg ? '<button class="small" data-x="nobg">Remover</button>' : ''}
      </div>
      <div class="row"><label>Largura <input type="number" data-s="w" value="${sc.w}"></label><label>Altura <input type="number" data-s="h" value="${sc.h}"></label></div>
      <h3>Grade</h3>
      <label class="inline"><input type="checkbox" data-g="show" ${gr.show ? 'checked' : ''}> Mostrar grade</label>
      <div class="row"><label>Quadrado (px) <input type="number" min="10" data-g="size" value="${gr.size}"></label>
        <label>Desloc. X <input type="number" data-g="ox" value="${gr.ox}"></label><label>Desloc. Y <input type="number" data-g="oy" value="${gr.oy}"></label></div>
      <div class="row"><label>Cada quadrado vale <input type="number" step="0.5" min="0.1" data-g="unit" value="${gr.unit}"></label>
        <label>Unidade <input data-g="unitName" maxlength="6" value="${esc(gr.unitName)}"></label></div>
      <div class="row"><label>Diagonais <select data-g="diag">
          <option value="simple" ${gr.diag === 'simple' ? 'selected' : ''}>Contam 1 (simples)</option>
          <option value="alt" ${gr.diag === 'alt' ? 'selected' : ''}>Alternam 1-2-1</option>
          <option value="euclid" ${gr.diag === 'euclid' ? 'selected' : ''}>Distância real</option></select></label>
        <label style="flex:0">Cor <input type="color" data-g="color" value="${esc(gr.color)}"></label>
        <label>Opacidade <input type="range" min="0" max="1" step="0.05" data-g="alpha" value="${gr.alpha ?? 0.28}"></label></div>
      <h3>Visão dinâmica</h3>
      <label class="inline"><input type="checkbox" data-s="vision" ${sc.vision ? 'checked' : ''}> Ativar (paredes bloqueiam a visão dos jogadores)</label>
      <label class="inline"><input type="checkbox" data-s="globalLight" ${sc.globalLight ? 'checked' : ''}> Luz do dia (tudo iluminado)</label>
      <label>Escuridão do ambiente <input type="range" min="0" max="1" step="0.05" data-s="darkness" value="${sc.darkness ?? 0.85}"></label>
      <p class="hint">Use 🧱 para paredes, 🚪 para portas e 💡 para luzes. Para enxergar no escuro, o token precisa ter visão no escuro ou estar perto de uma luz.</p>
      <button class="small danger" data-x="clearwalls">Apagar todas as paredes</button>
      <h3>Névoa de guerra</h3>
      <label class="inline"><input type="checkbox" data-f="enabled" ${sc.fog.enabled ? 'checked' : ''}> Ativar névoa manual</label>
      <div class="row"><button class="small" data-x="fogcover">🌑 Cobrir tudo</button><button class="small" data-x="fogreveal">☀️ Revelar tudo</button></div>
      <h3>Novo token</h3>
      <div class="row"><input id="tk-name" placeholder="Nome do token"><input id="tk-color" type="color" value="#b33a3a" style="flex:0"></div>
      <div class="row"><label>Tamanho <input id="tk-size" type="number" value="1" min="0.5" step="0.5"></label><label>PV <input id="tk-hp" type="number" value="10" min="0"></label></div>
      <div class="row"><label class="file-btn">🖼️ Imagem<input type="file" id="tk-img" accept="image/*"></label><span id="tk-img-name" class="hint"></span></div>
      <button id="tk-add" class="primary">Adicionar no centro da vista</button>
      <h3>Limpeza</h3>
      <div class="row"><button class="small danger" data-x="cleardraw">Apagar desenhos</button><button class="small danger" data-x="cleartpl">Apagar áreas</button></div>
    </div>`;
    const upd = patch => app.dispatch({ type: 'scene.update', sid, patch });
    box.querySelectorAll('[data-s]').forEach(inp => inp.addEventListener('change', async () => {
      const k = inp.dataset.s;
      if (k === 'bg') {
        const file = inp.files[0]; if (!file) return;
        toast('Carregando mapa…');
        const { data, w, h } = await fileToDataURL(file, 4096, 0.82);
        const id = uid('a');
        app.dispatch({ type: 'asset.add', id, data });
        upd({ bg: id, w, h, bgW: w, bgH: h });
        app.board.centerView(); renderSceneConfig(); return;
      }
      const v = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' || inp.type === 'range') ? Number(inp.value) : inp.value;
      upd({ [k]: v });
      if (k === 'name') renderScenes();
    }));
    box.querySelectorAll('[data-g]').forEach(inp => inp.addEventListener(inp.type === 'range' ? 'input' : 'change', () => {
      const v = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' || inp.type === 'range') ? Number(inp.value) : inp.value;
      upd({ grid: { [inp.dataset.g]: v } });
    }));
    box.querySelectorAll('[data-f]').forEach(inp => inp.onchange = () => upd({ fog: { enabled: inp.checked } }));
    const X = (k, fn) => { const b = $(`[data-x=${k}]`, box); if (b) b.onclick = fn; };
    X('nobg', () => { upd({ bg: null }); renderSceneConfig(); });
    X('clearwalls', () => confirm('Apagar todas as paredes e portas desta cena?') && app.dispatch({ type: 'walls.clear', sid }));
    X('fogcover', () => app.dispatch({ type: 'fog.reset', sid, base: 'hidden' }));
    X('fogreveal', () => app.dispatch({ type: 'fog.reset', sid, base: 'shown' }));
    X('cleardraw', () => app.dispatch({ type: 'draw.clear', sid }));
    X('cleartpl', () => Object.keys(S().scenes[sid].templates).forEach(id => app.dispatch({ type: 'tpl.remove', sid, id })));
    let tkImg = null;
    $('#tk-img', box).onchange = async e => { tkImg = await pickImage(e.target.files[0], 512); $('#tk-img-name', box).textContent = '✔ imagem pronta'; };
    $('#tk-add', box).onclick = () => {
      const hp = Number($('#tk-hp', box).value) || 0;
      addToken({ name: $('#tk-name', box).value || 'Token', color: $('#tk-color', box).value, size: Number($('#tk-size', box).value) || 1, hp, hpMax: hp, img: tkImg });
      tkImg = null; $('#tk-img-name', box).textContent = '';
    };
  }

  // ---------------- JOGADORES ----------------
  function renderPlayers() {
    const online = new Set(app.online());
    const list = Object.entries(S().players);
    $('#player-list').innerHTML = list.map(([cid, p]) => `
      <div class="item">${p.image ? `<img src="${esc(p.image)}" alt="" style="width:26px;height:26px;border-radius:50%;object-fit:cover;outline:2px solid ${esc(p.color)}">` : `<span class="dot" style="--c:${esc(p.color)}"></span>`}
      <span class="grow">${esc(p.name)} ${cid === S().gmCid ? '<span class="tag">Mestre</span>' : ''} ${cid === me.cid ? '<span class="tag">você</span>' : ''}</span>
      <span class="tag" style="color:${online.has(cid) ? 'var(--ok)' : 'var(--muted)'}">${online.has(cid) ? 'online' : 'offline'}</span></div>`).join('');
  }

  // ---------------- CONFIG ----------------
  $('#cf-name').value = me.name; $('#cf-color').value = me.color;
  $('#cf-save-me').onclick = () => {
    me.name = $('#cf-name').value.trim() || me.name; me.color = $('#cf-color').value;
    lsSet('ml.name', me.name); lsSet('ml.color', me.color);
    app.dispatch({ type: 'player.update', cid: me.cid, patch: { name: me.name, color: me.color } });
    toast('Salvo.');
  };
  $('#cf-clear-draw').onclick = () => app.dispatch({ type: 'draw.clear', sid: app.sid(), author: me.cid });
  $('#cf-camp-name').onchange = e => app.dispatch({ type: 'campaign.update', patch: { name: e.target.value } });
  $('#cf-export').onclick = () => {
    const blob = new Blob([JSON.stringify(S())], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (S().name || 'campanha').replace(/[^\w\-]+/g, '_') + '.mesalivre.json';
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('#cf-import').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const st = JSON.parse(await f.text());
      if (!st.scenes || !st.activeScene) throw new Error('Arquivo não é uma campanha da Mesa Livre.');
      if (!confirm('Substituir a campanha atual pela importada?')) return;
      st.gmCid = me.cid; st.players = { ...st.players, ...S().players };
      app.dispatch({ type: 'state.replace', state: st });
      toast('Campanha importada.');
    } catch (err) { toast(err.message); }
    e.target.value = '';
  };
  $('#cf-clear-chat').onclick = () => confirm('Apagar todo o histórico do chat?') && app.dispatch({ type: 'chat.clear' });
  $('#cf-new').onclick = () => {
    if (!confirm('Apagar a campanha atual e começar do zero? Exporte antes se quiser guardar.')) return;
    const st = newCampaign(); st.gmCid = me.cid; st.players = S().players;
    app.dispatch({ type: 'state.replace', state: st });
  };
  try {
    const t = JSON.parse(localStorage.getItem('ml.turn') || 'null') || {};
    $('#cf-turn-url').value = t.url || ''; $('#cf-turn-user').value = t.user || ''; $('#cf-turn-pass').value = t.pass || '';
  } catch {}
  $('#cf-save-turn').onclick = () => {
    lsSet('ml.turn', { url: $('#cf-turn-url').value.trim(), user: $('#cf-turn-user').value.trim(), pass: $('#cf-turn-pass').value });
    toast('Salvo. Vale para as próximas conexões; recarregue a página para aplicar agora.');
  };
  $('#cf-leave').onclick = () => { if (confirm('Sair da sala?')) location.href = location.pathname; };

  // ---------------- atualização geral ----------------
  function refresh(kind) {
    const all = !kind;
    if (all || kind === 'chat') renderChat();
    if (all || kind === 'chars') { renderSheets(); renderTokenPanel(); renderInit(); refreshModal('sheet'); }
    if (all || kind === 'journal') { renderJournal(); refreshModal('journal'); }
    if (all || kind === 'init') renderInit();
    if (all || kind === 'scenes') { renderScenes(); updateSceneLabel(); }
    if (all || kind === 'tokens') { renderTokenPanel(); renderInit(); }
    if (all || kind === 'players') { renderPlayers(); }
    if (all) { $('#cf-camp-name').value = S().name || ''; }
  }
  // atualiza o modal aberto quando outra pessoa edita (sem atrapalhar quem está digitando)
  function refreshModal(kind) {
    if (!modalCtx || modalCtx.kind !== kind) return;
    if ($('#modal').contains(document.activeElement) && document.activeElement !== document.body) return;
    if (kind === 'sheet') { S().chars[modalCtx.id] ? openSheet(modalCtx.id) : closeModal(); }
    if (kind === 'journal') { S().journal[modalCtx.id] ? openJournal(modalCtx.id) : closeModal(); }
  }
  function updateSceneLabel() {
    const sc = S().scenes[app.sid()];
    $('#scene-label').textContent = sc ? '🗺️ ' + sc.name + (me.gm && app.sid() !== S().activeScene ? ' (só você)' : '') : '';
  }

  return { refresh, appendChat, toast, showHandout, renderTokenPanel, closeModal, updateSceneLabel };
}
