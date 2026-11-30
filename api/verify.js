// POST /api/verify { token } -> { userId, name, image }
// Usado pelo navegador do Mestre para confirmar a identidade de quem entra na sala.
// Valida o token de sessão do Clerk (RS256) com as chaves públicas (JWKS) da instância,
// confere emissor, validade e origem, e busca nome/foto na API do Clerk.
const crypto = require('node:crypto');

let jwks = null, jwksAt = 0;

function frontendApi() {
  const pk = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || process.env.CLERK_PUBLISHABLE_KEY || '';
  return Buffer.from(pk.replace(/^pk_(test|live)_/, ''), 'base64').toString('utf8').replace(/\$$/, '');
}

async function getKeys(force) {
  if (!force && jwks && Date.now() - jwksAt < 3600_000) return jwks;
  const r = await fetch(`https://${frontendApi()}/.well-known/jwks.json`);
  if (!r.ok) throw new Error('jwks ' + r.status);
  jwks = (await r.json()).keys || [];
  jwksAt = Date.now();
  return jwks;
}

const b64json = s => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

async function verifyToken(token, origin) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('token malformado');
  const header = b64json(parts[0]), payload = b64json(parts[1]);
  if (header.alg !== 'RS256') throw new Error('algoritmo inválido');
  let key = (await getKeys()).find(k => k.kid === header.kid);
  if (!key) key = (await getKeys(true)).find(k => k.kid === header.kid);
  if (!key) throw new Error('chave desconhecida');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('assinatura inválida');
  const now = Math.floor(Date.now() / 1000), skew = 30;
  if (payload.exp && payload.exp < now - skew) throw new Error('token expirado');
  if (payload.nbf && payload.nbf > now + skew) throw new Error('token ainda não válido');
  if (payload.iss !== `https://${frontendApi()}`) throw new Error('emissor inválido');
  if (payload.azp && origin && payload.azp !== origin) throw new Error('origem inválida');
  if (!payload.sub) throw new Error('sem usuário');
  return payload;
}

async function getUser(id) {
  const secret = process.env.CLERK_SECRET_KEY;
  if (!secret) return {};
  try {
    const r = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${secret}` } });
    if (!r.ok) return {};
    const u = await r.json();
    const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username ||
      (u.email_addresses && u.email_addresses[0] && u.email_addresses[0].email_address.split('@')[0]) || null;
    return { name, image: u.image_url || null };
  } catch { return {}; }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'use POST' });
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const payload = await verifyToken(body.token, req.headers.origin);
    const user = await getUser(payload.sub);
    res.status(200).json({ userId: payload.sub, ...user });
  } catch (e) {
    res.status(401).json({ error: e.message || 'não autorizado' });
  }
};
