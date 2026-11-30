// Rede P2P via PeerJS (WebRTC). O Mestre abre a sala com um ID fixo derivado do código;
// os jogadores se conectam diretamente a ele. A sinalização usa o servidor público e gratuito do PeerJS;
// os dados (tokens, chat, imagens) trafegam direto entre os navegadores.

const PREFIX = 'mesalivre-v2-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomCode() {
  let s = '';
  const b = new Uint8Array(6); crypto.getRandomValues(b);
  for (const x of b) s += ALPHABET[x % ALPHABET.length];
  return s;
}

function iceConfig() {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  try {
    const t = JSON.parse(localStorage.getItem('ml.turn') || 'null');
    if (t && t.url) servers.push({ urls: t.url, username: t.user || undefined, credential: t.pass || undefined });
  } catch {}
  return { iceServers: servers };
}

// Servidor próprio (Render): retransmite a sala e faz a sinalização da voz.
let RT = null;
export function setRealtime(url) { RT = url ? url.replace(/\/$/, '') : null; }
export const realtimeOn = () => !!RT;

// acorda o servidor (no plano grátis ele dorme depois de 15 min sem uso)
export async function wakeServer(url, ms = 75000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const h = url.replace(/\/$/, '') + '/health';
    try {
      const r = await fetch(h, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (r.ok && (await r.json()).ok) return true;
      if (r.status === 404 || r.status === 401 || r.status === 403) return false; // não existe: nem espera
    } catch (e) {
      // o navegador esconde respostas de outro site sem CORS: se o endereço respondeu, não é o nosso servidor
      if (e.name !== 'TimeoutError') {
        try { await fetch(h, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(15000) }); return false; } catch {}
      }
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  return false;
}

function makePeer(id) {
  const opts = { config: iceConfig(), debug: 1 };
  if (RT) {
    const u = new URL(RT);
    Object.assign(opts, { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), secure: u.protocol === 'https:', path: '/peerjs' });
  }
  // eslint-disable-next-line no-undef
  return new Peer(id, opts);
}

// peer só para a voz (no modo servidor os dados não passam por WebRTC)
function voicePeer() {
  const p = makePeer();
  p.on('disconnected', () => setTimeout(() => { if (!p.destroyed) p.reconnect(); }, 2000));
  p.on('error', e => console.warn('voz/peer', e.type));
  return p;
}
const peerReady = (p, ms = 6000) => (p.id ? Promise.resolve(p.id) : new Promise(res => { p.once('open', res); setTimeout(() => res(p.id || null), ms); }));

// WebSocket com reconexão e keep-alive
class Socket {
  constructor(onOpen, onMsg, onDown) {
    Object.assign(this, { onOpen, onMsg, onDown });
    this.closed = false; this.tries = 0;
    this.open();
  }
  open() {
    if (this.closed) return;
    const ws = this.ws = new WebSocket(RT.replace(/^http/, 'ws') + '/ws');
    ws.onopen = () => { this.tries = 0; this.onOpen(); };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.t !== 'pong') this.onMsg(m); };
    ws.onclose = () => {
      if (this.ws !== ws || this.closed) return;
      this.onDown();
      setTimeout(() => this.open(), Math.min(10000, 1000 * 2 ** this.tries++));
    };
    ws.onerror = () => {};
    clearInterval(this.ka);
    this.ka = setInterval(() => this.send({ t: 'ping' }), 25000);
  }
  send(o) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; } return false; }
  reopen() { const old = this.ws; this.ws = null; try { old.close(); } catch {} setTimeout(() => this.open(), 300); }
  close() { this.closed = true; clearInterval(this.ka); try { this.ws.close(); } catch {} }
}

