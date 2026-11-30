// GET /api/oembed?url=... -> { title, author, thumb }
// Busca o título e a capa de um link de música (YouTube, SoundCloud, Spotify, Deezer, Mixcloud, Vimeo, Tidal).
const PROVIDERS = [
  [/(^|\.)youtube\.com$|^youtu\.be$/, u => `https://www.youtube.com/oembed?format=json&url=${u}`],
  [/(^|\.)soundcloud\.com$/, u => `https://soundcloud.com/oembed?format=json&url=${u}`],
  [/^open\.spotify\.com$/, u => `https://open.spotify.com/oembed?url=${u}`],
  [/(^|\.)deezer\.com$/, u => `https://api.deezer.com/oembed?format=json&url=${u}`],
  [/(^|\.)mixcloud\.com$/, u => `https://www.mixcloud.com/oembed/?format=json&url=${u}`],
  [/(^|\.)vimeo\.com$/, u => `https://vimeo.com/api/oembed.json?url=${u}`],
  [/(^|\.)tidal\.com$/, u => `https://oembed.tidal.com/?url=${u}`],
];

module.exports = async (req, res) => {
  let url;
  try { url = new URL(String(req.query.url || '')); } catch { return res.status(400).json({ error: 'url inválida' }); }
  if (!/^https?:$/.test(url.protocol)) return res.status(400).json({ error: 'url inválida' });
  const host = url.hostname.replace(/^(www|m)\./, '');
  const p = PROVIDERS.find(([re]) => re.test(host));
  if (!p) return res.status(200).json({});
  try {
    const r = await fetch(p[1](encodeURIComponent(url.href)), { signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'MesaLivre/1.0' } });
    if (!r.ok) return res.status(200).json({});
    const j = await r.json();
    res.setHeader('Cache-Control', 'public, s-maxage=86400, max-age=3600');
    return res.status(200).json({
      title: String(j.title || '').slice(0, 200),
      author: String(j.author_name || '').slice(0, 120),
      thumb: /^https:\/\//.test(j.thumbnail_url || '') ? j.thumbnail_url : '',
    });
  } catch {
    return res.status(200).json({});
  }
};
