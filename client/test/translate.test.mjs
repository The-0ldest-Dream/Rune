import test from 'node:test';
import assert from 'node:assert/strict';
import { browserProvider, chunkLines, parseServiceUrl, resolveSource, serviceProvider, translateLines } from '../src/translate.js';

const upper = { name: 'mock', translate: async (t) => t.map((x) => x.toUpperCase()) };

test('chunkLines: skips blanks, keeps indices, respects line and char limits', () => {
  const lines = ['a', '', 'b', '  ', 'c', 'd'];
  const c = chunkLines(lines, { maxLines: 2 });
  assert.deepEqual(c.map((x) => x.idx), [[0, 2], [4, 5]]);
  assert.deepEqual(chunkLines(['aaaa', 'bbbb', 'cccc'], { maxChars: 8 }).map((x) => x.texts), [['aaaa', 'bbbb'], ['cccc']]);
  assert.equal(chunkLines(['', ' ']).length, 0);
  assert.equal(chunkLines(['x'.repeat(9000)], { maxChars: 100 })[0].texts[0].length, 100);
});

test('translateLines: same length and order, blanks stay blank, original array untouched', async () => {
  const lines = ['hola', '', 'adiós', '', '', 'gracias'];
  const copy = lines.slice();
  const out = await translateLines(lines, upper);
  assert.deepEqual(out, ['HOLA', '', 'ADIÓS', '', '', 'GRACIAS']);
  assert.deepEqual(lines, copy);
});

test('translateLines: many lines are batched and progress is reported', async () => {
  const lines = Array.from({ length: 130 }, (_, i) => `line ${i}`);
  let calls = 0; const seen = [];
  const p = { translate: async (t) => { calls++; return t.map((x) => `${x}!`); } };
  const out = await translateLines(lines, p, { onProgress: (v) => seen.push(v) });
  assert.equal(calls, 4);
  assert.equal(out[129], 'line 129!');
  assert.equal(seen.at(-1), 1);
});

test('translateLines: retries a failing batch once, then rejects without partial output', async () => {
  let n = 0;
  const flaky = { translate: async (t) => { if (++n === 1) throw new Error('blip'); return t; } };
  assert.deepEqual(await translateLines(['a', 'b'], flaky), ['a', 'b']);
  const dead = { translate: async () => { throw new Error('down'); } };
  await assert.rejects(translateLines(['a'], dead), /down/);
  const wrongShape = { translate: async () => ['only one'] };
  await assert.rejects(translateLines(['a', 'b'], wrongShape), /unexpected/);
});

