// GET /api/config: configuração pública do site (a chave publicável do Clerk é pública por natureza).
module.exports = (req, res) => {
  const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || process.env.CLERK_PUBLISHABLE_KEY || '';
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
  res.status(200).json({ clerkPublishableKey: key || null, realtimeUrl: process.env.REALTIME_URL || null });
};
