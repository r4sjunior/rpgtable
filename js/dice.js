// Motor de dados da Mesa Livre.
// Suporta: NdX, d%, kh/kl/dh/dl (manter/descartar), k (=kh), ! (explodir), rN (rolar de novo <= N, uma vez),
// constantes, + e -, "adv"/"vant" e "dis"/"desv" para vantagem/desvantagem no d20, e "# rótulo".

const MAX_DICE = 200, MAX_SIDES = 1000, MAX_EXPLODE = 50;

function rnd(sides) {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / sides) * sides;
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return (buf[0] % sides) + 1;
}

export function parseAndRoll(input) {
  let [expr, ...lbl] = String(input).split('#');
  let label = lbl.join('#').trim();
  expr = expr.toLowerCase().replace(/\s+/g, ' ').trim();

  // vantagem / desvantagem
  let advMode = null;
  if (/\b(adv|vant|vantagem)\b/.test(expr)) advMode = 'kh1';
  if (/\b(dis|desv|desvantagem)\b/.test(expr)) advMode = 'kl1';
  expr = expr.replace(/\b(adv|vant|vantagem|dis|desv|desvantagem)\b/g, '');
  // texto livre depois da fórmula vira rótulo: "1d20+5 ataque" -> rótulo "ataque"
  const m = expr.match(/^([0-9d%+\-khlr! ]+?)\s+((?!d\d|d%)[a-zà-úç].*)$/);
  if (m && !label) { expr = m[1]; label = m[2].trim(); }
  expr = expr.replace(/\s+/g, '');
  if (!expr) expr = '1d20';
  if (advMode) {
    if (/(^|[+-])1?d20(?![0-9])/.test(expr)) expr = expr.replace(/(^|[+-])1?d20(?![0-9khlr!])/, `$12d20${advMode}`);
    else expr = `2d20${advMode}` + (/^[+-]/.test(expr) ? expr : '+' + expr);
  }

  const re = /([+-]?)(?:(\d*)d(\d+|%|f)((?:kh\d*|kl\d*|dh\d*|dl\d*|k\d*|!|r\d+)*)|(\d+))/y;
  const parts = [];
  let pos = 0, total = 0, diceCount = 0;
  while (pos < expr.length) {
    re.lastIndex = pos;
    const t = re.exec(expr);
    if (!t || t[0] === '' || (pos > 0 && !t[1])) throw new Error('Fórmula inválida: ' + input);
    pos = re.lastIndex;
    const sign = t[1] === '-' ? -1 : 1;
    if (t[5] !== undefined) {
      const v = parseInt(t[5], 10);
      parts.push({ sign, value: v });
      total += sign * v;
      continue;
    }
    const n = t[2] === '' ? 1 : parseInt(t[2], 10);
    const fudge = t[3] === 'f';
    const sides = t[3] === '%' ? 100 : fudge ? 3 : parseInt(t[3], 10);
    if (n < 1 || n > MAX_DICE || sides < 1 || sides > MAX_SIDES) throw new Error('Dados demais ou lados inválidos.');
    diceCount += n;
    if (diceCount > MAX_DICE) throw new Error('Dados demais na rolagem.');
    const mods = t[4] || '';
    const explode = mods.includes('!');
    const rr = mods.match(/r(\d+)/);
    const rolls = [];
    for (let i = 0; i < n; i++) {
      let v = rnd(sides);
      if (rr && v <= +rr[1] && +rr[1] < sides) { rolls.push({ v, drop: true, rerolled: true }); v = rnd(sides); }
      rolls.push({ v });
      let guard = 0;
      while (explode && v === sides && sides > 1 && guard++ < MAX_EXPLODE) { v = rnd(sides); rolls.push({ v, exploded: true }); }
    }
    if (fudge) rolls.forEach(r => { r.v = r.v - 2; });
    // manter / descartar
    const km = mods.match(/(kh|kl|dh|dl|k)(\d*)/);
    if (km) {
      const kind = km[1] === 'k' ? 'kh' : km[1];
      const cnt = km[2] === '' ? 1 : parseInt(km[2], 10);
      const live = rolls.filter(r => !r.drop);
      const sorted = [...live].sort((a, b) => a.v - b.v);
      let toDrop = [];
      if (kind === 'kh') toDrop = sorted.slice(0, Math.max(0, live.length - cnt));
      if (kind === 'kl') toDrop = sorted.slice(Math.min(cnt, live.length));
      if (kind === 'dh') toDrop = sorted.slice(Math.max(0, live.length - cnt));
      if (kind === 'dl') toDrop = sorted.slice(0, cnt);
      toDrop.forEach(r => { r.drop = true; });
    }
    const sub = rolls.filter(r => !r.drop).reduce((s, r) => s + r.v, 0);
    total += sign * sub;
    parts.push({ sign, n, sides: fudge ? 'F' : sides, mods, rolls, subtotal: sub });
  }

  // crítico / falha: só quando há exatamente um grupo de d20
  const d20 = parts.filter(p => p.sides === 20);
  let crit = false, fumble = false;
  if (d20.length === 1) {
    const kept = d20[0].rolls.filter(r => !r.drop);
    if (kept.length === 1) { crit = kept[0].v === 20; fumble = kept[0].v === 1; }
  }
  return { formula: formatFormula(parts), total, parts, label, crit, fumble };
}

function formatFormula(parts) {
  return parts.map((p, i) => {
    const s = p.sign < 0 ? '-' : i ? '+' : '';
    return s + (p.value !== undefined ? p.value : `${p.n}d${p.sides === 100 ? '%' : p.sides}${p.mods}`);
  }).join('');
}

export function describeRoll(r) {
  return r.parts.map((p, i) => {
    const s = p.sign < 0 ? ' − ' : i ? ' + ' : '';
    if (p.value !== undefined) return s + p.value;
    return s + '[' + p.rolls.map(x => x.drop ? `~${x.v}~` : (x.exploded ? x.v + '!' : x.v)).join(', ') + ']';
  }).join('');
}

export function isRollFormula(s) {
  return /^\s*[0-9]*d(\d+|%|f)/i.test(s) || /^\s*\d+\s*([+-]\s*\d*d?\d+\s*)+$/.test(s);
}
