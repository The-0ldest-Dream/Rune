// Lyrics translation → English. Pure logic plus two providers (no API keys anywhere in Rune):
//  • browser: Chrome/Edge's on-device Translator + LanguageDetector (desktop only; nothing leaves the device)
//  • service: a translation endpoint the user (or their own tiny proxy) hosts, speaking the open LibreTranslate protocol:
//             POST { q: [lines], source, target, format: 'text' } → { translatedText: [lines] }
// Original lyrics are never modified: callers get a parallel array of translated lines.

export const SOURCE_LANGS = [
  ['auto', 'Detect'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['ru', 'Russian'],
  ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['tr', 'Turkish'], ['nl', 'Dutch'],
  ['pl', 'Polish'], ['sv', 'Swedish'], ['id', 'Indonesian'], ['th', 'Thai'], ['vi', 'Vietnamese'], ['he', 'Hebrew'], ['uk', 'Ukrainian'],
];

/** Splits non-empty lines into request-sized batches, remembering each line's index in the original list. */
export function chunkLines(lines, { maxChars = 2500, maxLines = 40 } = {}) {
  const chunks = [];
  let cur = { idx: [], texts: [] }, chars = 0;
  lines.forEach((text, i) => {
    const t = String(text || '').trim();
    if (!t) return;
    if (cur.texts.length && (cur.texts.length >= maxLines || chars + t.length > maxChars)) { chunks.push(cur); cur = { idx: [], texts: [] }; chars = 0; }
    cur.idx.push(i); cur.texts.push(t.length > maxChars ? t.slice(0, maxChars) : t); chars += t.length;
  });
  if (cur.texts.length) chunks.push(cur);
  return chunks;
}

/**
 * Translates every non-empty line. Returns an array the same length as `lines` (blank lines stay blank), so timestamps and order
 * are untouched. Each batch is retried once; on a second failure the whole call rejects (partial text is never shown).
 * `provider.translate(texts, source)` must return one string per input string.
 */
export async function translateLines(lines, provider, { source = 'auto', onProgress, signal } = {}) {
  const out = lines.map(() => '');
  // Repeated lines (choruses) are translated once and reused: faster, and saves the daily quota of free services.
  const firstOf = new Map(), dupes = [];
  const unique = lines.map((t, i) => {
    const k = String(t || '').trim();
    if (!k) return '';
    if (firstOf.has(k)) { dupes.push([i, firstOf.get(k)]); return ''; }
    firstOf.set(k, i); return t;
  });
  const chunks = chunkLines(unique);
  let done = 0;
  for (const ch of chunks) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    let res;
    try { res = await provider.translate(ch.texts, source, signal); }
    catch (e) { if (e?.name === 'AbortError') throw e; res = await provider.translate(ch.texts, source, signal); }
    if (!Array.isArray(res) || res.length !== ch.texts.length) throw new Error('The translation service returned an unexpected answer.');
    res.forEach((t, k) => { out[ch.idx[k]] = String(t ?? ''); });
    onProgress?.(++done / chunks.length);
  }
  for (const [i, j] of dupes) out[i] = out[j];
  return out;
}

/** Validates a user-entered service URL: https (or http on localhost for self-hosting), no embedded credentials, no query/hash. */
export function parseServiceUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return { ok: false, reason: 'That doesn’t look like a web address.' }; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return { ok: false, reason: 'Use an https:// address (http:// only works for localhost).' };
  if (u.username || u.password) return { ok: false, reason: 'Don’t put a username or password in the address.' };
  u.search = ''; u.hash = '';
  return { ok: true, url: u.toString().replace(/\/$/, '') };
}

/** LibreTranslate-style endpoint. `base` may be the server root or the full /translate URL. */
export function serviceProvider(base, fetchFn = (...a) => fetch(...a)) {
  const url = /\/translate$/.test(base) ? base : `${base}/translate`;
  return {
    name: 'service',
    async translate(texts, source, signal) {
      const res = await fetchFn(url, {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: texts, source: source || 'auto', target: 'en', format: 'text' }),
      });
      if (!res.ok) throw new Error(res.status === 429 ? 'The translation service is busy. Try again in a moment.' : `The translation service answered ${res.status}.`);
      const j = await res.json();
      const t = j.translatedText;
      return Array.isArray(t) ? t : texts.length === 1 && typeof t === 'string' ? [t] : null;
    },
  };
}

