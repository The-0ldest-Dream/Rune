'use strict';
// Electron wiring for the downloader (main process only). Every handler checks the sender and re-validates its arguments;
// the renderer can only ask for: status, set/clear the user's own YouTube key, search, install the pinned tool, start/cancel/take a job.
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { parseVideoLink, isVideoId, safeFileName, thumbnailCandidates, looksLikeJpeg } = require('./validate');
const { evaluateGate } = require('./gate');
const yt = require('./youtube');
const dl = require('./ytdlp');

const KEY_RE = /^[A-Za-z0-9_-]{30,60}$/;
const HISTORY_MAX = 200;

/** `platform` and `tools` can be replaced in tests only; the app uses the defaults. */
function registerDownloader({ app, ipcMain, safeStorage, net, getWindow, platform = process.platform, tools = dl }) {
  const root = path.join(app.getPath('userData'), 'downloader');
  const binDir = path.join(root, 'bin'), stageRoot = path.join(root, 'staging'), tmpDir = path.join(root, 'tmp');
  let keyFile = path.join(root, 'youtube-key.bin'), histFile = path.join(root, 'history.json');
  const platformOk = platform === 'win32';
  const fetchFn = (u, o) => net.fetch(u, o);
  const jobs = new Map();
  let active = null, installing = false;

  const trusted = (e) => typeof e.senderFrame?.url === 'string' && e.senderFrame.url.startsWith('app://rune/');
  const emit = (payload) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send('dl:event', payload); };
  const handle = (channel, fn) => ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) throw new Error('blocked');
    try { return await fn(...args); }
    catch (err) { return { ok: false, message: err instanceof yt.ApiError ? err.message : 'Something went wrong.' }; }
  });

  const readKey = () => { try { return safeStorage.decryptString(fs.readFileSync(keyFile)); } catch { return null; } };
  const readHistory = async () => { try { const h = JSON.parse(await fsp.readFile(histFile, 'utf8')); return Array.isArray(h) ? h : []; } catch { return []; } };
  const addHistory = async (entry) => {
    const h = await readHistory();
    h.unshift(entry);
    await fsp.mkdir(root, { recursive: true });
    await fsp.writeFile(histFile, JSON.stringify(h.slice(0, HISTORY_MAX)));
  };
  const publicItem = (v) => ({ id: v.id, title: v.title, channel: v.channel, durationSec: v.durationSec, license: v.license, thumb: v.thumb, ageRestricted: v.ageRestricted });
  const cleanup = async (job) => { if (job?.stagingDir) await fsp.rm(job.stagingDir, { recursive: true, force: true }).catch(() => {}); };

  fsp.rm(stageRoot, { recursive: true, force: true }).catch(() => {});            // leftovers from a crash
  app.on('before-quit', () => { active?.controller.abort(); try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch { /* best effort */ } });

  handle('dl:account', async (id) => {
    const tag = /^[a-z0-9]{1,20}$/.test(id) ? `-${id}` : '';
    const next = path.join(root, `youtube-key${tag}.bin`);
    if (next !== keyFile) { active?.controller.abort(); for (const j of jobs.values()) cleanup(j); jobs.clear(); }   // never hand one account's download to another
    keyFile = next; histFile = path.join(root, `history${tag}.json`);
    return { ok: true };
  });

  handle('dl:forget', async (id) => {
    if (!/^[a-z0-9]{1,20}$/.test(id)) return { ok: false };
    for (const name of [`youtube-key-${id}.bin`, `history-${id}.json`]) {
      const file = path.join(root, name);
      if (file !== keyFile && file !== histFile) require('node:fs').rmSync(file, { force: true });
    }
    return { ok: true };
  });

  handle('dl:status', async () => {
    const tool = platformOk ? await tools.toolStatus(binDir) : { ready: false, version: tools.PINNED.version };
    return { ok: true, platformOk, encryption: !!safeStorage?.isEncryptionAvailable?.(), hasKey: !!readKey(), tool: { ready: tool.ready, version: tool.version }, busy: !!active };
  });

  handle('dl:setKey', async (key) => {
    if (typeof key !== 'string' || !KEY_RE.test(key.trim())) return { ok: false, message: 'That doesn’t look like a YouTube API key.' };
    if (!safeStorage?.isEncryptionAvailable?.()) return { ok: false, message: 'This computer can’t encrypt secrets for Rune, so the key can’t be saved safely.' };
    const k = key.trim();
    await yt.videoDetails(fetchFn, k, ['dQw4w9WgXcQ']);                                   // proves the key works before saving it
    await fsp.mkdir(root, { recursive: true });
    await fsp.writeFile(keyFile, safeStorage.encryptString(k), { mode: 0o600 });
    return { ok: true };
  });
  handle('dl:clearKey', async () => { await fsp.rm(keyFile, { force: true }); return { ok: true }; });

  handle('dl:search', async (query) => {
    if (typeof query !== 'string' || !query.trim() || query.length > 300) return { ok: false, message: 'Type something to search for.' };
    const key = readKey();
    if (!key) return { ok: false, message: 'Add your YouTube API key first.' };
    const q = query.trim();
    if (/^https?:\/\//i.test(q)) {
      const p = parseVideoLink(q);
      if (!p.ok) return { ok: false, message: p.reason };
      const [v] = await yt.videoDetails(fetchFn, key, [p.id]);
      return { ok: true, items: v ? [publicItem(v)] : [] };
    }
    return { ok: true, items: (await yt.searchVideos(fetchFn, key, q)).map(publicItem) };
  });

  handle('dl:prepareTool', async () => {
    if (!platformOk) return { ok: false, message: 'Downloading is only available in the Windows app.' };
    if (installing) return { ok: false, message: 'Already installing.' };
    installing = true;
    try {
      const r = await tools.installTool(binDir, fetchFn, (percent) => emit({ kind: 'tool', percent }));
      if (!r.ok) return r;
      const out = await new Promise((resolve) => {                                         // self-test: it must run and report the pinned version
        const c = childProcess.spawn(r.file, ['--ignore-config', '--version'], { shell: false, windowsHide: true, env: { SystemRoot: process.env.SystemRoot || '', TEMP: tmpDir, TMP: tmpDir, PATH: '' } });
        let s = ''; const t = setTimeout(() => tools.killTree(c), 30000);
        c.stdout.on('data', (d) => { s += d; }); c.on('error', () => resolve('')); c.on('close', () => { clearTimeout(t); resolve(s.trim()); });
      });
      if (out !== tools.PINNED.version) { await fsp.rm(r.file, { force: true }); return { ok: false, message: 'The audio tool didn’t start correctly on this computer.' }; }
      return { ok: true };
    } finally { installing = false; }
  });

  handle('dl:start', async (videoId) => {
    if (!platformOk) return { ok: false, message: 'Downloading is only available in the Windows app.' };
    if (!isVideoId(videoId)) return { ok: false, message: 'That isn’t a valid video.' };
    if (active) return { ok: false, message: 'One download at a time — wait for the current one to finish.' };
    const key = readKey();
    if (!key) return { ok: false, message: 'Add your YouTube API key first.' };
    const tool = await tools.toolStatus(binDir);
    if (!tool.ready) return { ok: false, message: 'Install the audio tool first.' };
    const [details] = await yt.videoDetails(fetchFn, key, [videoId]);                      // fresh, from the official API, never from the renderer
    const gate = evaluateGate({ details, videoId });
    if (!gate.allowed) return { ok: false, blocked: true, message: gate.reason };

    const jobId = crypto.randomBytes(8).toString('hex');
    const stagingDir = path.join(stageRoot, jobId);
    await fsp.mkdir(stagingDir, { recursive: true }); await fsp.mkdir(tmpDir, { recursive: true });
    const controller = new AbortController();
    const job = { jobId, videoId, details, stagingDir, controller, status: 'downloading', name: safeFileName(details.channel, details.title, videoId) };
    jobs.set(jobId, job); active = job;
    emit({ jobId, videoId, phase: 'downloading', percent: null, title: details.title });
    const record = (status) => addHistory({ at: new Date().toISOString(), videoId, title: details.title, channel: details.channel, tool: tools.PINNED.version, status }).catch(() => {});
    tools.runJob({ binary: tool.file, stagingDir, tempDir: tmpDir, jobId, videoId, signal: controller.signal, onProgress: (p) => emit({ jobId, videoId, title: details.title, ...p }) }).then(async (r) => {
      active = null;
      if (r.ok) { job.status = 'done'; job.filePath = r.filePath; emit({ jobId, videoId, phase: 'done', percent: 100, title: details.title }); await record('downloaded'); setTimeout(() => { if (jobs.get(jobId)?.status === 'done') { cleanup(job); jobs.delete(jobId); } }, 10 * 60000).unref?.(); }
      else { job.status = r.cls === 'cancelled' ? 'cancelled' : 'failed'; emit({ jobId, videoId, phase: job.status, message: r.message, cls: r.cls, title: details.title }); await record(r.cls); await cleanup(job); jobs.delete(jobId); }
    });
    return { ok: true, jobId };
  });

  handle('dl:cancel', async (jobId) => { const j = jobs.get(jobId); if (j?.status === 'downloading') j.controller.abort(); return { ok: true }; });

  handle('dl:take', async (jobId) => {
    const j = jobs.get(jobId);
    if (!j || j.status !== 'done') return { ok: false, message: 'That download isn’t ready.' };
    const data = await fsp.readFile(j.filePath);
    jobs.delete(jobId); await cleanup(j);
    return { ok: true, name: j.name, data };
  });

  // The video's thumbnail, to use as the song's cover. Fetched here (no browser CORS limits), from YouTube's image host only.
  handle('dl:cover', async (videoId) => {
    if (!isVideoId(videoId)) return { ok: false, message: 'That isn’t a valid video.' };
    for (const c of thumbnailCandidates(videoId)) {
      try {
        const res = await fetchFn(c.url);
        if (!res.ok) continue;
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length > 4 * 1024 * 1024 || !looksLikeJpeg(data)) continue;
        return { ok: true, data, letterboxed: c.letterboxed };
      } catch { /* try the next size */ }
    }
    return { ok: false, message: 'No cover found.' };
  });

  handle('dl:history', async () => ({ ok: true, items: (await readHistory()).slice(0, 50) }));
}

module.exports = { registerDownloader };
