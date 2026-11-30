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

function makePeer(id) {
  // eslint-disable-next-line no-undef
  return new Peer(id, { config: iceConfig(), debug: 1 });
}

// ---------------- MESTRE ----------------
export class Host {
  constructor({ code, onMessage, onJoin, onLeave, onStatus }) {
    Object.assign(this, { code, onMessage, onJoin, onLeave, onStatus });
    this.conns = new Map(); // cid -> conn
    this.attempts = 0;
    this.start();
  }
  start() {
    this.peer = makePeer(PREFIX + this.code);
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
    let cid = null;
    conn.on('data', data => {
      if (!data || typeof data !== 'object') return;
      if (data.t === 'hello') {
        cid = String(data.cid || '').slice(0, 40);
        if (!cid) return conn.close();
        const old = this.conns.get(cid);
        if (old && old !== conn) old.close();
        this.conns.set(cid, conn);
        this.onJoin(cid, data, conn);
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
  constructor({ code, hello, onMessage, onStatus, onFail }) {
    Object.assign(this, { code, hello, onMessage, onStatus, onFail });
    this.everConnected = false;
    this.closed = false;
    this.peer = makePeer();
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
    conn.on('open', () => {
      clearTimeout(timer);
      this.everConnected = true;
      this.onStatus('ok', 'Conectado');
      conn.send({ t: 'hello', ...this.hello });
    });
    conn.on('data', d => this.onMessage(d));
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
