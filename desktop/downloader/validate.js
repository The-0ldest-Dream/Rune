'use strict';
// Input validation for the downloader. Everything from outside Rune is untrusted: pasted text, API answers, tool output, file bytes.

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const THUMB_HOSTS = new Set(['i.ytimg.com', 'i9.ytimg.com', 'yt3.ggpht.com']);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const isVideoId = (s) => typeof s === 'string' && ID_RE.test(s);

/** A pasted link → the 11-character video id. Only https links on an exact YouTube host; playlists/channels are refused. */
function parseVideoLink(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return { ok: false, reason: 'That isn’t a link.' }; }
  if (u.protocol !== 'https:' || u.username || u.password) return { ok: false, reason: 'Use a normal https:// YouTube link.' };
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return { ok: false, reason: 'That isn’t a YouTube link.' };
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/').filter(Boolean)[0];
  else {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (['shorts', 'embed', 'live'].includes(parts[0])) id = parts[1];
    else if (parts[0] === 'playlist' || parts[0] === 'channel' || parts[0] === '@' || parts[0]?.startsWith('@')) return { ok: false, reason: 'Playlists and channels aren’t supported — pick a single video.' };
  }
  return isVideoId(id) ? { ok: true, id } : { ok: false, reason: 'That link doesn’t point to a single video.' };
}

const canonicalUrl = (id) => {
  if (!isVideoId(id)) throw new Error('bad video id');
  return `https://www.youtube.com/watch?v=${id}`;
};

/** Thumbnails only from YouTube's image hosts over https; anything else is dropped. */
function safeThumb(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && THUMB_HOSTS.has(u.hostname) ? u.toString() : ''; } catch { return ''; }
}

/** A file name for display/import. Titles are text only: they never become paths on disk. */
function safeFileName(channel, title, videoId, ext = 'm4a') {
  const clean = (s) => String(s || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').replace(/ - Topic$/i, '').trim();
  let name = [clean(channel), clean(title)].filter(Boolean).join(' - ');
  name = name.replace(/[. ]+$/g, '').slice(0, 120).replace(/[. ]+$/g, '');
  if (!name || RESERVED.test(name)) name = `Unknown - ${videoId}`;
  return `${name}.${ext}`;
}

/** Magic-byte check on the downloaded file. Accepts MP4/M4A ('ftyp' box); refuses anything that looks like a program or a web page. */
function looksLikeM4a(buf) {
  if (!buf || buf.length < 16) return false;
  const head = buf.subarray(0, 4);
  if ((head[0] === 0x4d && head[1] === 0x5a) || (head[0] === 0x23 && head[1] === 0x21) || (head[0] === 0x7f && head[1] === 0x45) || head[0] === 0x3c) return false;   // MZ, #!, ELF, <
  return buf.subarray(4, 8).toString('latin1') === 'ftyp';
}

/** Thumbnail URLs to try, best first. 4:3 ones carry black bars above and below the picture, which the page crops away. */
function thumbnailCandidates(id) {
  if (!isVideoId(id)) throw new Error('bad video id');
  const base = `https://i.ytimg.com/vi/${id}`;
  return [{ url: `${base}/maxresdefault.jpg`, letterboxed: false }, { url: `${base}/sddefault.jpg`, letterboxed: true }, { url: `${base}/hqdefault.jpg`, letterboxed: true }];
}
const looksLikeJpeg = (buf) => !!buf && buf.length > 1000 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

module.exports = { thumbnailCandidates, looksLikeJpeg, isVideoId, parseVideoLink, canonicalUrl, safeThumb, safeFileName, looksLikeM4a, ID_RE };
