// Música compartilhada: qualquer um adiciona faixas ou playlists e todos ouvem juntos.
// Sincronia total (play, pausa, posição): YouTube, SoundCloud, Spotify e arquivos de áudio.
// Deezer, Apple Music, Tidal e Mixcloud entram como player embutido (cada um dá o play).
import { uid } from './state.js';
import { lsGet, lsSet } from './store.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLATFORM = { yt: 'YouTube', sp: 'Spotify', sc: 'SoundCloud', audio: 'Arquivo de áudio' };
const ICON = { yt: '▶️', sp: '🟢', sc: '☁️', audio: '🎧', embed: '🎶', link: '🔗' };

// ---------- links ----------
export function parseMusicUrl(raw) {
  raw = String(raw || '').trim();
  let m = raw.match(/^spotify:(track|album|playlist|episode|show|artist):([A-Za-z0-9]+)$/);
  if (m) return { kind: 'sp', src: raw, platform: 'Spotify' };
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^(www|m)\./, ''), path = u.pathname;
  if (host === 'youtu.be' || host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
    let vid = host === 'youtu.be' ? path.slice(1) : u.searchParams.get('v');
    const seg = path.split('/');
    if (['shorts', 'live', 'embed'].includes(seg[1])) vid = seg[2];
    const list = u.searchParams.get('list');
    if (list && (!vid || path === '/playlist')) return { kind: 'ytlist', src: list, platform: 'YouTube' };
    if (vid && /^[\w-]{11}/.test(vid)) return { kind: 'yt', src: vid.slice(0, 11), platform: 'YouTube' };
    return null;
  }
  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    m = path.match(/\/(?:intl-[a-z-]+\/)?(?:embed\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/);
    return m ? { kind: 'sp', src: `spotify:${m[1]}:${m[2]}`, platform: 'Spotify' } : null;
  }
  if (host.endsWith('soundcloud.com')) return { kind: 'sc', src: 'https://soundcloud.com' + path.replace(/\/$/, ''), platform: 'SoundCloud' };
  if (host.endsWith('deezer.com')) {
    m = path.match(/(track|album|playlist|episode|show|artist)\/(\d+)/);
    if (m) return { kind: 'embed', src: `https://widget.deezer.com/widget/dark/${m[1]}/${m[2]}`, platform: 'Deezer', h: m[1] === 'track' ? 152 : 300 };
  }
  if (host === 'music.apple.com' || host === 'podcasts.apple.com') {
    const single = u.searchParams.get('i') || /\/song\//.test(path);
    return { kind: 'embed', src: `https://embed.${host}${path}${u.search}`, platform: 'Apple Music', h: single ? 175 : 360 };
  }
  if (host.endsWith('tidal.com')) {
    m = path.match(/(track|album|playlist|video|mix)\/([\w-]+)/);
    if (m) return { kind: 'embed', src: `https://embed.tidal.com/${m[1]}s/${m[2]}`, platform: 'Tidal', h: m[1] === 'track' ? 120 : 300 };
  }
  if (host === 'mixcloud.com') return { kind: 'embed', src: `https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&feed=${encodeURIComponent(path)}`, platform: 'Mixcloud', h: 120 };
  if (host.endsWith('bandcamp.com') && /\/EmbeddedPlayer\//i.test(path)) return { kind: 'embed', src: raw, platform: 'Bandcamp', h: 120 };
  if (/\.(mp3|ogg|oga|wav|m4a|aac|flac|opus|weba)$/i.test(path)) return { kind: 'audio', src: raw, platform: 'Arquivo de áudio' };
  return { kind: 'link', src: raw, platform: host };
}

function fallbackTitle(p, raw) {
  const kinds = { yt: 'Vídeo do YouTube', sc: 'Faixa do SoundCloud', sp: 'Spotify' };
  if (p.kind === 'sp') { const [, type] = p.src.split(':'); return 'Spotify · ' + ({ track: 'faixa', album: 'álbum', playlist: 'playlist', episode: 'episódio', show: 'podcast', artist: 'artista' }[type] || type); }
  if (p.kind === 'sc') return 'SoundCloud · ' + decodeURIComponent(p.src.split('/').slice(-1)[0]).replace(/-/g, ' ');
  return (kinds[p.kind] || p.platform) + (p.kind === 'yt' ? ' · ' + p.src : '');
}

