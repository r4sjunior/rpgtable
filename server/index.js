// Servidor de tempo real da Mesa Livre (para rodar no Render ou em qualquer host Node).
// - /ws: retransmite as mensagens entre o navegador do Mestre e os jogadores (o Mestre continua sendo a autoridade).
//   Bem mais estável que P2P: não depende de NAT nem do servidor público do PeerJS.
// - /peerjs: servidor de sinalização próprio para a voz (WebRTC).
// - /health: usado para "acordar" o servidor no plano gratuito.
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { ExpressPeerServer } = require('peer');

const PORT = process.env.PORT || 10000;
const ALLOWED = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const MAX_MSG = 32 * 1024 * 1024;

const app = express();
const server = http.createServer(app);

const originOk = o => !ALLOWED.length || !o || ALLOWED.some(a => a === o || (a.startsWith('*.') && o.endsWith(a.slice(1))));
app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && originOk(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); }
  next();
});
app.get('/', (req, res) => res.type('text').send('Mesa Livre: servidor de tempo real no ar.'));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) }));

// sinalização da voz
const peerServer = ExpressPeerServer(server, { path: '/', proxied: true, alive_timeout: 60000, allow_discovery: false });
app.use('/peerjs', peerServer);

// ---------- salas ----------
// rooms: code -> { host: ws, clients: Map<id, ws>, seq }
const rooms = new Map();
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG, perMessageDeflate: false });

// o PeerServer e o /ws dividem a mesma porta: roteia cada upgrade para o servidor certo
const peerUpgrade = server.listeners('upgrade').slice();
server.removeAllListeners('upgrade');
server.on('upgrade', (req, socket, head) => {
  const url = req.url || '';
  if (url.startsWith('/ws')) {
    if (!originOk(req.headers.origin)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  } else peerUpgrade.forEach(fn => fn.call(server, req, socket, head));
});

const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const CODE = /^[A-Z0-9]{6}$/;

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    ws.alive = true;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'ping': return send(ws, { t: 'pong' });
      case 'host': {
        const code = String(m.code || '').toUpperCase();
        if (!CODE.test(code)) return send(ws, { t: 'error', reason: 'código inválido' });
        const r = rooms.get(code);
        if (r && r.host && r.host !== ws && r.host.readyState === 1 && r.key !== m.key) return send(ws, { t: 'error', reason: 'in-use' });
        if (r && r.host && r.host !== ws) { try { r.host.close(4000, 'substituído'); } catch {} }
        const room = r || { clients: new Map(), seq: 0 };
        room.host = ws; room.key = m.key;
        rooms.set(code, room);
        ws.role = 'host'; ws.code = code;
        send(ws, { t: 'hosted', code });
        // avisa quem estava esperando que o Mestre voltou
        for (const c of room.clients.values()) send(c, { t: 'host-back' });
        return;
      }
      case 'join': {
        const code = String(m.code || '').toUpperCase();
        const room = rooms.get(code);
        if (!room || !room.host || room.host.readyState !== 1) return send(ws, { t: 'no-room' });
        const id = 'c' + (++room.seq).toString(36) + Math.random().toString(36).slice(2, 6);
        room.clients.set(id, ws);
        ws.role = 'client'; ws.code = code; ws.id = id;
        send(ws, { t: 'joined', id });
        send(room.host, { t: 'conn', id });
        return;
      }
      case 'to': { // Mestre -> jogador
        if (ws.role !== 'host') return;
        const room = rooms.get(ws.code);
        const c = room && room.clients.get(m.id);
        if (c) send(c, JSON.stringify({ t: 'msg', d: m.d }));
        return;
      }
      case 'kick': {
        if (ws.role !== 'host') return;
        const room = rooms.get(ws.code), c = room && room.clients.get(m.id);
        if (c) c.close(4001, 'recusado');
        return;
      }
      case 'msg': { // jogador -> Mestre
        if (ws.role !== 'client') return;
        const room = rooms.get(ws.code);
        if (room && room.host) send(room.host, JSON.stringify({ t: 'from', id: ws.id, d: m.d }));
        return;
      }
    }
  });
  ws.on('close', () => {
    const room = ws.code && rooms.get(ws.code);
    if (!room) return;
    if (ws.role === 'client') {
      room.clients.delete(ws.id);
      send(room.host, { t: 'close', id: ws.id });
    } else if (ws.role === 'host' && room.host === ws) {
      room.host = null;
      for (const c of room.clients.values()) send(c, { t: 'host-gone' });
      // sala sem Mestre por 10 min é descartada
      room.gone = setTimeout(() => { if (!room.host) { for (const c of room.clients.values()) c.close(); rooms.delete(ws.code); } }, 600000);
    }
    if (!room.host && !room.clients.size) rooms.delete(ws.code);
  });
});

// derruba conexões mortas (celular que perdeu sinal etc.)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch {}
  }
}, 30000);

server.listen(PORT, () => console.log('Mesa Livre realtime na porta ' + PORT));

// Mantém o serviço acordado no plano grátis do Render (ele dorme após 15 min sem acesso externo).
// A chamada passa pelo endereço público, então conta como acesso. 750 h/mês cobrem um serviço o mês todo.
const SELF = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
if (SELF && process.env.KEEPALIVE !== 'off') {
  setInterval(() => { fetch(SELF.replace(/\/$/, '') + '/health').catch(() => {}); }, 10 * 60 * 1000);
}
