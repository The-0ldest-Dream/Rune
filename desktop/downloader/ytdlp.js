'use strict';
// yt-dlp: pinned binary, fixed arguments, progress parsing, error classes, and one-job runner.
// The renderer never supplies a path, flag or URL: only a video id that was validated and re-validated here.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { canonicalUrl, isVideoId, looksLikeM4a } = require('./validate');

// Pinned official release. Both values come from the release's own SHA2-256SUMS file (yt-dlp.exe).
const PINNED = Object.freeze({
  version: '2026.11.23',
  file: 'yt-dlp.exe',
  sha256: '622ed48023cac1daa52a3bf3a6ac38f03514de214b5f0fa069389fd0f6d17e5c',
  url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp.exe',
});
const MAX_BYTES = 200 * 1024 * 1024;

/** Fixed argument list. Titles never become paths: the output name is the job id. No cookies, logins, proxies or geo options. */
function buildArgv(jobId, videoId) {
  if (!/^[a-f0-9]{16}$/.test(jobId)) throw new Error('bad job id');
  return [
    '--ignore-config', '--no-playlist', '--no-cache-dir', '--no-update', '--no-warnings', '--no-mtime', '--no-part', '--windows-filenames',
    '--newline', '--socket-timeout', '20', '--retries', '3', '--max-filesize', `${MAX_BYTES}`,
    '-f', 'bestaudio[ext=m4a]',
    '--progress-template', 'download:RUNE|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '-o', `${jobId}.%(ext)s`,
    '--', canonicalUrl(videoId),
  ];
}

const num = (s) => { const n = Number(s); return s && s !== 'NA' && Number.isFinite(n) ? n : null; };

/** "RUNE|downloaded|total|estimate|speed|eta" → progress, or null for any other line. */
function parseProgress(line) {
  if (typeof line !== 'string' || !line.startsWith('RUNE|')) return null;
  const [, got, total, est, speed, eta] = line.trim().split('|');
  const t = num(total) ?? num(est);
  const d = num(got);
  return { downloadedBytes: d, totalBytes: t, percent: d != null && t ? Math.min(100, (d / t) * 100) : null, speed: num(speed), etaSeconds: num(eta) };
}

/** Classifies by cause, never by exact wording alone. */
function classifyError(lines) {
  const t = lines.join('\n').toLowerCase();
  if (/http error 429|too many requests/.test(t)) return { cls: 'throttled', message: 'YouTube is asking Rune to slow down. Try again in a few minutes.' };
  if (/sign in|age-restricted|age restricted|private video|members-only|members only|join this channel|premium|not available in your country|geo|this video is unavailable|video unavailable|has been removed|copyright/.test(t)) return { cls: 'blocked', message: 'YouTube doesn’t let this video be downloaded without signing in or special access, so Rune can’t get it.' };
  if (/drm/.test(t)) return { cls: 'blocked', message: 'This video is protected and can’t be downloaded.' };
  if (/live (stream|event)|premiere|is live/.test(t)) return { cls: 'blocked', message: 'Live streams and premieres can’t be downloaded.' };
  if (/requested format is not available|no video formats|no formats/.test(t)) return { cls: 'noformat', message: 'This video has no plain AAC (m4a) audio that Rune can save. Pick another upload.' };
  if (/larger than max-filesize|max-filesize/.test(t)) return { cls: 'toolarge', message: 'That file is larger than Rune’s 200 MB limit.' };
  if (/no space left|permission denied|disk full/.test(t)) return { cls: 'disk', message: 'Rune couldn’t write the file. Free some disk space and try again.' };
  if (/timed out|connection reset|temporary failure|network is unreachable|unable to download|urlopen error|getaddrinfo/.test(t)) return { cls: 'network', message: 'The connection dropped. Check your internet and try again.' };
  if (/unable to extract|sig function|nsig|extractor error|please report this issue|yt-dlp -u|update/.test(t)) return { cls: 'tool', message: 'The downloader couldn’t read this video. YouTube may have changed — a newer Rune update may be needed.' };
  return { cls: 'failed', message: 'The download failed.' };
}

const sha256File = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

/** Is the pinned binary present and unmodified? (Hash is checked every time before it is run.) */
async function toolStatus(binDir) {
  const file = path.join(binDir, `yt-dlp-${PINNED.version}.exe`);
  try { await fsp.access(file); } catch { return { ready: false, file, version: PINNED.version }; }
  try { return { ready: (await sha256File(file)) === PINNED.sha256, file, version: PINNED.version }; } catch { return { ready: false, file, version: PINNED.version }; }
}

/**
 * Downloads the pinned yt-dlp over https and keeps it only if its SHA-256 matches the pinned value. Fails closed.
 * `fetchFn` is Electron's net.fetch (or any fetch); `onProgress(0..100)`.
 */