// ---------------- MESTRE (servidor) ----------------
export class WsHost {
  constructor({ code, onMessage, onJoin, onLeave, onStatus, verify }) {
    Object.assign(this, { code, onMessage, onJoin, onLeave, onStatus, mode: 'servidor' });
    this.verify = verify || (async hello => ({ ...hello, cid: String(hello.cid || '').slice(0, 40) }));
    this.conns = new Map(); // cid -> id da conexão
    this.byId = new Map();  // id -> cid
    let key = localStorage.getItem('ml.hostKey.' + code);
    if (!key) { key = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('ml.hostKey.' + code, key); }
    this.peer = voicePeer();
    this.sock = new Socket(
      () => this.sock.send({ t: 'host', code, key }),
      m => this.handle(m),
      () => { this.onStatus('warn', 'Reconectando ao servidor…'); for (const cid of [...this.conns.keys()]) this.drop(cid); },
    );
  }
  handle(m) {
    if (m.t === 'hosted') return this.onStatus('ok', 'Sala aberta');
    if (m.t === 'error') { this.sock.close(); return this.onStatus('bad', m.reason === 'in-use' ? 'Esse código de sala está em uso. Crie uma sala nova.' : m.reason); }
    if (m.t === 'close') { const cid = this.byId.get(m.id); this.byId.delete(m.id); if (cid && this.conns.get(cid) === m.id) { this.conns.delete(cid); this.onLeave(cid); } return; }
    if (m.t !== 'from') return;
    const d = m.d, id = m.id;
    if (!d || typeof d !== 'object') return;
    if (d.t === 'hello') {
      if (this.byId.has(id)) return;
      this.byId.set(id, null);
      this.verify(d).then(who => {
        if (!who || !who.cid) throw new Error('Entrada recusada.');
        const cid = who.cid, old = this.conns.get(cid);
        if (old && old !== id) { this.sock.send({ t: 'kick', id: old }); this.byId.delete(old); }
        this.conns.set(cid, id); this.byId.set(id, cid);
        this.onJoin(cid, who, { peer: typeof d.peer === 'string' ? d.peer.slice(0, 64) : null });
      }).catch(e => {
        this.sock.send({ t: 'to', id, d: { t: 'denied', reason: e.message || 'Entrada recusada.' } });
        setTimeout(() => this.sock.send({ t: 'kick', id }), 500);
        this.byId.delete(id);
      });
      return;
    }
    const cid = this.byId.get(id);
    if (cid) this.onMessage(cid, d);
  }
  drop(cid) { const id = this.conns.get(cid); this.conns.delete(cid); this.byId.delete(id); this.onLeave(cid); }
  send(cid, msg) { const id = this.conns.get(cid); if (id) this.sock.send({ t: 'to', id, d: msg }); }
  broadcast(msg, except) { for (const [cid] of this.conns) if (cid !== except) this.send(cid, msg); }
  online() { return [...this.conns.keys()]; }
  destroy() { this.sock.close(); this.peer.destroy(); }
}

// ---------------- JOGADOR (servidor) ----------------
export class WsClient {
  constructor({ code, hello, onMessage, onStatus, onFail, onNoRoom }) {
    Object.assign(this, { code, hello, onMessage, onStatus, onFail, onNoRoom, mode: 'servidor' });
    this.everConnected = false;
    this.peer = voicePeer();
    this.sock = new Socket(
      () => { this.onStatus('warn', 'Entrando na sala…'); this.sock.send({ t: 'join', code }); },
      m => this.handle(m),
      () => this.onStatus('bad', 'Conexão perdida, reconectando…'),
    );
  }
  async handle(m) {
    if (m.t === 'no-room') {
      if (!this.everConnected && this.onNoRoom) { this.destroy(); return this.onNoRoom(); }
      this.onStatus('warn', 'Esperando o Mestre voltar…');
      return setTimeout(() => this.sock.send({ t: 'join', code: this.code }), 3000);
    }
    if (m.t === 'joined') {
      this.everConnected = true;
      await peerReady(this.peer);
      const h = typeof this.hello === 'function' ? await this.hello() : this.hello;
      this.sock.send({ t: 'msg', d: { t: 'hello', ...h, peer: this.peer.id || null } });
      return this.onStatus('ok', 'Conectado');
    }
    if (m.t === 'host-gone') return this.onStatus('warn', 'O Mestre caiu. Esperando ele voltar…');
    if (m.t === 'host-back') return this.sock.reopen();
    if (m.t === 'msg') {
      const d = m.d;
      if (d && d.t === 'denied') { this.destroy(); this.onFail(d.reason || 'Entrada recusada pelo Mestre.'); return; }
      this.onMessage(d);
    }
  }
  send(msg) { this.sock.send({ t: 'msg', d: msg }); }
  destroy() { this.sock.close(); this.peer.destroy(); }
}

// ---------------- P2P (reserva, sem servidor) ----------------
function makeP2PPeer(id) {
  // eslint-disable-next-line no-undef
  return new Peer(id, { config: iceConfig(), debug: 1 });
}