/** Chrome/Edge on-device translation. Returns null when the browser has no Translator API (mobile, Firefox, Safari, Electron 31). */
export function browserProvider(g = globalThis) {
  if (!g.Translator || typeof g.Translator.create !== 'function') return null;
  const cache = new Map();
  const get = async (source) => {
    if (cache.has(source)) return cache.get(source);
    const p = g.Translator.create({ sourceLanguage: source, targetLanguage: 'en' });
    cache.set(source, p); p.catch(() => cache.delete(source));
    return p;
  };
  return {
    name: 'browser',
    async detect(text) {
      if (!g.LanguageDetector) return null;
      const d = await g.LanguageDetector.create();
      const r = await d.detect(text);
      return r?.[0]?.confidence >= 0.5 ? r[0].detectedLanguage : null;
    },
    async available(source) {
      if (!g.Translator.availability) return 'unknown';
      try { return await g.Translator.availability({ sourceLanguage: source, targetLanguage: 'en' }); } catch { return 'unavailable'; }
    },
    async translate(texts, source) {
      const t = await get(source);
      // One call for the batch keeps cross-line context; if the line count drifts, fall back to line by line.
      const joined = await t.translate(texts.join('\n'));
      const parts = String(joined).split('\n');
      if (parts.length === texts.length) return parts;
      const each = []; for (const x of texts) each.push(await t.translate(x));
      return each;
    },
  };
}

/** Picks a source language: the user's choice, else the on-device detector, else 'auto' (the service detects). */
export async function resolveSource(choice, lines, provider) {
  if (choice && choice !== 'auto') return choice;
  const sample = lines.filter(Boolean).slice(0, 12).join('\n');
  const found = provider?.detect ? await provider.detect(sample).catch(() => null) : null;
  return found || 'auto';
}

const utf8 = (s) => new TextEncoder().encode(s).length;
const clipBytes = (s, max) => { let t = s; while (utf8(t) > max) t = t.slice(0, -Math.ceil((utf8(t) - max) / 3) - 1); return t; };
const QUOTA = 'The free translation service’s daily limit is used up. Try again tomorrow, add your email in the translate menu to raise it, or use your own service.';

/**
 * MyMemory (api.mymemory.translated.net): free, no sign-up, no key, callable from the browser, can detect the source language.
 * Limits: 500 bytes per request, 5,000 characters/day per IP (50,000 with a contact email in `de`). Lyric text is sent to this service.
 */
export function mymemoryProvider(email = '', fetchFn = (...a) => fetch(...a)) {
  const MAX = 480;
  const call = async (q, source, signal) => {
    const src = !source || source === 'auto' ? 'Autodetect' : source === 'zh' ? 'zh-CN' : source;
    const params = new URLSearchParams({ q, langpair: `${src}|en` });
    if (email) params.set('de', email);
    const res = await fetchFn(`https://api.mymemory.translated.net/get?${params}`, { signal });
    if (res.status === 429) throw new Error(QUOTA);
    if (!res.ok) throw new Error(`The translation service answered ${res.status}.`);
    const j = await res.json();
    const t = j?.responseData?.translatedText;
    if (j?.quotaFinished || Number(j?.responseStatus) === 429 || /MYMEMORY WARNING/i.test(String(t))) throw new Error(QUOTA);
    if (Number(j?.responseStatus) !== 200 || typeof t !== 'string') throw new Error('The translation service couldn’t translate this.');
    return t;
  };
  return {
    name: 'mymemory',
    async translate(texts, source, signal) {
      const lines = texts.map((t) => clipBytes(t, MAX - 1));
      const groups = []; let cur = [], n = 0;
      for (const t of lines) {
        const b = utf8(t) + 1;
        if (cur.length && n + b > MAX) { groups.push(cur); cur = []; n = 0; }
        cur.push(t); n += b;
      }
      if (cur.length) groups.push(cur);
      const out = [];
      for (const g of groups) {
        const parts = (await call(g.join('\n'), source, signal)).split('\n');
        if (parts.length === g.length) out.push(...parts);
        else for (const t of g) out.push(await call(t, source, signal));       // the service merged/split lines: go one by one
      }
      return out;
    },
  };
}

const EN_WORDS = new Set('the and you i to a of in it is that my me for on with your this be not but we are was so all just like when what if no do can up out got oh yeah know love baby they she he him her one about have will would there been from at as or by how now never get go see time say way them back down'.split(' '));
/** Rough check so already-English lyrics are not sent for translation. Latin text with plenty of common English words counts as English. */
export function looksEnglish(lines) {
  const text = lines.join(' ').toLowerCase();
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length < 12) return true;                                           // too little to judge: leave it alone
  const latin = (text.match(/[a-z]/g) || []).length;
  if (latin / letters.length < 0.9) return false;                                 // other scripts (Cyrillic, Arabic, CJK, …)
  const words = text.match(/[a-z']+/g) || [];
  const hits = words.filter((w) => EN_WORDS.has(w)).length;
  return words.length > 0 && hits / words.length >= 0.2;
}
