'use strict';
// YouTube Data API v3 (official). The user's own API key stays in the main process and is never logged or sent to the renderer.
const { safeThumb } = require('./validate');

const BASE = 'https://www.googleapis.com/youtube/v3';

function parseIsoDuration(s) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(s || ''));
  if (!m) return 0;
  const [, d, h, mi, se] = m.map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + mi * 60 + se;
}

/** One API video resource → the small, trusted-shape object Rune uses. Every field is treated as optional. */
function normalize(item) {
  const sn = item?.snippet || {}, cd = item?.contentDetails || {}, st = item?.status || {};
  return {
    id: String(item?.id || ''),
    title: String(sn.title || '').slice(0, 200),
    channel: String(sn.channelTitle || '').slice(0, 120),
    durationSec: parseIsoDuration(cd.duration),
    live: ['live', 'upcoming'].includes(sn.liveBroadcastContent) ? sn.liveBroadcastContent : sn.liveBroadcastContent === 'none' ? 'none' : 'unknown',
    privacy: st.privacyStatus || 'unknown',
    uploadStatus: st.uploadStatus || 'unknown',
    license: st.license === 'creativeCommon' ? 'creativeCommon' : 'youtube',
    ageRestricted: cd.contentRating?.ytRating === 'ytAgeRestricted',
    thumb: safeThumb(sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || ''),
  };
}

class ApiError extends Error { constructor(code, message) { super(message); this.code = code; } }

async function call(fetchFn, path, params, key) {
  const url = `${BASE}/${path}?${new URLSearchParams({ ...params, key })}`;
  let res;
  try { res = await fetchFn(url); } catch { throw new ApiError('network', 'Couldn’t reach YouTube. Check your connection.'); }
  if (res.status === 400 || res.status === 403 || res.status === 401) {
    let reason = '';
    try { reason = (await res.json())?.error?.errors?.[0]?.reason || ''; } catch { /* no body */ }
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded' || reason === 'rateLimitExceeded') throw new ApiError('quota', 'YouTube’s daily search limit for your key is used up. Try again tomorrow.');
    if (reason === 'keyInvalid' || reason === 'API_KEY_INVALID' || res.status === 400) throw new ApiError('key', 'YouTube didn’t accept that API key.');
    throw new ApiError('denied', 'YouTube refused the request. Check the key is enabled for the YouTube Data API v3.');
  }
  if (!res.ok) throw new ApiError('http', `YouTube answered ${res.status}.`);
  return res.json();
}

async function videoDetails(fetchFn, key, ids) {
  const list = ids.filter(Boolean).slice(0, 50);
  if (!list.length) return [];
  const j = await call(fetchFn, 'videos', { part: 'snippet,contentDetails,status', id: list.join(','), maxResults: String(list.length) }, key);
  return (j.items || []).map(normalize);
}

/** Search (100 quota units) then fetch details for the hits (1 unit) so results can show length and licence. */
async function searchVideos(fetchFn, key, query) {
  const q = String(query || '').trim().slice(0, 100);
  if (!q) return [];
  const j = await call(fetchFn, 'search', { part: 'snippet', type: 'video', maxResults: '15', q, safeSearch: 'none', videoEmbeddable: 'any' }, key);
  const ids = (j.items || []).map((i) => i?.id?.videoId).filter((x) => /^[A-Za-z0-9_-]{11}$/.test(x || ''));
  return (await videoDetails(fetchFn, key, ids)).filter((v) => v.live === 'none');
}

module.exports = { parseIsoDuration, normalize, searchVideos, videoDetails, ApiError };