// ---------------- MESTRE ----------------
export class Host {
  get mode() { return 'P2P'; }
  constructor({ code, onMessage, onJoin, onLeave, onStatus, verify }) {
    // verify(hello) -> Promise<{ cid, name, ... }> ; lança erro para recusar a entrada
    Object.assign(this, { code, onMessage, onJoin, onLeave, onStatus });
    this.verify = verify || (async hello => ({ ...hello, cid: String(hello.cid || '').slice(0, 40) }));
    this.conns = new Map(); // cid -> conn
    this.attempts = 0;
    this.start();
  }
  start() {
    this.peer = makeP2PPeer(PREFIX + this.code);
    this.peer.on('open', () => { this.attempts = 0; this.onStatus('ok', 'Sala aberta'); });
    this.peer.on('connection', conn => this.accept(conn));
    this.peer.on('disconnected', () => {
      this.onStatus('warn', 'Reconectando ao servidor de sinalização…');
      setTimeout(() => { if (!this.peer.destroyed) this.peer.reconnect(); }, 1500);
    });
    this.peer.on('error', err => {
      if (err.type === 'unavailable-id') {
        // ID ainda preso no servidor (recarregou a página rápido). Tenta de novo.
        this.peer.destroy();
        if (++this.attempts < 8) {
          this.onStatus('warn', 'Liberando a sala… tentativa ' + this.attempts);
          setTimeout(() => this.start(), 2500);
        } else this.onStatus('bad', 'Esse código de sala está em uso. Crie uma sala nova.');
      } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
        this.onStatus('warn', 'Sem conexão com a sinalização, tentando de novo…');
      } else console.warn('peer error', err);
    });
  }
  accept(conn) {
    let cid = null, checking = false;
    conn.on('data', async data => {
      if (!data || typeof data !== 'object') return;
      if (data.t === 'hello') {
        if (cid || checking) return;
        checking = true;
        let who;
        try { who = await this.verify(data); } catch (e) {
          try { conn.send({ t: 'denied', reason: e.message || 'Entrada recusada.' }); } catch {}
          setTimeout(() => conn.close(), 500);
          return;
        } finally { checking = false; }
        if (!who || !who.cid) return conn.close();
        cid = who.cid;
        const old = this.conns.get(cid);
        if (old && old !== conn) old.close();
        this.conns.set(cid, conn);
        this.onJoin(cid, who, conn);
        return;
      }
      if (cid) this.onMessage(cid, data);
    });
    conn.on('close', () => { if (cid && this.conns.get(cid) === conn) { this.conns.delete(cid); this.onLeave(cid); } });
    conn.on('error', () => {});
  }
  send(cid, msg) { const c = this.conns.get(cid); if (c && c.open) { try { c.send(msg); } catch (e) { console.warn(e); } } }
  broadcast(msg, except) { for (const [cid] of this.conns) if (cid !== except) this.send(cid, msg); }
  online() { return [...this.conns.keys()]; }
  destroy() { this.peer && this.peer.destroy(); }
}

// ---------------- JOGADOR ----------------
export class Client {
  get mode() { return 'P2P'; }
  // hello pode ser um objeto ou uma função assíncrona (para buscar um token de login novo a cada conexão)
  constructor({ code, hello, onMessage, onStatus, onFail }) {
    Object.assign(this, { code, hello, onMessage, onStatus, onFail });
    this.everConnected = false;
    this.closed = false;
    this.peer = makeP2PPeer();
    this.peer.on('open', () => this.connect());
    this.peer.on('disconnected', () => { if (!this.closed) setTimeout(() => !this.peer.destroyed && this.peer.reconnect(), 1500); });
    this.peer.on('error', err => {
      if (err.type === 'peer-unavailable') {
        if (!this.everConnected) { this.onFail('Sala não encontrada. Confira o código e se o Mestre está com a mesa aberta.'); this.destroy(); }
        else this.retry();
      } else console.warn('peer error', err);
    });
  }
  connect() {
    if (this.closed) return;
    this.onStatus('warn', 'Conectando…');
    const conn = this.peer.connect(PREFIX + this.code, { reliable: true });
    this.conn = conn;
    const timer = setTimeout(() => { if (!conn.open) { conn.close(); this.retry(); } }, 12000);
    conn.on('open', async () => {
      clearTimeout(timer);
      this.everConnected = true;
      this.onStatus('ok', 'Conectado');
      const h = typeof this.hello === 'function' ? await this.hello() : this.hello;
      conn.send({ t: 'hello', ...h });
    });
    conn.on('data', d => {
      if (d && d.t === 'denied') { this.destroy(); this.onFail(d.reason || 'Entrada recusada pelo Mestre.'); return; }
      this.onMessage(d);
    });
    conn.on('close', () => { clearTimeout(timer); if (!this.closed) { this.onStatus('bad', 'Conexão perdida, reconectando…'); this.retry(); } });
    conn.on('error', () => {});
  }
  retry() {
    if (this.closed || this.retrying) return;
    this.retrying = true;
    setTimeout(() => { this.retrying = false; this.connect(); }, 3000);
  }
  send(msg) { if (this.conn && this.conn.open) { try { this.conn.send(msg); } catch (e) { console.warn(e); } } }
  destroy() { this.closed = true; this.peer && this.peer.destroy(); }
}
