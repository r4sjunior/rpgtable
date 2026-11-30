// POST /api/discord { url, payload } -> repassa a mensagem para um webhook do Discord.
// O navegador do Mestre usa isto para mandar rolagens e resultados de combate para um canal do Discord.
const HOOK = /^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'use POST' });
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'origem não permitida' });
  const { url, payload } = req.body || {};
  if (!HOOK.test(String(url || ''))) return res.status(400).json({ error: 'webhook do Discord inválido' });
  const p = payload || {};
  const body = {
    username: String(p.username || 'Mesa Livre').slice(0, 80),
    avatar_url: /^https:\/\//.test(p.avatar_url || '') ? p.avatar_url : undefined,
    content: p.content ? String(p.content).slice(0, 1900) : undefined,
    embeds: Array.isArray(p.embeds) ? p.embeds.slice(0, 3) : undefined,
    allowed_mentions: { parse: [] },
  };
  try {
    const r = await fetch(url + '?wait=false', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
    });
    return res.status(r.ok ? 200 : 502).json({ ok: r.ok, status: r.status });
  } catch (e) {
    return res.status(502).json({ ok: false, error: 'falha ao falar com o Discord' });
  }
};