async function installTool(binDir, fetchFn, onProgress = () => {}) {
  await fsp.mkdir(binDir, { recursive: true });
  const target = path.join(binDir, `yt-dlp-${PINNED.version}.exe`);
  const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.part`;
  const hash = crypto.createHash('sha256');
  try {
    const res = await fetchFn(PINNED.url);
    if (!res.ok || !res.body) throw new Error(`download answered ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    let got = 0;
    const out = fs.createWriteStream(tmp);
    for await (const chunk of res.body) {
      hash.update(chunk); got += chunk.length;
      if (got > 120 * 1024 * 1024) throw new Error('file too large');
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      if (total) onProgress(Math.min(99, (got / total) * 100));
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    if (hash.digest('hex') !== PINNED.sha256) throw new Error('checksum mismatch');
    await fsp.rename(tmp, target);
    onProgress(100);
    return { ok: true, file: target };
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    return { ok: false, message: e?.message === 'checksum mismatch' ? 'The downloaded tool didn’t match its published checksum, so Rune discarded it.' : 'Couldn’t download the audio tool. Check your connection and try again.' };
  }
}

function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') { try { childProcess.spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false }); } catch { /* already gone */ } }
  else { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
}

/**
 * Runs one yt-dlp job inside `stagingDir`. Resolves { ok:true, filePath } or { ok:false, cls, message }.
 * `prefixArgs`/`spawn` exist so tests can substitute a fake tool; the app never passes them.
 */
function runJob({ binary, prefixArgs = [], stagingDir, tempDir, jobId, videoId, onProgress = () => {}, signal, spawn = childProcess.spawn, noOutputMs = 60000, maxMs = 15 * 60000, env }) {
  return new Promise((resolve) => {
    if (!isVideoId(videoId)) { resolve({ ok: false, cls: 'failed', message: 'Bad video id.' }); return; }
    let argv;
    try { argv = [...prefixArgs, ...buildArgv(jobId, videoId)]; } catch { resolve({ ok: false, cls: 'failed', message: 'Bad job.' }); return; }
    const child = spawn(binary, argv, {
      shell: false, windowsHide: true, cwd: stagingDir,
      env: env || { SystemRoot: process.env.SystemRoot || '', TEMP: tempDir, TMP: tempDir, PATH: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const log = [];
    let settled = false, cancelled = false, timedOut = '', lastOut = Date.now(), lastEmit = 0;
    const done = (r) => { if (!settled) { settled = true; clearInterval(watch); clearTimeout(ceiling); signal?.removeEventListener('abort', onAbort); resolve(r); } };
    const feed = (buf) => {
      lastOut = Date.now();
      for (const raw of buf.toString('utf8').split(/\r?\n/)) {
        const line = raw.slice(0, 500);
        if (!line) continue;
        const p = parseProgress(line);
        if (p) { if (Date.now() - lastEmit >= 250) { lastEmit = Date.now(); onProgress({ phase: 'downloading', ...p }); } }
        else if (log.length < 200) log.push(line);          // capped, never shown raw to the UI
      }
    };
    child.stdout.on('data', feed); child.stderr.on('data', feed);
    const watch = setInterval(() => { if (Date.now() - lastOut > noOutputMs) { timedOut = 'stalled'; killTree(child); } }, 1000);
    const ceiling = setTimeout(() => { timedOut = 'too long'; killTree(child); }, maxMs);
    const onAbort = () => { cancelled = true; killTree(child); };
    if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort);
    child.on('error', () => done({ ok: false, cls: 'tool', message: 'The audio tool couldn’t start. Reinstall it from the Downloads page.' }));
    child.on('close', async (code) => {
      if (cancelled) return done({ ok: false, cls: 'cancelled', message: 'Cancelled.' });
      if (timedOut) return done({ ok: false, cls: 'network', message: timedOut === 'stalled' ? 'The download stalled. Try again.' : 'The download took too long and was stopped.' });
      if (code !== 0) { const c = classifyError(log); return done({ ok: false, cls: c.cls, message: c.message }); }
      onProgress({ phase: 'validating', percent: null });
      try {
        const names = (await fsp.readdir(stagingDir)).filter((n) => n === `${jobId}.m4a`);
        if (names.length !== 1) return done({ ok: false, cls: 'noformat', message: 'The downloader didn’t produce an m4a audio file.' });
        const filePath = path.join(stagingDir, names[0]);
        const st = await fsp.lstat(filePath);
        if (!st.isFile() || st.isSymbolicLink() || st.size < 10 * 1024 || st.size > MAX_BYTES) return done({ ok: false, cls: 'invalid', message: 'The downloaded file wasn’t a usable audio file.' });
        const fd = await fsp.open(filePath, 'r'); const head = Buffer.alloc(16); await fd.read(head, 0, 16, 0); await fd.close();
        if (!looksLikeM4a(head)) { await fsp.rm(filePath, { force: true }); return done({ ok: false, cls: 'invalid', message: 'The downloaded file wasn’t a usable audio file.' }); }
        return done({ ok: true, filePath, size: st.size });
      } catch { return done({ ok: false, cls: 'failed', message: 'Couldn’t read the downloaded file.' }); }
    });
  });
}

module.exports = { PINNED, MAX_BYTES, buildArgv, parseProgress, classifyError, toolStatus, installTool, runJob, sha256File, killTree };
