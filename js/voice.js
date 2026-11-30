// Voz em grupo, no estilo Discord: canais de voz, mudo, ensurdecer, apertar para falar,
// detecção de voz, volume por pessoa e indicador de quem está falando (também nos tokens).
// O áudio vai direto entre os navegadores (WebRTC em malha), sem servidor no meio.
import { lsGet, lsSet } from './store.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initVoice(app) {
  const S = () => app.S(), me = app.me;
  let ch = null, mic = null, sendStream = null, actx = null, localAn = null, silent = null;
  const calls = new Map(); // cid -> { call, peerId, audio, an, loud }
  const speaking = new Set();
  app.speaking = speaking;
  let muted = lsGet('ml.vMute', false), deaf = false, pttDown = false, lastLoud = 0;
  const cfg = { mode: lsGet('ml.vMode', 'vad'), key: lsGet('ml.vKey', 'KeyB'), sens: lsGet('ml.vSens', 0.025), dev: lsGet('ml.vDev', ''), noise: lsGet('ml.vNoise', true), sounds: lsGet('ml.vSounds', true) };
  const vols = lsGet('ml.vVols', {});
  let members = new Set(), openVol = null;

  const tab = document.getElementById('voice-body');
  const bar = document.getElementById('voice-bar');

  const ctx = () => { if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); return actx; };
  const myVoice = () => (S().players[me.cid] && S().players[me.cid].voice) || {};
  const gmMuted = () => !!myVoice().gmMuted;
  const peer = () => app.peer && app.peer();

  function silentStream() {
    if (!silent) silent = ctx().createMediaStreamDestination().stream;
    return silent;
  }
  function analyser(stream) {
    const an = ctx().createAnalyser(); an.fftSize = 512;
    ctx().createMediaStreamSource(stream).connect(an);
    return an;
  }
  const buf = new Float32Array(512);
  function level(an) {
    if (!an) return 0;
    an.getFloatTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }

  function tone(up) {
    if (!cfg.sounds) return;
    try {
      const c = ctx(), o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
      o.type = 'sine';
      o.frequency.setValueAtTime(up ? 520 : 700, t); o.frequency.linearRampToValueAtTime(up ? 780 : 440, t + 0.15);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.3);
    } catch {}
  }

  async function getMic() {
    const audio = { echoCancellation: true, noiseSuppression: cfg.noise, autoGainControl: true };
    if (cfg.dev) audio.deviceId = { exact: cfg.dev };
    try { return await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (e) {
      if (cfg.dev) { cfg.dev = ''; lsSet('ml.vDev', ''); return getMic(); }
      app.toast(e.name === 'NotAllowedError' ? 'Microfone bloqueado: você entra só ouvindo. Libere o microfone no navegador para falar.' : 'Sem microfone: você entra só ouvindo.');
      return null;
    }
  }

  // a detecção de voz lê uma cópia da trilha: a trilha enviada fica desligada quando ninguém fala
  let meterStream = null;
  async function setMic(stream) {
    if (mic && mic !== stream) mic.getTracks().forEach(t => t.stop());
    if (meterStream) meterStream.getTracks().forEach(t => t.stop());
    mic = stream;
    meterStream = mic ? new MediaStream(mic.getAudioTracks().map(t => t.clone())) : null;
    localAn = meterStream ? analyser(meterStream) : null;
    sendStream = mic || silentStream();
    const track = sendStream.getAudioTracks()[0];
    for (const c of calls.values()) {
      const pc = c.call.peerConnection; if (!pc) continue;
      pc.getSenders().filter(s => s.track && s.track.kind === 'audio').forEach(s => s.replaceTrack(track).catch(() => {}));
    }
    gate();
  }

  // ---------- canais ----------
  async function join(id) {
    if (ch === id) return;
    if (ch) leave(true);
    ctx();
    if (!mic) await setMic(await getMic());
    ch = id;
    publish();
    tone(true);
    members = new Set();
    reconcile(); render();
  }
  function leave(switching) {
    for (const cid of [...calls.keys()]) closeCall(cid);
    ch = null;
    if (!switching) {
      if (mic) mic.getTracks().forEach(t => t.stop());
      if (meterStream) meterStream.getTracks().forEach(t => t.stop());
      mic = null; meterStream = null; localAn = null; sendStream = null;
      tone(false);
      publish();
    }
    speaking.clear();
    render();
    app.board && app.board.markDirty();
  }
  function publish() {
    const v = myVoice();
    app.dispatch({ type: 'player.update', cid: me.cid, patch: { voice: { ch, muted: muted || !mic, deaf, gmMuted: !!v.gmMuted } } });
  }

  // liga para quem está no mesmo canal (o menor ID de peer liga, o outro atende)
  function reconcile() {
    const P = peer();
    if (!ch || !P || !P.id) { for (const cid of [...calls.keys()]) closeCall(cid); return; }
    const online = new Set(app.online());
    const want = Object.entries(S().players).filter(([cid, p]) => cid !== me.cid && p.voice && p.voice.ch === ch && p.peer && online.has(cid));
    const wantSet = new Set(want.map(w => w[0]));
    for (const [cid, c] of calls) if (!wantSet.has(cid) || c.peerId !== S().players[cid].peer) closeCall(cid);
    for (const [cid, p] of want) if (!calls.has(cid) && P.id < p.peer) {
      const call = P.call(p.peer, sendStream || silentStream(), { metadata: { cid: me.cid, ch } });
      if (call) register(cid, call, p.peer);
    }
    // sons de entrada/saída de outras pessoas
    const now = new Set([...wantSet]);
    if (members.size || now.size) {
      for (const c of now) if (!members.has(c) && members.size) tone(true);
      for (const c of members) if (!now.has(c)) tone(false);
    }
    members = now;
  }

  function onIncoming(call) {
    const from = call.metadata && call.metadata.cid, p = from && S().players[from];
    if (!ch || !call.metadata || call.metadata.ch !== ch || !p || (p.peer && p.peer !== call.peer)) { try { call.close(); } catch {} return; }
    if (calls.has(from)) closeCall(from);
    call.answer(sendStream || silentStream());
    register(from, call, call.peer);
  }

  function register(cid, call, peerId) {
    const e = { call, peerId, audio: null, an: null, loud: 0 };
    calls.set(cid, e);
    call.on('stream', rs => {
      if (e.audio) return;
      const a = new Audio();
      a.srcObject = rs; a.autoplay = true;
      a.volume = Math.min(1, (vols[cid] ?? 100) / 100); a.muted = deaf;
      a.play().catch(() => {});
      e.audio = a;
      try { e.an = analyser(rs); } catch {}
      render();
    });
    const end = () => { if (calls.get(cid) === e) { cleanup(e); calls.delete(cid); render(); } };
    call.on('close', end); call.on('error', end);
  }
  function cleanup(e) { try { e.call.close(); } catch {} if (e.audio) { e.audio.pause(); e.audio.srcObject = null; } }
  function closeCall(cid) { const e = calls.get(cid); if (e) { calls.delete(cid); cleanup(e); } }

  // ---------- quem fala / transmissão ----------
  function gate() {
    if (!mic) return;
    const lv = level(localAn), now = performance.now();
    if (lv > cfg.sens) lastLoud = now;
    const open = !muted && !deaf && !gmMuted() && (cfg.mode === 'ptt' ? pttDown : now - lastLoud < 450);
    mic.getAudioTracks().forEach(t => { t.enabled = open; });
    return { lv, open };
  }
  function tick() {
    if (!ch) return;
    const changed = [];
    const g = gate() || { lv: 0, open: false };
    const mine = g.open && g.lv > cfg.sens * 0.8;
    if (mine !== speaking.has(me.cid)) { mine ? speaking.add(me.cid) : speaking.delete(me.cid); changed.push(me.cid); }
    const now = performance.now();
    for (const [cid, e] of calls) {
      if (level(e.an) > 0.012) e.loud = now;
      const sp = now - e.loud < 300;
      if (sp !== speaking.has(cid)) { sp ? speaking.add(cid) : speaking.delete(cid); changed.push(cid); }
    }
    for (const cid of [...speaking]) if (cid !== me.cid && !calls.has(cid)) { speaking.delete(cid); changed.push(cid); }
    if (changed.length) {
      changed.forEach(cid => document.querySelectorAll(`[data-vcid="${cid}"]`).forEach(el => el.classList.toggle('speaking', speaking.has(cid))));
      app.board && app.board.markDirty();
    }
    const meter = document.getElementById('v-meter');
    if (meter) meter.style.width = Math.min(100, g.lv / 0.15 * 100) + '%';
  }
  setInterval(tick, 60);
  setInterval(() => { if (ch) reconcile(); }, 3000);

  // apertar para falar
  const isKey = e => e.code === cfg.key && !e.target.matches('input,textarea,select,[contenteditable]');
  window.addEventListener('keydown', e => { if (cfg.mode === 'ptt' && ch && isKey(e)) { pttDown = true; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  window.addEventListener('keyup', e => { if (cfg.mode === 'ptt' && isKey(e)) pttDown = false; }, true);
  window.addEventListener('blur', () => { pttDown = false; });

  function setMute(v) { muted = v; lsSet('ml.vMute', muted); if (!muted && deaf) setDeaf(false); gate(); publish(); render(); }
  function setDeaf(v) {
    deaf = v;
    for (const e of calls.values()) if (e.audio) e.audio.muted = deaf;
    gate(); publish(); render();
  }

  // ---------- interface ----------
  const keyName = code => code.replace(/^Key/, '').replace(/^Digit/, '').replace('Backquote', "'").replace('Space', 'Espaço');

  function memberHTML(cid, p) {
    const v = p.voice || {}, isMe = cid === me.cid;
    const icons = (v.gmMuted ? '<span title="Silenciado pelo Mestre">⛔</span>' : '') + (v.muted ? '<span title="Microfone desligado">🔇</span>' : '') + (v.deaf ? '<span title="Ensurdecido">🎧</span>' : '');
    const av = p.image ? `<img src="${esc(p.image)}" alt="">` : `<span class="v-dot" style="--c:${esc(p.color)}">${esc((p.name || '?')[0].toUpperCase())}</span>`;
    const connected = isMe || calls.has(cid);
    return `<div class="v-member ${speaking.has(cid) ? 'speaking' : ''} ${connected ? '' : 'pending'}" data-vcid="${cid}" data-m="${cid}">
      <span class="v-av" style="--c:${esc(p.color)}">${av}</span><span class="grow">${esc(p.name)}${isMe ? ' <span class="hint">(você)</span>' : ''}</span>${icons}
      ${me.gm && !isMe ? `<button class="small" data-gmmute="${cid}" title="${v.gmMuted ? 'Liberar a fala' : 'Silenciar para todos'}">${v.gmMuted ? '🔈' : '⛔'}</button>` : ''}
    </div>${openVol === cid && !isMe ? `<div class="v-vol"><label>Volume de ${esc(p.name)} <input type="range" min="0" max="100" value="${vols[cid] ?? 100}" data-vol="${cid}"></label></div>` : ''}`;
  }

  function render() {
    if (!S()) return;
    const online = new Set(app.online());
    const chans = S().voiceChannels || [];
    tab.innerHTML = chans.map(c => {
      const mem = Object.entries(S().players).filter(([cid, p]) => p.voice && p.voice.ch === c.id && online.has(cid));
      return `<div class="v-chan ${c.id === ch ? 'here' : ''}">
        <div class="v-head"><span class="grow">🔊 ${esc(c.name)}</span>
          ${c.id === ch ? '<button class="small danger" data-leave>Sair</button>' : `<button class="small primary" data-join="${c.id}">Entrar</button>`}
          ${me.gm ? `<button class="small" data-delv="${c.id}" title="Apagar canal">🗑️</button>` : ''}</div>
        ${mem.map(([cid, p]) => memberHTML(cid, p)).join('')}
      </div>`;
    }).join('') + (me.gm ? '<form class="v-new row"><input placeholder="Novo canal de voz" maxlength="30"><button class="small" style="flex:0">+ Canal</button></form>' : '')
      + '<p class="hint">A voz vai direto entre os navegadores. Clique no nome de alguém para ajustar o volume. Em redes restritas pode ser preciso um servidor TURN (⚙️ → Conexão).</p>';
    tab.querySelectorAll('[data-join]').forEach(b => b.onclick = () => join(b.dataset.join));
    tab.querySelectorAll('[data-leave]').forEach(b => b.onclick = () => leave());
    tab.querySelectorAll('[data-delv]').forEach(b => b.onclick = () => confirm('Apagar este canal de voz?') && app.dispatch({ type: 'vchan.remove', id: b.dataset.delv }));
    tab.querySelectorAll('[data-gmmute]').forEach(b => b.onclick = e => {
      e.stopPropagation();
      const cid = b.dataset.gmmute, v = S().players[cid].voice || {};
      app.dispatch({ type: 'player.update', cid, patch: { voice: { ...v, gmMuted: !v.gmMuted } } });
    });
    tab.querySelectorAll('.v-member').forEach(el => el.onclick = () => { const c = el.dataset.m; if (c === me.cid) return; openVol = openVol === c ? null : c; render(); });
    tab.querySelectorAll('[data-vol]').forEach(r => r.oninput = () => {
      const cid = r.dataset.vol; vols[cid] = Number(r.value); lsSet('ml.vVols', vols);
      const e = calls.get(cid); if (e && e.audio) e.audio.volume = vols[cid] / 100;
    });
    const nf = tab.querySelector('.v-new');
    if (nf) nf.onsubmit = e => { e.preventDefault(); const n = nf.querySelector('input').value.trim(); if (n) app.dispatch({ type: 'vchan.add', ch: { id: 'v' + Date.now().toString(36), name: n } }); };

    // barra de voz (fica visível em todas as abas)
    bar.hidden = !ch;
    if (ch) {
      const c = chans.find(x => x.id === ch);
      bar.innerHTML = `<div class="grow"><b class="ok">● Voz conectada</b><div class="hint">${esc(c ? c.name : '')} · ${calls.size + 1} na sala${gmMuted() ? ' · silenciado pelo Mestre' : ''}</div></div>
        ${cfg.mode === 'ptt' ? `<button class="small v-ptt" title="Segure para falar (tecla ${keyName(cfg.key)})"><i data-lucide="mic"></i> Falar</button>` : ''}
        <button class="small ${muted || !mic ? 'off' : ''}" data-b="mute" title="${mic ? 'Ligar/desligar microfone' : 'Sem microfone'}">${muted || !mic ? '<i data-lucide="mic-off"></i>' : '<i data-lucide="mic"></i>'}</button>
        <button class="small ${deaf ? 'off' : ''}" data-b="deaf" title="Ensurdecer">${deaf ? '<i data-lucide="headphone-off"></i>' : '<i data-lucide="headphones"></i>'}</button>
        <button class="small" data-b="cfg" title="Configurações de voz"><i data-lucide="settings"></i></button>
        <button class="small danger" data-b="leave" title="Desconectar"><i data-lucide="phone-off"></i></button>`;
      bar.querySelector('[data-b=mute]').onclick = async () => { if (!mic) { await setMic(await getMic()); if (mic) setMute(false); return; } setMute(!muted); };
      bar.querySelector('[data-b=deaf]').onclick = () => setDeaf(!deaf);
      bar.querySelector('[data-b=leave]').onclick = () => leave();
      bar.querySelector('[data-b=cfg]').onclick = openSettings;
      const ptt = bar.querySelector('.v-ptt');
      if (ptt) {
        ptt.onpointerdown = e => { pttDown = true; ptt.setPointerCapture(e.pointerId); ptt.classList.add('on'); };
        ptt.onpointerup = ptt.onpointercancel = () => { pttDown = false; ptt.classList.remove('on'); };
      }
    }
  }

  async function openSettings() {
    let devs = [];
    try { devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch {}
    const body = app.openModal(`<h3>Configurações de voz</h3>
      <label>Microfone <select data-c="dev"><option value="">Padrão do sistema</option>${devs.map(d => `<option value="${esc(d.deviceId)}" ${d.deviceId === cfg.dev ? 'selected' : ''}>${esc(d.label || 'Microfone')}</option>`).join('')}</select></label>
      <label>Modo de transmissão <select data-c="mode">
        <option value="vad" ${cfg.mode === 'vad' ? 'selected' : ''}>Detecção de voz (fala e transmite)</option>
        <option value="ptt" ${cfg.mode === 'ptt' ? 'selected' : ''}>Apertar para falar</option></select></label>
      <div class="row" ${cfg.mode === 'ptt' ? '' : 'hidden'} data-row="key"><span class="hint" style="flex:1">Tecla de falar: <b data-keyname>${keyName(cfg.key)}</b></span><button class="small" data-c="key" style="flex:0">Trocar tecla</button></div>
      <label>Sensibilidade (quanto som é preciso para transmitir)<input type="range" min="0.005" max="0.12" step="0.005" value="${cfg.sens}" data-c="sens"></label>
      <div class="v-meterbox"><i id="v-meter"></i><b style="left:${cfg.sens / 0.15 * 100}%"></b></div>
      <label class="inline"><input type="checkbox" data-c="noise" ${cfg.noise ? 'checked' : ''}> Supressão de ruído e eco</label>
      <label class="inline"><input type="checkbox" data-c="sounds" ${cfg.sounds ? 'checked' : ''}> Sons de entrada e saída</label>`);
    const C = k => body.querySelector(`[data-c=${k}]`);
    C('dev').onchange = async e => { cfg.dev = e.target.value; lsSet('ml.vDev', cfg.dev); if (ch) await setMic(await getMic()); };
    C('mode').onchange = e => { cfg.mode = e.target.value; lsSet('ml.vMode', cfg.mode); body.querySelector('[data-row=key]').hidden = cfg.mode !== 'ptt'; render(); };
    C('key').onclick = () => {
      C('key').textContent = 'Aperte uma tecla…';
      const h = e => { e.preventDefault(); cfg.key = e.code; lsSet('ml.vKey', cfg.key); body.querySelector('[data-keyname]').textContent = keyName(cfg.key); C('key').textContent = 'Trocar tecla'; window.removeEventListener('keydown', h, true); render(); };
      window.addEventListener('keydown', h, true);
    };
    C('sens').oninput = e => { cfg.sens = Number(e.target.value); lsSet('ml.vSens', cfg.sens); body.querySelector('.v-meterbox b').style.left = (cfg.sens / 0.15 * 100) + '%'; };
    C('noise').onchange = async e => { cfg.noise = e.target.checked; lsSet('ml.vNoise', cfg.noise); if (ch && mic) await setMic(await getMic()); };
    C('sounds').onchange = e => { cfg.sounds = e.target.checked; lsSet('ml.vSounds', cfg.sounds); };
    if (!ch && !localAn) { const s = await getMic(); if (s) { localAn = analyser(s); const stop = setInterval(() => { const m = document.getElementById('v-meter'); if (!m) { clearInterval(stop); s.getTracks().forEach(t => t.stop()); localAn = null; return; } m.style.width = Math.min(100, level(localAn) / 0.15 * 100) + '%'; }, 60); } }
  }

  let peerHooked = null;
  function hookPeer() {
    const P = peer();
    if (P && P !== peerHooked) { peerHooked = P; P.on('call', onIncoming); }
  }

  return {
    refresh() { hookPeer(); if (ch) reconcile(); render(); },
    onPlayers() { hookPeer(); if (ch) { reconcile(); if (gmMuted()) gate(); } render(); },
    inChannel: () => ch,
    debug: () => ({ ch, mic: !!mic, ctx: actx && actx.state, local: level(localAn), calls: [...calls].map(([c, e]) => ({ c, stream: !!e.audio, lv: level(e.an), ice: e.call.peerConnection && e.call.peerConnection.iceConnectionState })), enabled: mic && mic.getAudioTracks().map(t => t.enabled) }),
    leave,
  };
}
