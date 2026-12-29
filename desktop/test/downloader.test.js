'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseVideoLink, canonicalUrl, safeFileName, safeThumb, looksLikeM4a, isVideoId, thumbnailCandidates, looksLikeJpeg } = require('../downloader/validate');
const { evaluateGate } = require('../downloader/gate');
const { parseIsoDuration, normalize, searchVideos, videoDetails } = require('../downloader/youtube');
const { buildArgv, parseProgress, classifyError, runJob, PINNED, toolStatus, installTool } = require('../downloader/ytdlp');

const FAKE = path.join(__dirname, 'fake-ytdlp.js');
const ID = 'dQw4w9WgXcQ', JOB = '0123456789abcdef';
const stage = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rune-dl-'));
const run = (mode, extra = {}) => { const d = stage(); return runJob({ binary: process.execPath, prefixArgs: [FAKE, mode], stagingDir: d, tempDir: d, jobId: JOB, videoId: ID, env: { ...process.env }, ...extra }).then((r) => ({ ...r, d })); };

test('links: only https YouTube hosts and single videos; lookalikes, playlists, credentials refused', () => {
  for (const u of [`https://www.youtube.com/watch?v=${ID}&list=PLx&t=3`, `https://youtu.be/${ID}?si=abc`, `https://m.youtube.com/watch?v=${ID}`, `https://music.youtube.com/watch?v=${ID}`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/embed/${ID}`])
    assert.deepEqual(parseVideoLink(u), { ok: true, id: ID }, u);
  for (const u of ['', 'dQw4w9WgXcQ', `http://www.youtube.com/watch?v=${ID}`, `https://youtube.com.evil.example/watch?v=${ID}`, `https://www.youtube.com@evil.example/watch?v=${ID}`, `https://user:pw@www.youtube.com/watch?v=${ID}`,
    'https://www.youtube.com/playlist?list=PLx', 'https://www.youtube.com/@someone', 'https://www.youtube.com/watch?v=short', `https://vimeo.com/${ID}`, `https://www.youtube.com/watch?v=${ID}x`, 'javascript:alert(1)'])
    assert.equal(parseVideoLink(u).ok, false, u);
});

test('canonical URL is rebuilt from the id alone; bad ids throw', () => {
  assert.equal(canonicalUrl(ID), `https://www.youtube.com/watch?v=${ID}`);
  for (const bad of ['', 'x', `${ID}&x=1`, '../../etc/passwd', `${ID} --exec`]) assert.throws(() => canonicalUrl(bad));
  assert.equal(isVideoId(ID), true);
});