async function fetchMeta(url) {
  try {
    const r = await fetch('api/oembed?url=' + encodeURIComponent(url));
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) return await r.json();
  } catch {}
  return {};
}

// ---------- carregamento das APIs dos players ----------
const scripts = {};
function loadScript(src) {
  return scripts[src] || (scripts[src] = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.async = true;
    s.onload = res; s.onerror = () => { delete scripts[src]; rej(new Error('Falha ao carregar ' + src)); };
    document.head.appendChild(s);
  }));
}
let ytReady = null;
function loadYT() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  return ytReady || (ytReady = new Promise(res => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev && prev(); res(window.YT); };
    loadScript('https://www.youtube.com/iframe_api');
  }));
}
let spReady = null;
function loadSpotify() {
  return spReady || (spReady = new Promise(res => {
    window.onSpotifyIframeApiReady = api => res(api);
    loadScript('https://open.spotify.com/embed/iframe-api/v1');
  }));
}
const loadSC = () => loadScript('https://w.soundcloud.com/player/api.js').then(() => window.SC);

// ---------- players ----------
// Interface comum: { sync: bool, ready, playing(), time(), dur(), play(), pause(), seek(s), vol(v), destroy(), onEnd }
async function createPlayer(t, box, startAt, app) {
  box.innerHTML = '';
  const holder = document.createElement('div');
  box.appendChild(holder);
  const P = { sync: true, ready: false, onEnd: null };

  if (t.kind === 'yt') {
    const YT = await loadYT();
    await new Promise(res => {
      P.yt = new YT.Player(holder, {
        width: '100%', height: '100%', videoId: t.src,
        playerVars: { autoplay: 0, playsinline: 1, start: Math.floor(startAt), rel: 0, modestbranding: 1 },
        events: {
          onReady: () => { P.ready = true; res(); },
          onStateChange: e => { if (e.data === 0) P.onEnd && P.onEnd(); },
          onError: e => {
            console.warn('YouTube erro', e.data);
            // 2 = id inválido, 5 = HTML5, 100 = removido, 101/150/153 = dono não permite tocar fora do YouTube
            if (![2, 100, 101, 150, 153].includes(e.data)) return;
            P.error = 'Esse vídeo não pode ser tocado fora do YouTube (o dono bloqueou). Pulando.';
            P.onEnd && P.onEnd(true); res();
          },
        },
      });
    });
    Object.assign(P, {
      playing: () => [1, 3].includes(P.yt.getPlayerState?.()),
      time: () => P.yt.getCurrentTime?.() ?? 0,
      dur: () => P.yt.getDuration?.() || 0,
      play: () => P.yt.playVideo?.(), pause: () => P.yt.pauseVideo?.(),
      seek: s => P.yt.seekTo?.(s, true),
      vol: v => { P.yt.setVolume?.(v); if (v > 0) P.yt.unMute?.(); else P.yt.mute?.(); },
      destroy: () => { try { P.yt.destroy(); } catch {} },
    });
  } else if (t.kind === 'sc') {
    const SC = await loadSC();
    const ifr = document.createElement('iframe');
    ifr.allow = 'autoplay'; ifr.width = '100%'; ifr.height = '100%'; ifr.style.border = '0';
    ifr.src = 'https://w.soundcloud.com/player/?url=' + encodeURIComponent(t.src) + '&auto_play=false&visual=true&show_comments=false';
    holder.replaceWith(ifr);
    const w = SC.Widget(ifr);
    let pos = 0, dur = 0, paused = true;
    await new Promise(res => {
      w.bind(SC.Widget.Events.READY, () => { P.ready = true; w.getDuration(d => { dur = d / 1000; }); res(); });
      setTimeout(res, 10000);
    });
    w.bind(SC.Widget.Events.PLAY_PROGRESS, e => { pos = e.currentPosition / 1000; });
    w.bind(SC.Widget.Events.PLAY, () => { paused = false; w.getDuration(d => { dur = d / 1000; }); });
    w.bind(SC.Widget.Events.PAUSE, () => { paused = true; });
    w.bind(SC.Widget.Events.FINISH, () => { paused = true; P.onEnd && P.onEnd(); });
    Object.assign(P, {
      playing: () => !paused, time: () => pos, dur: () => dur,
      play: () => w.play(), pause: () => w.pause(),
      seek: s => { pos = s; w.seekTo(s * 1000); }, vol: v => w.setVolume(v),
      destroy: () => {},
    });
  } else if (t.kind === 'sp') {
    const api = await loadSpotify();
    let pos = 0, dur = 0, paused = true, ended = false;
    await new Promise(res => {
      api.createController(holder, { uri: t.src, width: '100%', height: 152 }, c => {
        P.sp = c;
        c.addListener('ready', () => { P.ready = true; res(); });
        c.addListener('playback_update', e => {
          const d = e.data || {};
          pos = (d.position || 0) / 1000; dur = (d.duration || 0) / 1000; paused = !!d.isPaused;
          if (dur && !paused) ended = false;
          if (dur && paused && pos >= dur - 0.6 && !ended) { ended = true; P.onEnd && P.onEnd(); }
        });
      });
      setTimeout(res, 12000);
    });
    Object.assign(P, {
      playing: () => !paused, time: () => pos, dur: () => dur,
      play: () => (pos > 0 ? P.sp?.resume() : P.sp?.play()), pause: () => P.sp?.pause(),
      seek: s => { pos = s; P.sp?.seek(s); }, vol: () => {},
      destroy: () => { try { P.sp.destroy(); } catch {} },
      noVolume: true,
    });
  } else if (t.kind === 'audio') {
    let src = t.src;
    if (src.startsWith('asset:')) src = app.S().assets[src.slice(6)];
    if (!src) { P.waiting = true; return P; }
    const a = new Audio(src);
    a.preload = 'auto';
    a.crossOrigin = t.src.startsWith('asset:') ? null : 'anonymous';
    a.onended = () => P.onEnd && P.onEnd();
    a.onerror = () => { P.error = 'Não foi possível tocar esse arquivo.'; };
    holder.innerHTML = '<div class="mp-audio">🎧</div>';
    await new Promise(res => { a.onloadedmetadata = res; setTimeout(res, 8000); });
    P.ready = true;
    try { a.currentTime = startAt; } catch {}
    Object.assign(P, {
      audio: a,
      playing: () => !a.paused, time: () => a.currentTime, dur: () => a.duration || 0,
      play: () => a.play().catch(e => { if (e.name === 'NotAllowedError') P.blocked = true; }),
      pause: () => a.pause(), seek: s => { a.currentTime = s; }, vol: v => { a.volume = v / 100; a.muted = v === 0; },
      destroy: () => { a.pause(); a.src = ''; },
    });
  } else if (t.kind === 'embed') {
    const ifr = document.createElement('iframe');
    ifr.src = t.src; ifr.width = '100%'; ifr.height = String(t.h || 152); ifr.style.border = '0';
    ifr.allow = 'autoplay; encrypted-media; clipboard-write; fullscreen';
    ifr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-storage-access-by-user-activation');
    holder.replaceWith(ifr);
    Object.assign(P, { sync: false, ready: true, embed: true, playing: () => false, time: () => 0, dur: () => 0, play() {}, pause() {}, seek() {}, vol() {}, destroy() {} });
  } else {
    holder.innerHTML = `<a class="mp-link" href="${esc(t.src)}" target="_blank" rel="noopener">Abrir em ${esc(t.platform || 'nova aba')} ↗</a>`;
    Object.assign(P, { sync: false, ready: true, link: true, playing: () => false, time: () => 0, dur: () => 0, play() {}, pause() {}, seek() {}, vol() {}, destroy() {} });
  }
  return P;
}

