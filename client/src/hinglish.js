// Hindi (Devanagari) → Hinglish. Plain rules, so it works fully offline.
const C = { क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l' };
const NUKTA = { क: 'q', ख: 'kh', ग: 'g', ज: 'z', ड: 'r', ढ: 'rh', फ: 'f' };
const V = { अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o' };
const M = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e' };
const COMMON = { में: 'mein', मैं: 'main', हैं: 'hain', है: 'hai', नहीं: 'nahi', यह: 'yeh', ये: 'ye', वह: 'woh', वो: 'wo', क्यों: 'kyun', हूँ: 'hoon', हूं: 'hoon' };

function word(w) {
  if (COMMON[w]) return COMMON[w];
  const u = [];                                   // syllables: consonant, vowel, nasal tail
  const ch = [...w.normalize('NFD')];
  for (let i = 0; i < ch.length; i++) {
    const x = ch[i], last = u[u.length - 1];
    if (C[x]) {
      const nukta = ch[i + 1] === '़';
      if (nukta) i++;
      u.push({ c: (nukta && NUKTA[x]) || C[x], v: 'a', inherent: true, n: '' });
    } else if (V[x]) u.push({ c: '', v: V[x], n: '' });
    else if (M[x] && last) { last.v = M[x]; last.inherent = false; }
    else if (x === '्' && last) { last.v = ''; last.inherent = false; }
    else if ((x === 'ं' || x === 'ँ') && last) last.n = /^[pbm]/.test(C[ch[i + 1]] || '') ? 'm' : 'n';
    else if (x === 'ः' && last) last.n = 'h';
  }
  // Drop the unspoken "a": at the end of a word, and between two voiced syllables.
  const end = u[u.length - 1];
  if (u.length > 1 && end.inherent && !end.n) end.v = '';
  for (let i = u.length - 2; i > 0; i--) if (u[i].inherent && !u[i].n && u[i - 1].v && u[i + 1].c && u[i + 1].v) u[i].v = '';
  return u.map((s, i) => {
    let v = s.v;
    if (i === u.length - 1 && !s.n) v = { aa: 'a', ee: 'i', oo: 'u' }[v] || v;
    return s.c + v + s.n;
  }).join('');
}

export const hasHindi = (text) => /[\u0900-\u097F]/.test(text);
export const toHinglish = (line) => String(line || '')
  .replace(/[\u0900-\u0963\u0971-\u097F]+/g, word)
  .replace(/[।॥]/g, '.')
  .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
