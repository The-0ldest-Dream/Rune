'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerDownloader } = require('../downloader');
const dl = require('../downloader/ytdlp');

const ID = 'dQw4w9WgXcQ';
const GOOD_KEY = 'AIzaSyA-1234567890abcdefghijklmnopqrstu';

function harness({ platform = 'win32', encryption = true, apiItem, tool } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'rune-mgr-'));
  const handlers = new Map(), sent = [], urls = [];
  const item = apiItem || { id: ID, snippet: { title: 'My Song', channelTitle: 'Me - Topic', liveBroadcastContent: 'none' }, contentDetails: { duration: 'PT3M' }, status: { privacyStatus: 'public', uploadStatus: 'processed', license: 'youtube' } };
  const net = { fetch: async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => (url.includes('/search?') ? { items: [{ id: { videoId: ID } }] } : { items: [item] }) }; } };
  const safeStorage = { isEncryptionAvailable: () => encryption, encryptString: (s) => Buffer.from([...Buffer.from(s)].reverse()), decryptString: (b) => Buffer.from([...b].reverse()).toString() };
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push([ch, p]) } };
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const app = { getPath: () => userData, on: () => {} };
  const tools = tool || { PINNED: dl.PINNED, toolStatus: async () => ({ ready: true, file: 'fake.exe', version: dl.PINNED.version }), installTool: async () => ({ ok: false, message: 'no' }), killTree() {}, runJob: async ({ stagingDir, jobId, onProgress }) => { onProgress({ phase: 'downloading', percent: 50 }); const f = path.join(stagingDir, `${jobId}.m4a`); const b = Buffer.alloc(20000, 3); b.write('ftyp', 4, 'latin1'); fs.writeFileSync(f, b); return { ok: true, filePath: f, size: 20000 }; } };
  registerDownloader({ app, ipcMain, safeStorage, net, getWindow: () => win, platform, tools });
  const good = { senderFrame: { url: 'app://rune/index.html' } };
  const call = (ch, ...a) => handlers.get(ch)(good, ...a);
  return { call, handlers, sent, urls, userData, good };
}
const waitFor = async (fn) => { for (let i = 0; i < 100; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timeout'); };

test('every channel refuses callers that are not the Rune app page', async () => {
  const h = harness();
  for (const ch of h.handlers.keys()) {
    await assert.rejects(h.handlers.get(ch)({ senderFrame: { url: 'https://evil.example/' } }, 'x'), /blocked/, ch);
    await assert.rejects(h.handlers.get(ch)({ senderFrame: null }, 'x'), /blocked/, ch);
  }
  assert.deepEqual([...h.handlers.keys()].sort(), ['dl:account', 'dl:cancel', 'dl:clearKey', 'dl:cover', 'dl:forget', 'dl:history', 'dl:prepareTool', 'dl:search', 'dl:setKey', 'dl:start', 'dl:status', 'dl:take']);
});

test('API key: validated, encrypted at rest, never returned to the page, removable', async () => {
  const h = harness();
  assert.equal((await h.call('dl:status')).hasKey, false);
  assert.equal((await h.call('dl:setKey', 'short')).ok, false);
  assert.equal((await h.call('dl:setKey', 'a b c d e f g h i j k l m n o p q r s t u v')).ok, false);
  assert.equal((await h.call('dl:setKey', GOOD_KEY)).ok, true);
  const st = await h.call('dl:status');
  assert.equal(st.hasKey, true); assert.ok(!JSON.stringify(st).includes('AIza'));
  const raw = fs.readFileSync(path.join(h.userData, 'downloader', 'youtube-key.bin'));
  assert.ok(!raw.toString('latin1').includes('AIzaSy'));                              // stored encrypted, not as text
  assert.equal((await h.call('dl:clearKey')).ok, true);
  assert.equal((await h.call('dl:status')).hasKey, false);
  const noEnc = harness({ encryption: false });
  assert.match((await noEnc.call('dl:setKey', GOOD_KEY)).message, /encrypt/);        // fails closed: no plaintext fallback
});

test('search: needs a key; accepts text or a single YouTube link; returns only the fields the page needs', async () => {
  const h = harness();
  assert.equal((await h.call('dl:search', 'hello')).ok, false);
  await h.call('dl:setKey', GOOD_KEY);
  const r = await h.call('dl:search', 'hello');
  assert.equal(r.ok, true); assert.deepEqual(Object.keys(r.items[0]).sort(), ['ageRestricted', 'channel', 'durationSec', 'id', 'license', 'thumb', 'title']);
  const link = await h.call('dl:search', `https://youtu.be/${ID}`); assert.equal(link.items[0].id, ID);
  assert.equal((await h.call('dl:search', 'https://evil.com/watch?v=' + ID)).ok, false);
  assert.equal((await h.call('dl:search', 'https://www.youtube.com/playlist?list=PLx')).ok, false);
  assert.equal((await h.call('dl:search', '')).ok, false); assert.equal((await h.call('dl:search', 'x'.repeat(400))).ok, false);
  assert.equal((await h.call('dl:search', { q: 1 })).ok, false);
});

test('start: needs key, tool and a valid id; one at a time; full flow ends with a file the page can take once', async () => {
  const h = harness();
  assert.equal((await h.call('dl:start', ID)).message, 'Add your YouTube API key first.');
  await h.call('dl:setKey', GOOD_KEY);
  assert.equal((await h.call('dl:start', '../../etc')).ok, false);
  assert.equal((await h.call('dl:start', 'x'.repeat(11) + '; rm -rf')).ok, false);
  assert.equal(h.sent.length, 0);                                                      // nothing started for an invalid request
  const r = await h.call('dl:start', ID);
  assert.equal(r.ok, true); assert.match(r.jobId, /^[a-f0-9]{16}$/);
  await waitFor(() => h.sent.find(([, p]) => p.phase === 'done'));
  assert.ok(h.sent.every(([, p]) => p.videoId === ID));                                // events say which video they are about
  const taken = await h.call('dl:take', r.jobId);
  assert.equal(taken.ok, true); assert.equal(taken.name, 'Me - My Song.m4a'); assert.equal(taken.data.length, 20000);
  assert.equal((await h.call('dl:take', r.jobId)).ok, false);                          // a job can only be taken once
  assert.deepEqual(fs.readdirSync(path.join(h.userData, 'downloader', 'staging')), []); // staging cleaned
  const hist = (await h.call('dl:history')).items;
  assert.equal(hist[0].status, 'downloaded'); assert.equal(hist[0].title, 'My Song'); assert.ok(!JSON.stringify(hist).includes('AIza'));
});

test('cover: fetched from YouTube image URLs only, best size first, falls back, rejects non-JPEG', async () => {
  const jpg = Buffer.alloc(3000, 5); jpg[0] = 0xff; jpg[1] = 0xd8; jpg[2] = 0xff;
  const asked = [];
  const net = { fetch: async (url) => { asked.push(url); if (url.includes('maxres')) return { ok: false, status: 404 }; if (url.includes('sddefault')) return { ok: true, arrayBuffer: async () => Buffer.from('<html>'.repeat(600)) }; return { ok: true, arrayBuffer: async () => jpg }; } };
  const h = harness(); // reuse the registered handlers but swap the network
  const h2 = (() => { const handlers = new Map(); registerDownloader({ app: { getPath: () => fs.mkdtempSync(path.join(os.tmpdir(), 'rune-c-')), on() {} }, ipcMain: { handle: (c, f) => handlers.set(c, f) }, safeStorage: {}, net, getWindow: () => null, platform: 'win32', tools: {} }); return handlers; })();
  const r = await h2.get('dl:cover')(h.good, ID);
  assert.equal(r.ok, true); assert.equal(r.letterboxed, true); assert.equal(r.data.length, 3000);
  assert.deepEqual(asked.map((u) => u.split('/').pop()), ['maxresdefault.jpg', 'sddefault.jpg', 'hqdefault.jpg']);
  assert.equal((await h2.get('dl:cover')(h.good, '../x')).ok, false);
  const none = (() => { const handlers = new Map(); registerDownloader({ app: { getPath: () => fs.mkdtempSync(path.join(os.tmpdir(), 'rune-c-')), on() {} }, ipcMain: { handle: (c, f) => handlers.set(c, f) }, safeStorage: {}, net: { fetch: async () => { throw new Error('offline'); } }, getWindow: () => null, platform: 'win32', tools: {} }); return handlers; })();
  assert.equal((await none.get('dl:cover')(h.good, ID)).ok, false);
});

test('start: restricted videos are blocked by the gate using fresh API data, before any process starts', async () => {
  let started = 0;
  const tools = { PINNED: dl.PINNED, toolStatus: async () => ({ ready: true, file: 'f', version: '1' }), installTool: async () => ({ ok: false }), killTree() {}, runJob: async () => { started++; return { ok: false, cls: 'failed', message: 'x' }; } };
  for (const [name, item, code] of [
    ['live', { snippet: { title: 'L', liveBroadcastContent: 'live' }, contentDetails: { duration: 'PT1M' }, status: { privacyStatus: 'public', uploadStatus: 'processed' } }, /Live/],
    ['age', { snippet: { title: 'A', liveBroadcastContent: 'none' }, contentDetails: { duration: 'PT1M', contentRating: { ytRating: 'ytAgeRestricted' } }, status: { privacyStatus: 'public', uploadStatus: 'processed' } }, /Age-restricted/],
    ['private', { snippet: { title: 'P', liveBroadcastContent: 'none' }, contentDetails: { duration: 'PT1M' }, status: { privacyStatus: 'private', uploadStatus: 'processed' } }, /public/],
  ]) {
    const h = harness({ tool: tools, apiItem: { id: ID, ...item } });
    await h.call('dl:setKey', GOOD_KEY);
    const r = await h.call('dl:start', ID);
    assert.equal(r.ok, false, name); assert.equal(r.blocked, true, name); assert.match(r.message, code, name);
  }
  assert.equal(started, 0);
});

test('non-Windows and missing tool: refuses cleanly', async () => {
  const mac = harness({ platform: 'darwin' });
  await mac.call('dl:setKey', GOOD_KEY);
  assert.equal((await mac.call('dl:status')).platformOk, false);
  assert.match((await mac.call('dl:start', ID)).message, /Windows/);
  assert.match((await mac.call('dl:prepareTool')).message, /Windows/);
  const noTool = harness({ tool: { PINNED: dl.PINNED, toolStatus: async () => ({ ready: false, version: '1' }), installTool: async () => ({ ok: false }), killTree() {}, runJob: async () => { throw new Error('must not run'); } } });
  await noTool.call('dl:setKey', GOOD_KEY);
  assert.match((await noTool.call('dl:start', ID)).message, /Install the audio tool/);
});

test('a second download is refused while one is running; cancel stops it and cleans up', async () => {
  let release;
  const tools = { PINNED: dl.PINNED, toolStatus: async () => ({ ready: true, file: 'f', version: '1' }), installTool: async () => ({ ok: false }), killTree() {},
    runJob: ({ signal }) => new Promise((resolve) => { release = () => resolve({ ok: false, cls: 'cancelled', message: 'Cancelled.' }); signal.addEventListener('abort', release); }) };
  const h = harness({ tool: tools });
  await h.call('dl:setKey', GOOD_KEY);
  const r = await h.call('dl:start', ID);
  assert.equal(r.ok, true);
  assert.match((await h.call('dl:start', ID)).message, /One download at a time/);
  await h.call('dl:cancel', r.jobId);
  await waitFor(() => h.sent.find(([, p]) => p.phase === 'cancelled'));
  assert.equal((await h.call('dl:take', r.jobId)).ok, false);
  const again = await h.call('dl:start', ID);                                   // the slot is free again
  assert.equal(again.ok, true);
  release();
});