// expande uma playlist do YouTube em faixas (lê os IDs com o próprio player)
async function expandYouTubeList(list) {
  const YT = await loadYT();
  const div = document.createElement('div');
  div.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;height:180px';
  document.body.appendChild(div);
  const ids = await new Promise(res => {
    let p, tries = 0;
    p = new YT.Player(div.appendChild(document.createElement('div')), {
      width: 320, height: 180, playerVars: { listType: 'playlist', list, autoplay: 0 },
      events: {
        onReady: () => {
          const tick = () => {
            const L = p.getPlaylist && p.getPlaylist();
            if (L && L.length) return res(L);
            if (++tries > 40) return res([]);
            setTimeout(tick, 250);
          };
          try { p.cuePlaylist({ listType: 'playlist', list }); } catch {}
          tick();
        },
        onError: () => res([]),
      },
    });
    setTimeout(() => res([]), 15000);
    div._p = () => p;
  });
  try { div._p().destroy(); } catch {}
  div.remove();
  return ids.slice(0, 150);
}

// ---------- módulo ----------
export function initMusic(app) {
  const S = () => app.S(), me = app.me;
  const M = () => S().music;
  const hostNow = () => Date.now() + (app.clockOffset || 0);
  const canControl = () => me.gm || M().djAll;
  let player = null, loadedId = null, loadingId = null, loadSeq = 0;
  let vol = lsGet('ml.musicVol', 60), muted = lsGet('ml.musicMute', false);
  let showVideo = lsGet('ml.musicVideo', false);
  let endedFor = null;

  const mini = document.getElementById('music-mini');
  const media = document.getElementById('mp-media');
  const tab = document.getElementById('music-body');

  const curTrack = () => M().queue.find(t => t.id === M().cur) || null;
  const expected = () => { const m = M(); return m.playing ? m.pos + Math.max(0, hostNow() - (m.at || 0)) / 1000 : m.pos; };
  const effVol = () => (muted ? 0 : vol);

  function destroy() { if (player) { try { player.destroy(); } catch {} } player = null; loadedId = null; media.innerHTML = ''; }

  async function sync() {
    if (!S()) return;
    const t = curTrack();
    if (!t) { if (loadedId || player) destroy(); renderMini(); return; }
    if (loadedId !== t.id && loadingId !== t.id) {
      destroy();
      loadingId = t.id;
      const seq = ++loadSeq;
      let p;
      try { p = await createPlayer(t, media, expected(), app); } catch (e) { console.warn(e); p = null; }
      if (seq !== loadSeq) { p && p.destroy(); return; }
      loadingId = null;
      if (!p || p.waiting) { media.innerHTML = '<div class="mp-audio">⏳ recebendo arquivo…</div>'; return; }
      player = p; loadedId = t.id; endedFor = null;
      player.onEnd = err => onEnded(t.id, err);
      player.vol(effVol());
      renderMini(); renderTab();
    }
    if (!player || !player.ready || !player.sync) return;
    if (player.playing() || !M().playing) mini.classList.remove('blocked');
    const want = expected();
    if (M().playing) {
      if (!player.playing()) { player.seek(want); player.play(); setTimeout(checkBlocked, 2500); }
      else if (Math.abs(player.time() - want) > 2.5 && (!player.dur() || want < player.dur())) player.seek(want);
    } else if (player.playing()) { player.pause(); player.seek(want); }
    // o Mestre avança a fila quando a faixa acaba (fallback para players sem evento de fim)
    if (me.gm && M().playing && player.dur() > 0 && want > player.dur() + 3) onEnded(t.id);
    renderProgress();
  }

  // só avisa se continuar parado depois de um tempo (evita alarme falso enquanto carrega)
  function checkBlocked() {
    const still = () => player && player.sync && M().playing && !player.playing();
    if (still()) setTimeout(() => { if (still()) mini.classList.add('blocked'); }, 3000);
  }

  function onEnded(id, err) {
    if (endedFor === id || M().cur !== id) return;
    endedFor = id;
    if (err && player && player.error) app.toast(player.error);
    if (!(me.gm || (canControl() && !app.online().includes(S().gmCid)))) return;
    if (err) {
      const Q = M().queue, i = Q.findIndex(t => t.id === id), n = Q[i + 1] || (M().loop ? Q[0] : null);
      if (!M().playing || !n || n.id === id) return set({ playing: false, pos: 0 });
    }
    next(true);
  }

  // ---------- controles ----------
  const set = patch => app.dispatch({ type: 'music.set', patch: { ...patch, at: hostNow() } });
  const curPos = () => (player && player.sync && player.ready ? player.time() : expected());
  function next(auto) {
    const Q = M().queue, i = Q.findIndex(t => t.id === M().cur);
    const n = Q[i + 1] || (M().loop ? Q[0] : null);
    if (auto && n && n.id === M().cur && Q.length === 1) return set({ pos: 0, playing: true });
    if (!n) return set({ playing: false, pos: 0 });
    set({ cur: n.id, pos: 0, playing: true });
  }
  function prev() {
    const Q = M().queue, i = Q.findIndex(t => t.id === M().cur);
    if (curPos() > 5 || i <= 0) return set({ pos: 0 });
    set({ cur: Q[i - 1].id, pos: 0, playing: true });
  }
  function toggle() {
    if (!canControl()) return app.toast('Só o Mestre controla a música agora.');
    if (!curTrack()) return;
    mini.classList.remove('blocked');
    if (M().playing) set({ playing: false, pos: curPos() });
    else set({ playing: true, pos: curPos() });
    // gesto do usuário: libera o áudio no navegador
    if (player && player.sync && !M().playing) { try { player.play(); } catch {} }
  }
  function playNow(id) {
    if (!canControl()) return app.toast('Só o Mestre controla a música agora.');
    set({ cur: id, pos: 0, playing: true });
  }

  async function addUrl(raw) {
    const p = parseMusicUrl(raw);
    if (!p) return app.toast('Link não reconhecido.');
    if (p.kind === 'ytlist') {
      app.toast('Lendo a playlist do YouTube…');
      const ids = await expandYouTubeList(p.src);
      if (!ids.length) return app.toast('Não consegui ler essa playlist (ela precisa ser pública ou não listada).');
      const metas = [];
      for (let i = 0; i < ids.length; i += 10) {
        metas.push(...await Promise.all(ids.slice(i, i + 10).map(id => fetchMeta('https://www.youtube.com/watch?v=' + id))));
      }
      const tracks = ids.map((id, i) => ({ id: uid('mt'), kind: 'yt', src: id, platform: 'YouTube', title: metas[i].title || 'YouTube ' + id, thumb: metas[i].thumb || `https://i.ytimg.com/vi/${id}/default.jpg`, by: me.cid }));
      for (let i = 0; i < tracks.length; i += 50) app.dispatch({ type: 'music.add', track: tracks.slice(i, i + 50) });
      return app.toast(`${tracks.length} faixas adicionadas.`);
    }
    const meta = p.kind === 'audio' ? {} : await fetchMeta(raw);
    const t = {
      id: uid('mt'), kind: p.kind, src: p.src, platform: p.platform, h: p.h,
      title: meta.title || (p.kind === 'audio' ? decodeURIComponent(raw.split('/').pop().split('?')[0]) : fallbackTitle(p, raw)),
      author: meta.author || '', thumb: meta.thumb || (p.kind === 'yt' ? `https://i.ytimg.com/vi/${p.src}/default.jpg` : ''),
      by: me.cid,
    };
    app.dispatch({ type: 'music.add', track: t });
    app.toast('Adicionada: ' + t.title);
  }

  async function addFile(file) {
    if (!file) return;
    if (!file.type.startsWith('audio/')) return app.toast('Escolha um arquivo de áudio.');
    if (file.size > 8 * 1024 * 1024) return app.toast('O arquivo pode ter no máximo 8 MB.');
    const data = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
    const id = uid('a');
    app.dispatch({ type: 'asset.add', id, data });
    app.dispatch({ type: 'music.add', track: { id: uid('mt'), kind: 'audio', src: 'asset:' + id, platform: 'Arquivo', title: file.name.replace(/\.[^.]+$/, ''), by: me.cid } });
  }

  // ---------- interface ----------
  const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const who = cid => (S().players[cid] && S().players[cid].name) || '—';

  // troca o ícone só quando ele muda (redesenhar a cada segundo faz cliques se perderem)
  function setIcon(btn, name) {
    if (btn.dataset.icon === name) return;
    btn.dataset.icon = name;
    btn.innerHTML = `<i data-lucide="${name}"></i>`;
  }
  function renderMini() {
    const t = curTrack();
    mini.hidden = !t;
    if (!t) return;
    mini.classList.toggle('video', showVideo || ['embed', 'sp', 'link'].includes(t.kind));
    mini.querySelector('.mp-title').textContent = t.title;
    mini.querySelector('.mp-sub').textContent = (t.platform || PLATFORM[t.kind] || '') + ' · ' + who(t.by);
    setIcon(mini.querySelector('[data-m=toggle]'), M().playing ? 'pause' : 'play');
    setIcon(mini.querySelector('[data-m=mute]'), muted ? 'volume-x' : 'volume-2');
    mini.querySelector('[data-m=video]').hidden = !(t.kind === 'yt' || t.kind === 'sc');
    mini.querySelector('[data-m=video]').classList.toggle('on', showVideo);
    mini.querySelector('.mp-note').textContent = t.kind === 'embed' ? `Dê o play no player do ${t.platform}: essa plataforma não deixa sincronizar.`
      : t.kind === 'sp' ? 'Spotify: quem está logado no Spotify ouve a faixa inteira; os outros ouvem 30 s de prévia.'
      : t.kind === 'link' ? 'Essa plataforma não permite tocar dentro de outros sites.' : '';
    const vs = mini.querySelector('[data-m=vol]');
    if (document.activeElement !== vs) vs.value = muted ? 0 : vol;
  }
  function renderProgress() {
    const bar = mini.querySelector('.mp-prog');
    const d = player && player.ready && player.sync ? player.dur() : 0;
    if (!d) { bar.hidden = true; return; }
    bar.hidden = false;
    const pos = Math.min(d, player.time());
    bar.querySelector('i').style.width = (pos / d * 100) + '%';
    bar.title = fmt(pos) + ' / ' + fmt(d);
    const tt = tab.querySelector('.mp-time'); if (tt) tt.textContent = fmt(pos) + ' / ' + fmt(d);
  }

  mini.querySelector('[data-m=toggle]').onclick = toggle;
  mini.querySelector('[data-m=next]').onclick = () => canControl() ? next() : app.toast('Só o Mestre controla a música agora.');
  mini.querySelector('[data-m=prev]').onclick = () => canControl() ? prev() : app.toast('Só o Mestre controla a música agora.');
  mini.querySelector('[data-m=mute]').onclick = () => { muted = !muted; lsSet('ml.musicMute', muted); player && player.vol(effVol()); renderMini(); };
  mini.querySelector('[data-m=vol]').oninput = e => { vol = Number(e.target.value); muted = false; lsSet('ml.musicVol', vol); lsSet('ml.musicMute', false); player && player.vol(effVol()); renderMini(); };
  mini.querySelector('[data-m=video]').onclick = () => { showVideo = !showVideo; lsSet('ml.musicVideo', showVideo); renderMini(); };
  mini.querySelector('[data-m=min]').onclick = () => mini.classList.toggle('min');
  mini.querySelector('.mp-unblock').onclick = () => { mini.classList.remove('blocked'); if (player) { player.vol(effVol()); player.seek(expected()); player.play(); } };
  mini.querySelector('.mp-prog').onclick = e => {
    if (!canControl() || !player || !player.dur()) return;
    const r = e.currentTarget.getBoundingClientRect();
    set({ pos: (e.clientX - r.left) / r.width * player.dur() });
  };

  function renderTab() {
    if (!tab || !S()) return;
    const m = M(), t = curTrack(), ctl = canControl();
    if (tab.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { renderQueue(); return; }
    tab.innerHTML = `
      <div class="mp-now">
        ${t && t.thumb ? `<img src="${esc(t.thumb)}" alt="">` : '<div class="mp-cover">🎵</div>'}
        <div class="grow"><b>${t ? esc(t.title) : 'Nada tocando'}</b><div class="hint">${t ? esc((t.platform || '') + (t.author ? ' · ' + t.author : '') + ' · por ' + who(t.by)) : 'Adicione uma música ou playlist abaixo.'}</div>
        <div class="hint mp-time"></div></div>
      </div>
      <div class="row mp-ctl">
        <button class="small" data-x="prev" ${ctl ? '' : 'disabled'}>⏮</button>
        <button class="small primary" data-x="toggle" ${ctl ? '' : 'disabled'}>${m.playing ? '⏸ Pausar' : '▶ Tocar'}</button>
        <button class="small" data-x="next" ${ctl ? '' : 'disabled'}>⏭</button>
      </div>
      ${me.gm ? `<label class="inline"><input type="checkbox" data-x="djAll" ${m.djAll ? 'checked' : ''}> Todos podem controlar a música</label>
      <label class="inline"><input type="checkbox" data-x="loop" ${m.loop ? 'checked' : ''}> Repetir a fila</label>` : (ctl ? '' : '<p class="hint">O Mestre está controlando a música. Você ainda pode sugerir faixas.</p>')}
      <h3>Adicionar à fila</h3>
      <form class="mp-add"><input placeholder="Cole o link: música, álbum ou playlist" data-x="url"><button class="primary small">+</button></form>
      <label class="file-btn small" style="margin-top:6px">📁 Enviar arquivo de áudio (até 8 MB)<input type="file" accept="audio/*" data-x="file"></label>
      <p class="hint">YouTube, YouTube Music, SoundCloud, Spotify e arquivos de áudio tocam sincronizados para todos. Deezer, Apple Music, Tidal e Mixcloud aparecem como player embutido. Amazon Music e outras abrem em nova aba.</p>
      <div class="tab-head"><h3>Fila (${m.queue.length})</h3>${me.gm && m.queue.length ? '<button class="small danger" data-x="clear">Limpar</button>' : ''}</div>
      <div class="mp-queue"></div>`;
    renderQueue();
    const X = k => tab.querySelector(`[data-x=${k}]`);
    X('prev').onclick = () => prev(); X('next').onclick = () => next(); X('toggle').onclick = toggle;
    if (X('djAll')) X('djAll').onchange = e => app.dispatch({ type: 'music.set', patch: { djAll: e.target.checked } });
    if (X('loop')) X('loop').onchange = e => app.dispatch({ type: 'music.set', patch: { loop: e.target.checked } });
    if (X('clear')) X('clear').onclick = () => confirm('Limpar a fila de músicas?') && app.dispatch({ type: 'music.clear' });
    tab.querySelector('.mp-add').onsubmit = e => { e.preventDefault(); const v = X('url').value; X('url').value = ''; if (v.trim()) addUrl(v); };
    X('file').onchange = e => { addFile(e.target.files[0]); e.target.value = ''; };
    renderProgress();
  }
  function renderQueue() {
    const box = tab.querySelector('.mp-queue'); if (!box) return;
    const m = M();
    box.innerHTML = m.queue.length ? m.queue.map((t, i) => `
      <div class="item mp-item ${t.id === m.cur ? 'current' : ''}" data-id="${t.id}">
        <span class="mp-n">${t.id === m.cur && m.playing ? '🔊' : i + 1}</span>
        <span class="grow" title="${esc(t.title)}">${ICON[t.kind] || '🎶'} ${esc(t.title)}<br><span class="hint">${esc(t.platform || '')} · ${esc(who(t.by))}</span></span>
        <button class="small" data-a="play" title="Tocar agora">▶</button>
        ${me.gm || t.by === me.cid || m.djAll ? '<button class="small danger" data-a="del" title="Tirar da fila">✕</button>' : ''}
      </div>`).join('') : '<p class="hint">A fila está vazia.</p>';
    box.querySelectorAll('.mp-item').forEach(el => el.querySelectorAll('button').forEach(b => b.onclick = () => {
      if (b.dataset.a === 'play') playNow(el.dataset.id);
      else app.dispatch({ type: 'music.remove', id: el.dataset.id, at: hostNow() });
    }));
  }

  setInterval(sync, 1500);
  setInterval(renderProgress, 1000);

  return {
    refresh() { renderTab(); renderMini(); sync(); },
    onOp() { renderTab(); renderMini(); sync(); },
    assetArrived() { if (!player && curTrack()) { loadingId = null; sync(); } },
    addUrl,
    volInfo: () => !player ? 'sem player' : player.audio ? `audio volume=${player.audio.volume.toFixed(2)} muted=${player.audio.muted}` : player.yt ? `yt volume=${player.yt.getVolume?.()} muted=${player.yt.isMuted?.()}` : 'outro',
    debug: () => ({ loaded: loadedId, kind: player && player.kind, ready: !!(player && player.ready), playing: !!(player && player.ready && player.playing()), time: player && player.ready ? player.time() : null, expected: expected() }),
  };
}
