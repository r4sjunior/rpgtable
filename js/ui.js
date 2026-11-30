// Interface: painel lateral, chat, fichas, diário, iniciativa, cenas e modais.
import { parseAndRoll, describeRoll } from './dice.js';
import { uid, newChar, newScene, newCampaign, ownsToken, CONDITIONS } from './state.js';
import { fileToDataURL, lsGet, lsSet } from './store.js';
import { attackCardHTML } from './combat.js';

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
  app.openModal = openModal; app.closeModal = closeModal;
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

  // ---------------- CHAT (canais, respostas, reações, edição, imagens, menções) ----------------
  const log = $('#chat-log');
  let curCh = 'mesa', replyTo = null;
  const unread = {};
  const typers = new Map();
  const REACTS = ['👍', '❤️', '😂', '😮', '😢', '🎉', '🔥', '🎲', '⚔️', '💀'];
  const msgCh = m => m.ch || 'mesa';
  const inView = m => (curCh === 'dm' ? !!m.to : msgCh(m) === curCh);
  const firstName = n => String(n || '').split(/\s+/)[0].toLowerCase();
  function scrollChat(force) {
    if (force || log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight;
  }
  function mentionsMe(m) {
    if (!m.text || m.from === me.cid) return false;
    const t = m.text.toLowerCase();
    return t.includes('@todos') || t.includes('@everyone') || t.includes('@' + firstName(me.name)) || (me.gm && t.includes('@mestre'));
  }
  function md(text) {
    let s = esc(text);
    const keep = [];
    const hold = h => { keep.push(h); return `\u0000${keep.length - 1}\u0000`; };
    s = s.replace(/```([\s\S]+?)```/g, (_, c) => hold(`<pre>${c.replace(/^\n/, '')}</pre>`));
    s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
    s = s.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g, u => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
    s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
      .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~(.+?)~~/g, '<s>$1</s>')
      .replace(/\|\|(.+?)\|\|/g, '<span class="spoiler" title="Spoiler: clique para ver">$1</span>');
    const names = Object.values(S().players).map(p => firstName(p.name)).filter(Boolean);
    s = s.replace(/@([\wÀ-ÿ]+)/g, (m0, n) => {
      const l = n.toLowerCase();
      if (!['todos', 'everyone', 'mestre'].includes(l) && !names.includes(l)) return m0;
      const mine = l === firstName(me.name) || l === 'todos' || l === 'everyone' || (me.gm && l === 'mestre');
      return `<span class="mention ${mine ? 'me' : ''}">@${n}</span>`;
    });
    return s.replace(/\n/g, '<br>').replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]);
  }
  function rollHTML(r) {
    return `<div class="roll">${r.label ? `<div><b>${esc(r.label)}</b></div>` : ''}
      <div class="total ${r.crit ? 'crit' : ''} ${r.fumble ? 'fumble' : ''}">${r.total}${r.crit ? ' ✨' : ''}${r.fumble ? ' 💀' : ''}</div>
      <div class="formula">${esc(r.formula)}</div>
      <div class="dice">${esc(describeRoll(r)).replace(/~(\d+)~/g, '<s>$1</s>')}</div></div>`;
  }
  function prevInView(m) {
    const L = S().chat; let i = L.indexOf(m);
    while (--i >= 0) if (inView(L[i])) return L[i];
    return null;
  }
  function msgHTML(m, prev) {
    const time = new Date(m.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    if (m.kind === 'system') return `<div class="msg system" data-id="${m.id}">${esc(m.text)}</div>`;
    const p = S().players[m.from] || {};
    const color = p.color || m.color;
    const secret = m.to ? ' secret' : '';
    const cont = prev && prev.from === m.from && prev.kind === 'text' && m.kind === 'text' && !m.reply && m.ts - prev.ts < 300000
      && (prev.speaker || '') === (m.speaker || '') && !!prev.to === !!m.to;
    const toTxt = m.to ? `<span class="speaker"> → ${m.to.map(c => c === S().gmCid ? 'Mestre' : esc(playerName(c))).join(', ')}</span>` : '';
    const nm = p.name ? (m.from === S().gmCid ? `${p.name} (Mestre)` : p.name) : m.name;
    const who = m.speaker ? `${esc(m.speaker)} <span class="speaker">(${esc(nm)})</span>` : esc(nm);
    const av = p.image ? `<img class="av" src="${esc(p.image)}" alt="">` : `<span class="av" style="--c:${esc(color)}">${esc((nm || '?')[0].toUpperCase())}</span>`;
    let ref = '';
    if (m.reply) {
      const o = S().chat.find(x => x.id === m.reply);
      ref = `<div class="reply-ref" data-jump="${esc(m.reply)}">↪ ${o ? `<b>${esc(playerName(o.from))}</b> ${esc((o.text || (o.roll ? '🎲 ' + o.roll.total : o.img ? '🖼️ imagem' : '…')).slice(0, 80))}` : '<i>mensagem apagada</i>'}</div>`;
    }
    let body = '';
    if (m.kind === 'emote') body = `<i>${who} ${md(m.text)}</i>`;
    else if (m.kind === 'attack' && m.attack) body = attackCardHTML(m, S(), me);
    else {
      if (m.text) body += `<div class="txt">${md(m.text)}${m.edited ? ' <span class="edited">(editado)</span>' : ''}</div>`;
      if (m.roll) body += rollHTML(m.roll);
      if (m.img) body += S().assets[m.img] ? `<img class="chat-img" src="${S().assets[m.img]}" alt="imagem" data-img="${esc(m.img)}">` : '<div class="hint">🖼️ carregando imagem…</div>';
    }
    const reacts = m.reacts && Object.keys(m.reacts).length ? `<div class="reacts">${Object.entries(m.reacts).map(([e, L]) =>
      `<button class="react-chip ${L.includes(me.cid) ? 'mine' : ''}" data-react="${esc(e)}" title="${esc(L.map(playerName).join(', '))}">${esc(e)} ${L.length}</button>`).join('')}</div>` : '';
    const own = m.from === me.cid;
    const acts = `<div class="msg-actions">
      <button data-act="react" title="Reagir">😀</button><button data-act="reply" title="Responder">↩️</button>
      ${own && (m.kind === 'text' || m.kind === 'emote') && m.text ? '<button data-act="edit" title="Editar">✏️</button>' : ''}
      ${own || me.gm ? '<button data-act="del" title="Apagar">🗑️</button>' : ''}</div>`;
    return `<div class="msg${cont ? ' cont' : ''}${secret}${mentionsMe(m) ? ' mentioned' : ''}" data-id="${m.id}" style="--c:${esc(color)}">
      ${cont ? '' : `${av}<div class="who">${m.kind === 'emote' ? '' : who}${toTxt}<span class="time">${time}</span></div>`}
      ${ref}<div class="body">${body}</div>${reacts}${acts}</div>`;
  }

  function renderChannels() {
    const chans = S().channels || [{ id: 'mesa', name: 'mesa' }];
    if (!chans.some(c => c.id === curCh) && curCh !== 'dm') curCh = 'mesa';
    $('#chat-chans').innerHTML = chans.map(c => `<button class="chan ${c.id === curCh ? 'on' : ''}" data-ch="${c.id}"># ${esc(c.name)}${unread[c.id] ? `<b>${unread[c.id]}</b>` : ''}</button>`).join('')
      + `<button class="chan ${curCh === 'dm' ? 'on' : ''}" data-ch="dm" title="Sussurros e rolagens secretas">✉️${unread.dm ? `<b>${unread.dm}</b>` : ''}</button>`
      + (me.gm ? `<button class="chan add" data-ch="+" title="Novo canal de texto">＋</button>${curCh !== 'mesa' && curCh !== 'dm' ? '<button class="chan add" data-ch="-" title="Apagar este canal">🗑️</button>' : ''}` : '');
    $$('#chat-chans [data-ch]').forEach(b => b.onclick = () => {
      const c = b.dataset.ch;
      if (c === '+') { const n = prompt('Nome do novo canal de texto:'); if (n && n.trim()) { const id = 'c' + Date.now().toString(36); app.dispatch({ type: 'channel.add', ch: { id, name: n.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 24) } }); curCh = id; renderChat(); } return; }
      if (c === '-') { if (confirm('Apagar o canal e as mensagens dele?')) { app.dispatch({ type: 'channel.remove', id: curCh }); curCh = 'mesa'; renderChat(); } return; }
      curCh = c; renderChat(); $('#chat-input').focus();
    });
  }
  function renderChat() {
    unread[curCh] = 0;
    renderChannels();
    let prev = null, html = '';
    for (const m of S().chat) if (inView(m)) { html += msgHTML(m, prev); prev = m; }
    log.innerHTML = html || `<p class="hint" style="text-align:center">Nada por aqui ainda. ${curCh === 'dm' ? 'Use /w Nome texto para sussurrar.' : 'Diga oi! 👋'}</p>`;
    $('#chat-input').placeholder = curCh === 'dm' ? '/w Nome mensagem' : `Mensagem em #${(S().channels.find(c => c.id === curCh) || {}).name || 'mesa'} ou /r 1d20+5`;
    scrollChat(true);
  }
  const titleBase = document.title;
  let titleCount = 0;
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { titleCount = 0; document.title = titleBase; } });
  function appendChat(m) {
    const mention = mentionsMe(m) || (m.to && m.from !== me.cid && m.to.includes(me.cid));
    if (inView(m)) {
      log.querySelector(':scope > p.hint')?.remove();
      log.insertAdjacentHTML('beforeend', msgHTML(m, prevInView(m)));
      while (log.children.length > 300) log.firstChild.remove();
      scrollChat(m.from === me.cid);
    } else if (m.kind !== 'system') {
      const k = m.to ? 'dm' : msgCh(m);
      unread[k] = (unread[k] || 0) + 1;
      renderChannels();
    }
    if (m.from !== me.cid && !$('#tab-chat').classList.contains('active')) $('#tabs [data-tab=chat]').classList.add('notify');
    if (m.from !== me.cid && document.hidden && m.kind !== 'system') { titleCount++; document.title = `(${titleCount}) ${titleBase}`; }
    if (mention) ping();
    typers.delete(m.from); renderTyping();
  }
  function updateMsg(id) {
    const el = log.querySelector(`[data-id="${CSS.escape(id)}"]`);
    const m = S().chat.find(x => x.id === id);
    if (!m) { if (el) el.remove(); return; }
    if (el && inView(m)) {
      const rolling = el.classList.contains('rolling');
      el.outerHTML = msgHTML(m, prevInView(m));
      if (rolling) log.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('rolling');
    }
  }
  function markRolling(id, on) { log.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.toggle('rolling', on); }
  function ping() {
    try {
      const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
      o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1175, t + 0.08);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.1, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.32); setTimeout(() => c.close(), 600);
    } catch {}
  }
  $('#tabs [data-tab=chat]').addEventListener('click', e => e.currentTarget.classList.remove('notify'));

  // digitando…
  function renderTyping() {
    const now = Date.now();
    const names = [...typers].filter(([, v]) => now - v.t < 4500 && v.ch === curCh).map(([c]) => playerName(c));
    $('#typing').textContent = names.length ? `${names.slice(0, 3).join(', ')} ${names.length > 1 ? 'estão' : 'está'} digitando…` : '';
  }
  setInterval(renderTyping, 1500);
  function typing(fx) { if (fx.cid === me.cid) return; typers.set(fx.cid, { ch: fx.ch, t: Date.now() }); renderTyping(); }
  let lastTyping = 0;

  // ações nas mensagens
  let picker = null;
  function closePicker() { if (picker) picker.remove(); picker = null; }
  log.addEventListener('click', e => {
    const el = e.target.closest('.msg'); const id = el && el.dataset.id;
    const m = id && S().chat.find(x => x.id === id);
    const act = e.target.closest('[data-act]');
    if (e.target.closest('.spoiler')) { e.target.closest('.spoiler').classList.toggle('show'); return; }
    const jump = e.target.closest('[data-jump]');
    if (jump) { const t = log.querySelector(`[data-id="${CSS.escape(jump.dataset.jump)}"]`); if (t) { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 1200); } return; }
    const dm = e.target.closest('[data-dmg]');
    if (dm) { dm.disabled = true; app.combat.rollDamage(dm.dataset.dmg); return; }
    const im = e.target.closest('.chat-img');
    if (im) { const h = $('#handout'); h.innerHTML = `<div class="ho"><img src="${im.src}"></div>`; h.hidden = false; h.onclick = () => { h.hidden = true; }; return; }
    const rc = e.target.closest('[data-react]');
    if (rc && m) { const L = (m.reacts && m.reacts[rc.dataset.react]) || []; app.dispatch({ type: 'chat.react', id, emoji: rc.dataset.react, cid: me.cid, on: !L.includes(me.cid) }); return; }
    if (!act || !m) return;
    const a = act.dataset.act;
    if (a === 'react') {
      closePicker();
      picker = document.createElement('div'); picker.className = 'react-picker';
      picker.innerHTML = REACTS.map(x => `<button>${x}</button>`).join('');
      el.appendChild(picker);
      picker.onclick = ev => { const b = ev.target.closest('button'); if (!b) return; const L = (m.reacts && m.reacts[b.textContent]) || []; app.dispatch({ type: 'chat.react', id, emoji: b.textContent, cid: me.cid, on: !L.includes(me.cid) }); closePicker(); };
      e.stopPropagation();
    }
    if (a === 'reply') { replyTo = id; renderReplyBar(); $('#chat-input').focus(); }
    if (a === 'del' && confirm('Apagar esta mensagem?')) app.dispatch({ type: 'chat.delete', id });
    if (a === 'edit') {
      const box = el.querySelector('.body');
      box.innerHTML = '<input class="edit-in" maxlength="2000"><div class="hint">Enter salva · Esc cancela</div>';
      const inp = box.querySelector('input'); inp.value = m.text; inp.focus();
      inp.onkeydown = ev => {
        if (ev.key === 'Enter') { const v = inp.value.trim(); if (v && v !== m.text) app.dispatch({ type: 'chat.edit', id, text: v }); else updateMsg(id); }
        if (ev.key === 'Escape') updateMsg(id);
      };
    }
  });
  document.addEventListener('click', e => { if (picker && !picker.contains(e.target)) closePicker(); });
  function renderReplyBar() {
    const o = replyTo && S().chat.find(x => x.id === replyTo);
    $('#reply-bar').hidden = !o;
    if (o) $('#reply-bar').innerHTML = `↪ Respondendo a <b>${esc(playerName(o.from))}</b> <button class="small" type="button" title="Cancelar">✕</button>`;
    const x = $('#reply-bar button'); if (x) x.onclick = () => { replyTo = null; renderReplyBar(); };
  }

  function post(msg, opts) {
    const ch = msg.to || curCh === 'dm' ? 'mesa' : curCh;
    const full = { id: uid('m'), from: me.cid, name: me.gm ? `${me.name} (Mestre)` : me.name, color: me.color, ts: Date.now(), speaker: app.speaker(), ch, ...msg };
    if (replyTo && (msg.kind === 'text' || msg.kind === 'emote')) { full.reply = replyTo; replyTo = null; renderReplyBar(); }
    app.dispatch({ type: 'chat.add', msg: full }, opts);
    return full;
  }
  app.post = post;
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
    if ((m = text.match(/^\/(w|sussurro)\s+(\S+)\s+(.+)$/is))) {
      const target = m[2].toLowerCase().replace(/^@/, '');
      let cid = null;
      if (['mestre', 'gm'].includes(target)) cid = S().gmCid;
      else for (const [k, p] of Object.entries(S().players)) if ((p.name || '').toLowerCase().startsWith(target)) { cid = k; break; }
      if (!cid) return toast('Jogador não encontrado: ' + m[2]);
      return post({ kind: 'text', text: m[3], to: [cid] });
    }
    if (text.startsWith('/')) return toast('Comando desconhecido. Use /r, /gr, /me ou /w.');
    if (curCh === 'dm') return toast('Aqui ficam os sussurros: use /w Nome mensagem.');
    post({ kind: 'text', text: text.slice(0, 2000) });
  }
  $('#chat-form').onsubmit = e => { e.preventDefault(); closeMention(); sendChat($('#chat-input').value); $('#chat-input').value = ''; };
  $$('.dice-row button').forEach(b => b.onclick = e => roll(b.dataset.dice, { secret: e.shiftKey }));

  // imagens: colar ou anexar
  async function sendImage(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const id = await pickImage(file, 1280);
    post({ kind: 'text', text: '', img: id });
  }
  $('#chat-file').onchange = e => { sendImage(e.target.files[0]); e.target.value = ''; };
  $('#chat-input').addEventListener('paste', e => {
    const f = [...((e.clipboardData && e.clipboardData.files) || [])].find(x => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); sendImage(f); }
  });

  // @menções com sugestão
  const pop = $('#mention-pop');
  function closeMention() { pop.hidden = true; }
  $('#chat-input').addEventListener('input', e => {
    const now = Date.now();
    if (now - lastTyping > 2500 && e.target.value.trim() && !e.target.value.startsWith('/')) { lastTyping = now; app.fx({ kind: 'typing', ch: curCh }); }
    const v = e.target.value.slice(0, e.target.selectionStart), mm = v.match(/@([\wÀ-ÿ]*)$/);
    if (!mm) return closeMention();
    const q = mm[1].toLowerCase();
    const opts = [...Object.values(S().players).map(p => p.name).filter(n => n && firstName(n).startsWith(q)), ...['todos', 'mestre'].filter(x => x.startsWith(q))].slice(0, 6);
    if (!opts.length) return closeMention();
    pop.innerHTML = opts.map(n => `<button type="button">@${esc(n.split(/\s+/)[0])}</button>`).join('');
    pop.hidden = false;
    pop.querySelectorAll('button').forEach(b => b.onmousedown = ev => {
      ev.preventDefault();
      const inp = $('#chat-input'), pos = inp.selectionStart;
      const before = inp.value.slice(0, pos).replace(/@([\wÀ-ÿ]*)$/, b.textContent + ' ');
      inp.value = before + inp.value.slice(pos);
      inp.setSelectionRange(before.length, before.length);
      closeMention();
    });
  });
  $('#chat-input').addEventListener('keydown', e => {
    const typed = (e.target.value.slice(0, e.target.selectionStart).match(/@([\wÀ-ÿ]*)$/) || [])[1];
    const exact = typed && [...pop.querySelectorAll('button')].some(b => b.textContent.slice(1).toLowerCase() === typed.toLowerCase());
    if (!pop.hidden && e.key === 'Enter' && exact) closeMention();
    else if (!pop.hidden && (e.key === 'Tab' || e.key === 'Enter')) { const b = pop.querySelector('button'); if (b) { e.preventDefault(); b.dispatchEvent(new MouseEvent('mousedown')); } }
    if (e.key === 'Escape') { closeMention(); if (replyTo) { replyTo = null; renderReplyBar(); } }
    if (e.key === 'ArrowUp' && !e.target.value) {
      const last = [...S().chat].reverse().find(m => m.from === me.cid && m.kind === 'text' && m.text && inView(m));
      if (last) { e.preventDefault(); log.querySelector(`[data-id="${CSS.escape(last.id)}"] [data-act=edit]`)?.click(); }
    }
  });
  $('#chat-input').addEventListener('blur', () => setTimeout(closeMention, 150));

  // ---------------- FICHAS ----------------
  let releasedSeen = null;
  function renderSheets() {
    const list = Object.values(S().chars).filter(c => me.gm || (c.owner === me.cid && !c.stub)).sort((a, b) => a.name.localeCompare(b.name));
    // avisa o jogador quando o Mestre libera uma ficha nova
    if (!me.gm) {
      const ids = new Set(list.map(c => c.id));
      if (releasedSeen) for (const c of list) if (!releasedSeen.has(c.id)) { toast(`O Mestre liberou a ficha de ${c.name} para você!`); $('#tabs [data-tab=sheets]').classList.add('notify'); }
      releasedSeen = ids;
    }
    $('#sheet-list').innerHTML = list.length ? list.map(c => `
      <div class="item" data-id="${c.id}">
        ${c.img && assetSrc(c.img) ? `<img src="${assetSrc(c.img)}" class="sheet-portrait" style="width:34px;height:34px">` : '<span class="dot" style="--c:var(--accent2)"></span>'}
        <span class="grow"><b>${esc(c.name)}</b><br><span class="hint">${esc(c.concept || '')} ${c.npc ? '· PdM' : c.owner ? '· ' + esc(playerName(c.owner)) : ''}</span></span>
        <span class="tag">PV ${c.hp}/${c.hpMax}</span>
      </div>`).join('') : `<p class="hint">${me.gm ? 'Nenhuma ficha ainda. Crie as fichas e, em cada uma, escolha o jogador em "Liberar para".' : 'O Mestre ainda não liberou uma ficha para você. Quando liberar, ela aparece aqui e você pode personalizar o seu personagem.'}</p>`;
    $$('#sheet-list .item').forEach(el => el.onclick = () => openSheet(el.dataset.id));
  }
  $('#tabs [data-tab=sheets]').addEventListener('click', e => e.currentTarget.classList.remove('notify'));
  $('#btn-new-sheet').onclick = () => {
    if (!me.gm) return;
    const c = newChar(null);
    app.dispatch({ type: 'char.add', char: c });
    openSheet(c.id);
  };

  function openSheet(id) {
    const c = S().chars[id]; if (!c || c.stub || (!me.gm && c.owner !== me.cid)) return;
    const ed = canEditChar(c), dis = ed ? '' : 'disabled';
    const players = Object.entries(S().players).filter(([k]) => k !== S().gmCid);
    const body = openModal(`
      <div class="row" style="align-items:center">
        <label class="file-btn" style="flex:0;padding:0;border:0;background:none" title="Trocar retrato">
          ${assetSrc(c.img) ? `<img class="sheet-portrait" src="${assetSrc(c.img)}" alt="">` : `<span class="sheet-portrait empty" title="${ed ? 'Escolher retrato' : ''}"><i data-lucide="user-round"></i></span>`}${ed ? '<input type="file" accept="image/*" data-f="img">' : ''}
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
      <h3>Ataques e rolagens <span class="hint">(nome · acerto · dano)</span></h3>
      <div class="rolls-list">${c.rolls.map((r, i) => `
        <div class="row"><input data-rname="${i}" value="${esc(r.name)}" ${dis}><input data-rform="${i}" value="${esc(r.formula)}" ${dis}><input data-rdmg="${i}" value="${esc(r.dmg || '')}" placeholder="dano" ${dis}>
        <button class="small" data-rroll="${i}" style="flex:0">🎲</button>${ed ? `<button class="small danger" data-rdel="${i}" style="flex:0">✕</button>` : ''}</div>`).join('')}
      </div>
      ${ed ? '<button class="small" id="sh-addroll">+ Rolagem</button>' : ''}
      <h3>Perícias e habilidades</h3><textarea data-f="skills" ${dis}>${esc(c.skills)}</textarea>
      <h3>Inventário</h3><textarea data-f="inventory" ${dis}>${esc(c.inventory)}</textarea>
      <h3>Anotações</h3><textarea data-f="notes" ${dis}>${esc(c.notes)}</textarea>
      <h3>Aparência e história</h3><textarea data-f="bio" ${dis} placeholder="Como o personagem é, de onde veio, o que procura…">${esc(c.bio || '')}</textarea>
      <div class="row"><label style="flex:0">Cor no mapa <input type="color" data-f="color" value="${esc(c.color || (c.owner && S().players[c.owner]?.color) || '#3fa7a0')}" ${dis}></label>
        <span class="hint" style="flex:1">O retrato e a cor aparecem no token do personagem.</span></div>
      ${me.gm ? `<h3>Mestre</h3><div class="row">
        <label>Liberar para o jogador <select data-f="owner"><option value="">— só o Mestre —</option>${players.map(([k, p]) => `<option value="${k}" ${c.owner === k ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        <label class="inline" style="flex:0"><input type="checkbox" data-f="npc" ${c.npc ? 'checked' : ''}> PdM secreto</label></div>` : ''}
      <div class="row" style="margin-top:14px">
        ${me.gm ? '<button id="sh-token" class="primary">Colocar token na cena</button>' : ''}
        ${me.gm ? '<button id="sh-del" class="danger">Excluir ficha</button>' : ''}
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
        dmg: body.querySelector(`[data-rdmg="${i}"]`)?.value ?? r.dmg ?? '',
      }));
      upd({ rolls });
    };
    body.querySelectorAll('[data-rname],[data-rform],[data-rdmg]').forEach(i => i.addEventListener('change', saveRolls));
    body.querySelectorAll('[data-rroll]').forEach(b => b.onclick = e => {
      const r = S().chars[id].rolls[b.dataset.rroll];
      roll(r.formula, { label: r.name, speaker: S().chars[id].name, secret: e.shiftKey });
    });
    body.querySelectorAll('[data-rdel]').forEach(b => b.onclick = () => {
      const rolls = S().chars[id].rolls.filter((_, i) => i !== +b.dataset.rdel); upd({ rolls }); openSheet(id);
    });
    const add = $('#sh-addroll', body);
    if (add) add.onclick = () => { upd({ rolls: [...S().chars[id].rolls, { name: 'Novo ataque', formula: '1d20', dmg: '1d6' }] }); openSheet(id); };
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
  function openNewToken() {
    const players = Object.entries(S().players).filter(([k]) => k !== S().gmCid);
    const chars = Object.values(S().chars).sort((a, b) => a.name.localeCompare(b.name));
    let img = null;
    const body = openModal(`<h3>Novo token</h3>
      <label>Ficha do personagem (opcional) <select data-n="char"><option value="">— token avulso (monstro, PdM…) —</option>${chars.map(c => `<option value="${c.id}">${esc(c.name)}${c.owner ? ' · ' + esc(playerName(c.owner)) : ''}</option>`).join('')}</select></label>
      <div class="row"><label>Nome <input data-n="name" placeholder="Goblin"></label><label style="flex:0">Cor <input type="color" data-n="color" value="#b33a3a"></label></div>
      <div class="row">
        <label>PV <input type="number" data-n="hp" value="10" min="0"></label>
        <label>Defesa <input type="number" data-n="ac" value="12"></label>
        <label>Tamanho <select data-n="size"><option value="0.5">Miúdo</option><option value="1" selected>Médio (1 quadrado)</option><option value="2">Grande (2×2)</option><option value="3">Enorme (3×3)</option><option value="4">Imenso (4×4)</option></select></label>
      </div>
      <div class="row"><label class="file-btn"><i data-lucide="image"></i> Imagem<input type="file" accept="image/*" data-n="img"></label><span class="hint" data-n="imgok"></span></div>
      <h3>Donos (quem pode mover)</h3>
      <div class="cond-grid">${players.map(([k, p]) => `<label><input type="checkbox" data-own="${k}"> ${esc(p.name)}</label>`).join('') || '<span class="hint">Nenhum jogador entrou ainda.</span>'}</div>
      <label class="inline"><input type="checkbox" data-n="hidden"> Começar escondido dos jogadores</label>
      <div class="row"><label style="flex:0;min-width:90px">Quantidade <input type="number" data-n="qty" value="1" min="1" max="20"></label>
        <button class="primary big" data-n="ok" style="flex:1"><i data-lucide="user-plus"></i> Colocar no mapa</button></div>`);
    const N = k => body.querySelector(`[data-n=${k}]`);
    N('char').onchange = () => {
      const c = S().chars[N('char').value];
      if (!c) return;
      N('name').value = c.name; N('hp').value = c.hpMax; N('ac').value = c.ac;
      N('color').value = c.color || (c.owner && S().players[c.owner]?.color) || '#3fa7a0';
      body.querySelectorAll('[data-own]').forEach(x => { x.checked = x.dataset.own === c.owner; });
    };
    N('img').onchange = async e => { if (!e.target.files[0]) return; img = await pickImage(e.target.files[0], 512); N('imgok').textContent = '✔ imagem pronta'; };
    N('ok').onclick = () => {
      const charId = N('char').value || null, ch = charId && S().chars[charId];
      const hp = Math.max(0, Number(N('hp').value) || 0), qty = Math.min(20, Math.max(1, Number(N('qty').value) || 1));
      const owners = $$('[data-own]:checked', body).map(x => x.dataset.own);
      const base = N('name').value.trim() || (ch ? ch.name : 'Token');
      for (let i = 0; i < qty; i++) {
        const t = addToken({
          name: ch ? '' : (qty > 1 ? `${base} ${i + 1}` : base), charId, color: N('color').value, size: Number(N('size').value) || 1,
          hp, hpMax: hp, ac: Number(N('ac').value) || 10, img, owners, vision: owners.length > 0, hidden: N('hidden').checked,
        });
        void t;
      }
      if (ch && owners.length && ch.owner !== owners[0]) app.dispatch({ type: 'char.update', id: ch.id, patch: { owner: owners[0] } });
      closeModal();
      toast(qty > 1 ? `${qty} tokens colocados no mapa.` : 'Token colocado no mapa.');
    };
    N('name').focus();
  }
  if ($('#tb-token')) $('#tb-token').onclick = openNewToken;

  function addToken(extra = {}) {
    const sc = S().scenes[app.sid()], g = sc.grid.size;
    const c = app.board.worldCenter();
    const size = extra.size || 1;
    let x = Math.round((c.x - size * g / 2 - sc.grid.ox) / g) * g + sc.grid.ox;
    let y = Math.round((c.y - size * g / 2 - sc.grid.oy) / g) * g + sc.grid.oy;
    // procura o espaço livre mais perto do centro da vista (em espiral)
    const busy = (px, py) => Object.values(sc.tokens).some(o => {
      const os = (o.size || 1) * g;
      return px < o.x + os - 1 && px + size * g > o.x + 1 && py < o.y + os - 1 && py + size * g > o.y + 1;
    });
    if (busy(x, y)) {
      found: for (let r = 1; r < 12; r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (!busy(x + dx * g, y + dy * g)) { x += dx * g; y += dy * g; break found; }
      }
    }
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
        ${me.gm ? '<button class="small" data-a="hideall"><i data-lucide="eye"></i> Ocultar/mostrar</button><button class="small" data-a="initall"><i data-lucide="swords"></i> Iniciativa</button><button class="small danger" data-a="delall"><i data-lucide="trash-2"></i></button>' : ''}`;
    } else {
      const t = sc.tokens[ids[0]], v = tokenView(t), ctl = me.gm || ownsToken(t, me.cid);
      panel.innerHTML = `
        <span class="tp-name">${esc(v.name)}</span>
        ${ctl && v.hpMax > 0 ? `<span class="tp-hp"><i data-lucide="heart"></i><input class="num" type="number" data-a="hp" value="${v.hp}" title="PV atual"><span class="hint">/ ${v.hpMax}</span></span>
          <span class="tp-delta"><input class="num" type="number" min="1" data-a="amt" placeholder="qtd" title="Quantidade"><button class="small dmg" data-a="dmg" title="Tirar PV (dano)">− Dano</button><button class="small heal" data-a="heal" title="Somar PV (cura)">+ Cura</button></span>` : ''}
        ${ctl ? '<button class="small" data-a="conds" title="Condições"><i data-lucide="tag"></i></button>' : ''}
        ${v.ch && !v.ch.stub && (me.gm || v.ch.owner === me.cid) ? '<button class="small" data-a="sheet" title="Ficha"><i data-lucide="scroll-text"></i></button>' : ''}
        ${ctl ? '<button class="small" data-a="init" title="Rolar iniciativa"><i data-lucide="zap"></i></button><button class="small primary" data-a="attack" title="Atacar os alvos marcados"><i data-lucide="sword"></i> Atacar</button>' : ''}
        <button class="small ${isTarget(t.id) ? 'on' : ''}" data-a="target" title="Marcar como alvo (T)"><i data-lucide="crosshair"></i></button>
        ${me.gm ? `<button class="small" data-a="hide" title="Ocultar dos jogadores">${t.hidden ? '<i data-lucide="eye-off"></i>' : '<i data-lucide="eye"></i>'}</button>
          <button class="small" data-a="front" title="Trazer para frente"><i data-lucide="arrow-up-to-line"></i></button>
          <button class="small" data-a="edit" title="Editar"><i data-lucide="square-pen"></i></button>
          <button class="small danger" data-a="del" title="Apagar"><i data-lucide="trash-2"></i></button>` : ''}`;
      const hpIn = $('[data-a=hp]', panel);
      if (hpIn) hpIn.onchange = () => setTokenHp(t, Math.max(0, Number(hpIn.value) || 0));
      const amt = $('[data-a=amt]', panel);
      if (amt) amt.onkeydown = e => { if (e.key === 'Enter') tokenAction(e.shiftKey ? 'heal' : 'dmg', ids); };
    }
    panel.querySelectorAll('button[data-a]').forEach(b => b.onclick = () => tokenAction(b.dataset.a, ids));
  }

  function tokenAction(a, ids) {
    const sid = app.sid(), sc = S().scenes[sid], t = sc.tokens[ids[0]];
    switch (a) {
      case 'dmg': case 'heal': {
        const n = Math.abs(Number($('#token-panel [data-a=amt]')?.value) || 0);
        if (!n) { toast('Digite a quantidade de PV.'); return; }
        const v = tokenView(t);
        setTokenHp(t, a === 'dmg' ? Math.max(0, v.hp - n) : Math.min(v.hpMax || Infinity, v.hp + n));
        break;
      }
      case 'del': if (!confirm(`Apagar o token "${tokenView(t).name}"?`)) return; app.dispatch({ type: 'token.remove', sid, id: t.id }); app.board.clearSel(); break;
      case 'conds': openConds(t.id); break;
      case 'sheet': openSheet(t.charId); break;
      case 'init': rollInit(t); break;
      case 'attack': app.combat.openAttack(t.id); break;
      case 'target': app.combat.toggleTarget(t.id); break;
      case 'hide': app.dispatch({ type: 'token.update', sid, id: t.id, patch: { hidden: !t.hidden } }); break;
      case 'front': app.dispatch({ type: 'token.update', sid, id: t.id, patch: { z: Date.now() } }); break;
      case 'edit': openTokenEdit(t.id); break;
      case 'hideall': { const h = !sc.tokens[ids[0]].hidden; ids.forEach(id => app.dispatch({ type: 'token.update', sid, id, patch: { hidden: h } })); break; }
      case 'initall': ids.forEach(id => addInitEntry(sc.tokens[id])); break;
      case 'delall': if (!confirm(`Apagar ${ids.length} tokens?`)) return; ids.forEach(id => app.dispatch({ type: 'token.remove', sid, id })); app.board.clearSel(); break;
    }
    renderTokenPanel();
  }

  const isTarget = id => ((S().players[me.cid] && S().players[me.cid].targets) || []).includes(id);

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
        <label title="Usada quando o token não tem ficha">Defesa <input type="number" data-k="ac" value="${t.ac ?? 10}"></label>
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
    const ch = t.charId && S().chars[t.charId];
    if (ch && !ch.stub && ch.owner === me.cid) return openSheet(t.charId);
  };

  // ---------------- INICIATIVA ----------------
  const initSorted = () => [...S().initiative.list].sort((a, b) => (b.value ?? -99) - (a.value ?? -99));
  function initDexMod(t) { const ch = t.charId && S().chars[t.charId]; return ch ? mod(ch.attrs.DES) : 0; }
  function addInitEntry(t, value = null, sid = app.sid()) {
    const v = tokenView(t);
    app.dispatch({ type: 'init.upsert', entry: { tokenId: t.id, sid, name: v.name, value } });
  }
  function rollInit(t, sid) {
    const m = initDexMod(t);
    const r = roll(`1d20${m >= 0 ? '+' : ''}${m}`, { label: 'Iniciativa', speaker: tokenView(t).name, secret: me.gm && t.hidden });
    if (r) addInitEntry(t, r.total, sid || app.sid());
    if (window.innerWidth > 700) $('#tabs [data-tab=init]').click();
  }
  app.rollInit = rollInit;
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
    }).join('') : '<p class="hint">Sem combate em andamento. O Mestre começa com "⚔️ Iniciar combate".</p>';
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
  $('#init-next').onclick = () => app.combat.nextTurn();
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
  $('#init-clear').onclick = () => { if (confirm('Encerrar o combate e limpar a iniciativa?')) { setInit({ list: [], turn: 0, round: 1, active: false }); post({ kind: 'system', text: '🏳️ Combate encerrado.' }); } };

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
          <button data-a="view" title="Editar/ver só para mim"><i data-lucide="eye"></i></button>
          <button data-a="act" title="Levar os jogadores para esta cena"><i data-lucide="megaphone"></i></button>
          <button data-a="dup" title="Duplicar"><i data-lucide="copy"></i></button>
          <button data-a="del" class="danger" title="Excluir"><i data-lucide="trash-2"></i></button>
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
  $('#cf-server').value = lsGet('ml.server', '') || '';
  const net = app.netMode && app.netMode();
  $('#cf-net-info').textContent = net === 'servidor' ? 'Conectado pelo servidor de tempo real (mais estável).' : net === 'P2P' ? 'Conectado por conexão direta (P2P), sem servidor.' : '';
  $('#cf-save-turn').onclick = () => {
    lsSet('ml.server', $('#cf-server').value.trim());
    lsSet('ml.turn', { url: $('#cf-turn-url').value.trim(), user: $('#cf-turn-user').value.trim(), pass: $('#cf-turn-pass').value });
    toast('Salvo. Vale para as próximas conexões; recarregue a página para aplicar agora.');
  };
  $('#cf-dice3d').value = lsGet('ml.dice3d', 'all');
  $('#cf-dice3d').onchange = e => lsSet('ml.dice3d', e.target.value);
  $('#cf-sfx').checked = lsGet('ml.sfx', true);
  $('#cf-sfx').onchange = e => lsSet('ml.sfx', e.target.checked);
  const dc = lsGet('ml.discord', {});
  $('#cf-dc-url').value = dc.url || ''; $('#cf-dc-rolls').checked = dc.rolls !== false; $('#cf-dc-chat').checked = !!dc.chat; $('#cf-dc-combat').checked = dc.combat !== false;
  const saveDc = () => lsSet('ml.discord', { url: $('#cf-dc-url').value.trim(), rolls: $('#cf-dc-rolls').checked, chat: $('#cf-dc-chat').checked, combat: $('#cf-dc-combat').checked });
  ['#cf-dc-url', '#cf-dc-rolls', '#cf-dc-chat', '#cf-dc-combat'].forEach(k => $(k).addEventListener('change', saveDc));
  $('#cf-dc-test').onclick = async () => {
    saveDc();
    const ok = await app.discordSend({ content: '🎲 A Mesa Livre está conectada a este canal.' }, true);
    toast(ok ? 'Mensagem de teste enviada ao Discord.' : 'Não deu certo: confira o link do webhook (só funciona no site publicado na Vercel).');
  };
  $('#cf-leave').onclick = () => { if (confirm('Sair da sala?')) location.href = location.pathname; };

  // ---------------- atualização geral ----------------
  function refresh(kind) {
    const all = !kind;
    if (all || kind === 'chat') { renderChat(); renderReplyBar(); }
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
    $('#scene-label').textContent = sc ? sc.name + (me.gm && app.sid() !== S().activeScene ? ' (só você)' : '') : '';
  }

  return { refresh, appendChat, updateMsg, markRolling, typing, toast, showHandout, renderTokenPanel, closeModal, updateSceneLabel };
}