test('translateLines: abort stops before the next batch', async () => {
  const ac = new AbortController(); let calls = 0;
  const p = { translate: async (t) => { calls++; ac.abort(); return t; } };
  await assert.rejects(translateLines(Array.from({ length: 100 }, (_, i) => `l${i}`), p, { signal: ac.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('parseServiceUrl: https or localhost only, no credentials, query stripped', () => {
  assert.equal(parseServiceUrl('https://tr.example.com/').url, 'https://tr.example.com');
  assert.equal(parseServiceUrl('http://localhost:5000').url, 'http://localhost:5000');
  assert.equal(parseServiceUrl('https://tr.example.com/translate?api_key=SECRET#x').url, 'https://tr.example.com/translate');
  for (const bad of ['', 'not a url', 'http://tr.example.com', 'ftp://x.com', 'javascript:alert(1)', 'https://user:pw@tr.example.com']) assert.equal(parseServiceUrl(bad).ok, false, bad);
});

test('serviceProvider: sends the LibreTranslate body, never track info; handles errors', async () => {
  let sent;
  const f = async (url, init) => { sent = { url, body: JSON.parse(init.body), method: init.method }; return { ok: true, json: async () => ({ translatedText: ['one', 'two'] }) }; };
  const p = serviceProvider('https://tr.example.com', f);
  assert.deepEqual(await p.translate(['uno', 'dos'], 'es'), ['one', 'two']);
  assert.equal(sent.url, 'https://tr.example.com/translate');
  assert.deepEqual(sent.body, { q: ['uno', 'dos'], source: 'es', target: 'en', format: 'text' });
  assert.equal(sent.method, 'POST');
  const busy = serviceProvider('https://tr.example.com/translate', async () => ({ ok: false, status: 429 }));
  await assert.rejects(busy.translate(['x'], 'auto'), /busy/);
  const odd = serviceProvider('https://t.x', async () => ({ ok: true, json: async () => ({ translatedText: 'single' }) }));
  assert.deepEqual(await odd.translate(['a'], 'auto'), ['single']);
  assert.equal(await odd.translate(['a', 'b'], 'auto'), null);
});

test('browserProvider: null without the API; uses it (with line-count fallback) when present', async () => {
  assert.equal(browserProvider({}), null);
  const mk = (fn) => ({ Translator: { create: async () => ({ translate: fn }) } });
  const ok = browserProvider(mk(async (s) => s.toUpperCase()));
  assert.deepEqual(await ok.translate(['a', 'b'], 'es'), ['A', 'B']);
  const drift = browserProvider(mk(async (s) => s.replace(/\n/g, ' ').toUpperCase()));
  assert.deepEqual(await drift.translate(['a', 'b'], 'es'), ['A', 'B']);
});

test('resolveSource: explicit choice wins, then detector, then auto', async () => {
  assert.equal(await resolveSource('fr', ['x'], null), 'fr');
  assert.equal(await resolveSource('auto', ['x'], { detect: async () => 'ja' }), 'ja');
  assert.equal(await resolveSource('auto', ['x'], { detect: async () => { throw new Error('no'); } }), 'auto');
  assert.equal(await resolveSource('auto', ['x'], null), 'auto');
});

import { looksEnglish, mymemoryProvider } from '../src/translate.js';

test('translateLines: repeated lines are translated once and reused in place', async () => {
  let seen = [];
  const p = { translate: async (t) => { seen.push(...t); return t.map((x) => x.toUpperCase()); } };
  const out = await translateLines(['hola', 'adiós', 'hola', '', 'hola'], p);
  assert.deepEqual(out, ['HOLA', 'ADIÓS', 'HOLA', '', 'HOLA']);
  assert.deepEqual(seen, ['hola', 'adiós']);
});

test('mymemoryProvider: groups lines under 500 bytes, splits answers back, auto-detects, adds the optional email', async () => {
  const urls = [];
  const f = async (url) => { urls.push(new URL(url)); const q = new URL(url).searchParams.get('q'); return { ok: true, status: 200, json: async () => ({ responseStatus: 200, responseData: { translatedText: q.split('\n').map((x) => `EN ${x}`).join('\n') } }) }; };
  const p = mymemoryProvider('me@example.com', f);
  const lines = Array.from({ length: 30 }, (_, i) => `línea número ${i} de la canción`);
  const out = await p.translate(lines, 'auto');
  assert.equal(out.length, 30); assert.equal(out[7], 'EN línea número 7 de la canción');
  assert.ok(urls.length > 1 && urls.length < 30);
  assert.ok(urls.every((u) => new TextEncoder().encode(u.searchParams.get('q')).length <= 480));
  assert.equal(urls[0].searchParams.get('langpair'), 'Autodetect|en');
  assert.equal(urls[0].searchParams.get('de'), 'me@example.com');
  await mymemoryProvider('', f).translate(['a'], 'zh');
  assert.equal(urls.at(-1).searchParams.get('langpair'), 'zh-CN|en'); assert.equal(urls.at(-1).searchParams.has('de'), false);
});

test('mymemoryProvider: falls back line by line when the service merges lines; reports the daily limit clearly', async () => {
  let calls = 0;
  const merge = async (url) => { calls++; const q = new URL(url).searchParams.get('q'); return { ok: true, json: async () => ({ responseStatus: 200, responseData: { translatedText: q.replace(/\n/g, ' ') + '!' } }) }; };
  assert.deepEqual(await mymemoryProvider('', merge).translate(['uno', 'dos'], 'es'), ['uno!', 'dos!']);
  assert.equal(calls, 3);
  const quota = async () => ({ ok: true, json: async () => ({ responseStatus: 200, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY.' } }) });
  await assert.rejects(mymemoryProvider('', quota).translate(['x'], 'es'), /daily limit/);
  await assert.rejects(mymemoryProvider('', async () => ({ ok: false, status: 429 })).translate(['x'], 'es'), /daily limit/);
  const long = 'é'.repeat(400);
  let sent; await mymemoryProvider('', async (u) => { sent = new URL(u).searchParams.get('q'); return { ok: true, json: async () => ({ responseStatus: 200, responseData: { translatedText: 'ok' } }) }; }).translate([long], 'fr');
  assert.ok(new TextEncoder().encode(sent).length <= 480);
});

test('looksEnglish: English skipped, other languages and scripts translated, tiny text left alone', () => {
  assert.equal(looksEnglish(["I don't know what you want from me", 'And I just can’t get it out of my head', 'You are the one that I love']), true);
  assert.equal(looksEnglish(['No sé lo que quieres de mí', 'Y no puedo sacarlo de mi cabeza', 'Eres el amor de mi vida']), false);
  assert.equal(looksEnglish(['Je ne sais pas ce que tu veux de moi', 'Et je ne peux pas te sortir de ma tête']), false);
  assert.equal(looksEnglish(['君のことが好きだよ', 'ずっと一緒にいたい']), false);
  assert.equal(looksEnglish(['Я не знаю, чего ты хочешь от меня']), false);
  assert.equal(looksEnglish(['la la la']), true);
});
