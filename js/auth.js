// Login com Clerk (opcional): ativado quando /api/config devolve uma chave publicável.
// Sem chave (ex.: rodando local com servidor estático), a mesa funciona no modo convidado.

const CLERK_JS = '6'; // versão principal do @clerk/clerk-js
const CLERK_UI = '1'; // versão principal do @clerk/ui
const LOCALIZATIONS = 'https://cdn.jsdelivr.net/npm/@clerk/localizations@4.28.0/+esm';
const APP_NAME = 'Mesa Livre';

// troca o nome do app do Clerk pelo nome da mesa em todos os textos da tela de login
function brand(obj) {
  if (typeof obj === 'string') return obj.replaceAll('{{applicationName}}', APP_NAME);
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const k in obj) out[k] = brand(obj[k]);
  return out;
}

let clerk = null;

function loadScript(src, attrs = {}) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.async = true; s.crossOrigin = 'anonymous';
    Object.entries(attrs).forEach(([k, v]) => s.setAttribute(k, v));
    s.onload = res; s.onerror = () => rej(new Error('Falha ao carregar ' + src));
    document.head.appendChild(s);
  });
}

const appearance = {
  variables: {
    colorPrimary: '#d9a441', colorBackground: '#181922', colorText: '#ece5d6',
    colorTextSecondary: '#9b958a', colorInputBackground: '#0f1016', colorInputText: '#ece5d6',
    colorNeutral: '#ece5d6', colorTextOnPrimaryBackground: '#22170a', borderRadius: '10px',
    fontFamily: '"Alegreya Sans", system-ui, "Segoe UI", Roboto, sans-serif', fontSize: '15px',
  },
  elements: {
    headerTitle: { fontFamily: 'Cinzel, Georgia, serif', letterSpacing: '.04em' },
    cardBox: { boxShadow: '0 20px 60px rgba(0,0,0,.5)', border: '1px solid #3a3322' },
  },
};

export async function initAuth() {
  let key = null;
  try {
    const r = await fetch('api/config', { cache: 'no-store' });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) key = (await r.json()).clerkPublishableKey;
  } catch {}
  if (!key) return null;

  const fapi = atob(key.replace(/^pk_(test|live)_/, '')).replace(/\$$/, '');
  // clerk-js v6: o núcleo e os componentes visuais (@clerk/ui) são pacotes separados
  const [, , loc] = await Promise.all([
    loadScript(`https://${fapi}/npm/@clerk/clerk-js@${CLERK_JS}/dist/clerk.browser.js`, { 'data-clerk-publishable-key': key }),
    loadScript(`https://${fapi}/npm/@clerk/ui@${CLERK_UI}/dist/ui.browser.js`),
    import(LOCALIZATIONS).catch(() => null),
  ]);
  clerk = window.Clerk;
  const ClerkUI = window.__internal_ClerkUICtor;
  await clerk.load({ localization: brand((loc && loc.ptBR) || {}), appearance, ...(ClerkUI ? { ui: { ClerkUI } } : {}) });
  return clerk;
}

export const authEnabled = () => !!clerk;
export const currentUser = () => (clerk && clerk.user) || null;

export function displayName(u) {
  if (!u) return '';
  return u.fullName || u.firstName || u.username || (u.primaryEmailAddress && u.primaryEmailAddress.emailAddress.split('@')[0]) || '';
}

export async function sessionToken() {
  if (!clerk || !clerk.session) return null;
  try { return await clerk.session.getToken({ skipCache: true }); } catch { return null; }
}

export function onAuthChange(fn) { if (clerk) clerk.addListener(({ user }) => fn(user || null)); }
export function mountSignIn(el) { clerk.mountSignIn(el, { appearance, fallbackRedirectUrl: location.href, signUpFallbackRedirectUrl: location.href }); }
export function unmountSignIn(el) { try { clerk.unmountSignIn(el); } catch {} }
export function mountUserButton(el) { clerk.mountUserButton(el, { appearance, afterSignOutUrl: location.pathname }); }
export function signOut() { return clerk && clerk.signOut({ redirectUrl: location.pathname }); }

// Usado pelo Mestre: confirma no servidor quem é o jogador que está entrando.
export async function verifyPlayer(token) {
  const r = await fetch('api/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'não autorizado');
  return r.json();
}
