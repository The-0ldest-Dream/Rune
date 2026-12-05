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
  const chunks = chunkLines(lines);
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
