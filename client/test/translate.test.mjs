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