test('file names: titles are sanitised and never path-like; reserved/empty fall back', () => {
  assert.equal(safeFileName('Some Artist - Topic', 'My Song', ID), 'Some Artist - My Song.m4a');
  const evil = safeFileName('a/b', '..\\..\\win<>:"|?*dows', ID);
  assert.ok(!/[\\/<>:"|?*]/.test(evil.replace(/\.m4a$/, '')), evil);
  assert.equal(safeFileName('', 'CON', ID), `Unknown - ${ID}.m4a`);
  assert.equal(safeFileName('', '', ID), `Unknown - ${ID}.m4a`);
  assert.ok(safeFileName('x'.repeat(300), 'y', ID).length <= 124);
  assert.ok(!safeFileName('', 'trailing dots...  ', ID).includes('. .'));
});

test('thumbnails: https YouTube image hosts only', () => {
  assert.ok(safeThumb('https://i.ytimg.com/vi/x/mqdefault.jpg'));
  for (const u of ['http://i.ytimg.com/a.jpg', 'https://evil.com/a.jpg', 'https://i.ytimg.com.evil.com/a.jpg', 'javascript:1', '']) assert.equal(safeThumb(u), '');
});

test('magic bytes: MP4/M4A accepted; programs, scripts, pages refused', () => {
  const mk = (head, at4 = 'ftyp') => { const b = Buffer.alloc(64, 0); b.write(at4, 4, 'latin1'); if (head) b.write(head, 0, 'latin1'); return b; };
  assert.equal(looksLikeM4a(mk(null)), true);
  assert.equal(looksLikeM4a(mk('MZ')), false); assert.equal(looksLikeM4a(mk('#!')), false); assert.equal(looksLikeM4a(mk('<h')), false);
  assert.equal(looksLikeM4a(mk(null, 'moov')), false); assert.equal(looksLikeM4a(Buffer.alloc(4)), false);
});

const details = (o = {}) => ({ id: ID, title: 'T', channel: 'C', durationSec: 200, live: 'none', privacy: 'public', uploadStatus: 'processed', license: 'youtube', ageRestricted: false, ...o });

test('gate: allows public, processed, normal-length videos; blocks anything that needs a sign-in or is unknown', () => {
  assert.equal(evaluateGate({ details: details(), videoId: ID }).allowed, true);
  const blocked = (d, code) => { const r = evaluateGate({ details: d, videoId: ID }); assert.equal(r.allowed, false); assert.equal(r.code, code); };
  blocked(null, 'unknown');
  blocked(details({ id: 'AAAAAAAAAAA' }), 'unknown');
  blocked(details({ live: 'live' }), 'live'); blocked(details({ live: 'upcoming' }), 'live'); blocked(details({ live: 'unknown' }), 'live');
  blocked(details({ privacy: 'private' }), 'not-public'); blocked(details({ privacy: 'unlisted' }), 'not-public'); blocked(details({ privacy: 'unknown' }), 'not-public');
  blocked(details({ ageRestricted: true }), 'age-restricted');
  blocked(details({ uploadStatus: 'uploaded' }), 'not-ready');
  blocked(details({ durationSec: 0 }), 'no-duration'); blocked(details({ durationSec: 99999 }), 'too-long');
});

test('cover thumbnails: only YouTube image URLs built from a valid id; JPEG check', () => {
  const c = thumbnailCandidates(ID);
  assert.equal(c[0].url, `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`); assert.equal(c[0].letterboxed, false);
  assert.ok(c.slice(1).every((x) => x.letterboxed && x.url.startsWith('https://i.ytimg.com/vi/')));
  assert.throws(() => thumbnailCandidates('../x'));
  const jpg = Buffer.alloc(2000, 1); jpg[0] = 0xff; jpg[1] = 0xd8; jpg[2] = 0xff;
  assert.equal(looksLikeJpeg(jpg), true); assert.equal(looksLikeJpeg(Buffer.from('<html>'.repeat(500))), false); assert.equal(looksLikeJpeg(Buffer.alloc(10)), false);
});

test('YouTube API: durations, normalising untrusted fields, search → details, error mapping', async () => {
  assert.equal(parseIsoDuration('PT3M45S'), 225); assert.equal(parseIsoDuration('PT1H2M3S'), 3723); assert.equal(parseIsoDuration('P0D'), 0); assert.equal(parseIsoDuration('junk'), 0);
  const n = normalize({ id: ID, snippet: { title: 'x'.repeat(500), channelTitle: 'Ch', liveBroadcastContent: 'none', thumbnails: { medium: { url: 'https://evil.com/a.jpg' } } }, contentDetails: { duration: 'PT1M', contentRating: { ytRating: 'ytAgeRestricted' } }, status: { privacyStatus: 'public', uploadStatus: 'processed', license: 'creativeCommon' } });
  assert.equal(n.title.length, 200); assert.equal(n.thumb, ''); assert.equal(n.ageRestricted, true); assert.equal(n.license, 'creativeCommon');
  assert.equal(normalize({}).live, 'unknown');
  const calls = [];
  const f = async (url) => {
    calls.push(new URL(url));
    if (url.includes('/search?')) return { ok: true, status: 200, json: async () => ({ items: [{ id: { videoId: ID } }, { id: { videoId: 'bad id' } }, { id: { videoId: 'AAAAAAAAAAA' } }] }) };
    return { ok: true, status: 200, json: async () => ({ items: [{ id: ID, snippet: { title: 'A', liveBroadcastContent: 'none' }, contentDetails: { duration: 'PT2M' }, status: {} }, { id: 'AAAAAAAAAAA', snippet: { title: 'Live', liveBroadcastContent: 'live' }, contentDetails: { duration: 'PT0S' }, status: {} }] }) };
  };
  const r = await searchVideos(f, 'KEY', ' hello world ');
  assert.deepEqual(r.map((v) => v.id), [ID]);                                  // live result dropped, invalid ids never reach the details call
  assert.equal(calls[0].searchParams.get('q'), 'hello world'); assert.equal(calls[0].searchParams.get('type'), 'video');
  assert.equal(calls[1].searchParams.get('id'), `${ID},AAAAAAAAAAA`);
  assert.deepEqual(await searchVideos(f, 'KEY', '   '), []);
  const err = (status, reason) => async () => ({ ok: false, status, json: async () => ({ error: { errors: [{ reason }] } }) });
  await assert.rejects(searchVideos(err(403, 'quotaExceeded'), 'K', 'x'), (e) => e.code === 'quota');
  await assert.rejects(searchVideos(err(400, 'keyInvalid'), 'K', 'x'), (e) => e.code === 'key');
  await assert.rejects(searchVideos(err(403, 'accessNotConfigured'), 'K', 'x'), (e) => e.code === 'denied');
  await assert.rejects(searchVideos(async () => { throw new Error('offline'); }, 'K', 'x'), (e) => e.code === 'network');
  assert.deepEqual(await videoDetails(f, 'K', []), []);
});

test('argv: fixed flags, the id-only URL after "--", no cookies/proxy/credential options, job id gates the output name', () => {
  const a = buildArgv(JOB, ID);
  assert.equal(a.at(-2), '--'); assert.equal(a.at(-1), `https://www.youtube.com/watch?v=${ID}`);
  assert.ok(a.includes('--ignore-config') && a.includes('--no-playlist') && a.includes('--max-filesize'));
  assert.equal(a[a.indexOf('-o') + 1], `${JOB}.%(ext)s`);
  const banned = /cookie|username|password|netrc|proxy|geo|exec|batch|config-location|-u$|--update$/i;
  assert.ok(a.filter((x) => x.startsWith('-')).every((x) => !banned.test(x)), a.join(' '));
  assert.throws(() => buildArgv('../../x', ID)); assert.throws(() => buildArgv(JOB, 'nope'));
});

test('progress lines parse; other lines and NA fields are handled', () => {
  assert.deepEqual(parseProgress('RUNE|1024|4096|NA|2048.5|3'), { downloadedBytes: 1024, totalBytes: 4096, percent: 25, speed: 2048.5, etaSeconds: 3 });
  assert.equal(parseProgress('RUNE|100|NA|1000|NA|NA').percent, 10);
  assert.equal(parseProgress('RUNE|100|NA|NA|NA|NA').percent, null);
  assert.equal(parseProgress('[download] 50%'), null); assert.equal(parseProgress(5), null);
});

test('errors are classified by cause', () => {
  const c = (s) => classifyError([s]).cls;
  assert.equal(c('ERROR: HTTP Error 429: Too Many Requests'), 'throttled');
  assert.equal(c('ERROR: Sign in to confirm your age'), 'blocked'); assert.equal(c('Private video'), 'blocked'); assert.equal(c('This video is DRM protected'), 'blocked');
  assert.equal(c('Requested format is not available'), 'noformat'); assert.equal(c('Unable to extract player response'), 'tool');
  assert.equal(c('OSError: No space left on device'), 'disk'); assert.equal(c('timed out'), 'network'); assert.equal(c('???'), 'failed');
});

test('runJob: success returns a validated file, progress is reported, and the child gets the fixed argv in the staging dir', async () => {
  const seen = [];
  const r = await run('ok', { onProgress: (p) => seen.push(p) });
  assert.equal(r.ok, true); assert.equal(path.basename(r.filePath), `${JOB}.m4a`); assert.equal(r.size, 50000);
  assert.ok(seen.some((p) => p.phase === 'downloading') && seen.some((p) => p.phase === 'validating'));
  const e = await run('echo-args');
  assert.equal(e.ok, false);
});

test('runJob: failures map to classes; bad files are rejected; nothing is trusted from exit code 0 alone', async () => {
  assert.equal((await run('e429')).cls, 'throttled');
  assert.equal((await run('private')).cls, 'blocked');
  assert.equal((await run('nofmt')).cls, 'noformat');
  assert.equal((await run('mz')).cls, 'invalid');
  assert.equal((await run('nofile')).cls, 'noformat');
  assert.equal((await run('tiny')).cls, 'invalid');
  assert.equal((await runJob({ binary: process.execPath, prefixArgs: [FAKE, 'ok'], stagingDir: stage(), tempDir: os.tmpdir(), jobId: JOB, videoId: 'not-an-id' })).ok, false);
  assert.equal((await runJob({ binary: path.join(os.tmpdir(), 'does-not-exist.exe'), stagingDir: stage(), tempDir: os.tmpdir(), jobId: JOB, videoId: ID })).cls, 'tool');
});

test('runJob: cancel kills the process; a stalled tool is stopped by the watchdog', async () => {
  const ac = new AbortController();
  const p = run('hang', { signal: ac.signal });
  setTimeout(() => ac.abort(), 300);
  assert.equal((await p).cls, 'cancelled');
  const t0 = Date.now();
  const s = await run('hang', { noOutputMs: 1200 });
  assert.equal(s.cls, 'network'); assert.match(s.message, /stalled/); assert.ok(Date.now() - t0 < 6000);
});

test('tool install: only a file matching the pinned SHA-256 is kept', async () => {
  const dir = stage();
  const body = (bytes) => async () => ({ ok: true, status: 200, headers: { get: () => String(bytes.length) }, body: (async function* () { yield bytes.subarray(0, 10); yield bytes.subarray(10); })() });
  const bad = await installTool(dir, body(Buffer.alloc(100, 1)));
  assert.equal(bad.ok, false); assert.match(bad.message, /checksum/);
  assert.deepEqual(fs.readdirSync(dir), []);                                    // nothing left behind
  assert.equal((await toolStatus(dir)).ready, false);
  fs.writeFileSync(path.join(dir, `yt-dlp-${PINNED.version}.exe`), 'tampered');
  assert.equal((await toolStatus(dir)).ready, false);                           // a modified binary is never "ready"
  assert.equal((await installTool(dir, async () => ({ ok: false, status: 404 }))).ok, false);
  assert.equal(PINNED.sha256.length, 64);
});
